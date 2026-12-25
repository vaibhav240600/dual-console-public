// Agent mode (C23, Claude): drive Codex through `codex app-server` (JSON-RPC, the VS Code protocol).
// Sandbox: workspace-write limited to the project copy, network off. Policy "untrusted": every
// command and file change arrives as an approval request (on Windows even read-only commands do).
import {jsonProcess, killTree} from './proc.mjs'
import {checkPath, classifyCommand, describeEdit, unwrapShell, fitDetail} from './risk.mjs'

export function codexServerArgs() {
  return ['app-server', '-c', 'mcp_servers={}', '-c', 'features.memories=false', '-c', 'features.multi_agent=false', '-c', 'web_search="disabled"']
}

export function sandboxPolicy(worktree) {
  return {type: 'workspaceWrite', writableRoots: [worktree], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false}
}

// Decide a file-change approval from the announced changes. Returns {accept} or {request}.
export function judgeCodexChanges(changes, {worktree, policy}) {
  const list = Array.isArray(changes) ? changes : []
  if (!list.length) return {request: {tool: 'apply_patch', kind: 'edit', risk: ['file changes without details'], detail: '(no change details were reported)', cwd: worktree}}
  const checks = list.map(c => ({c, check: checkPath(worktree, c.path)}))
  const outside = checks.find(x => !x.check.allowed)
  if (outside) return {accept: false, reason: 'outside the project copy: ' + outside.c.path}
  const prot = checks.filter(x => x.check.protected)
  if (policy === 'balanced' && !prot.length) return {accept: true}
  const risk = prot.length ? prot.map(x => x.check.reason) : ['edits ' + list.length + ' file' + (list.length > 1 ? 's' : '') + ' in the project copy']
  if (list.some(c => c.kind?.type === 'delete')) risk.push('deletes files')
  const detail = checks.map(({c, check}) => (c.kind?.type || 'update') + ' ' + (check.rel || c.path) + (c.diff ? '\n' + String(c.diff) : '')).join('\n\n')
  return {request: {tool: 'apply_patch', kind: 'edit', risk, detail: fitDetail(detail, risk), cwd: worktree}}
}

export function runCodex({exe, prefixArgs = [], env, worktree, model, effort, task, resume, policy = 'ask', emit, approve, signal}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Stopped.'))
    let nextId = 0, threadId = resume || null, answer = '', settled = false, outcome, killTimer
    const pending = new Map(), fileItems = new Map()
    const finish = (err, value) => {
      if (settled || outcome) return
      outcome = {err, value}
      proc.end()
      if (err) killTree(proc.child)
      else killTimer = setTimeout(() => killTree(proc.child), 1500)
    }
    const proc = jsonProcess(exe, [...prefixArgs, ...codexServerArgs()], {
      cwd: worktree, env,
      onMessage: msg => handle(msg),
      onExit: (code, err) => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        signal?.removeEventListener('abort', onAbort)
        pending.clear()
        const failure = signal?.aborted ? new Error('Stopped.') : outcome?.err || (!outcome ? new Error('Codex stopped unexpectedly' + (err ? ': ' + err.trim().split('\n').pop().slice(0, 300) : '.')) : null)
        failure ? reject(failure) : resolve(outcome.value)
      },
    })
    const onAbort = () => {
      if (settled) return
      if (threadId) proc.send({id: ++nextId, method: 'turn/interrupt', params: {threadId}})
      outcome = {err: new Error('Stopped.')}
      clearTimeout(killTimer)
      proc.end()
      killTree(proc.child)
    }
    signal?.addEventListener('abort', onAbort, {once: true})
    const call = (method, params) => new Promise((ok, bad) => {
      if (outcome || settled || signal?.aborted) return bad(new Error('Stopped.'))
      const id = ++nextId
      pending.set(id, m => m.error ? bad(new Error(method + ': ' + (m.error.message || 'failed'))) : ok(m.result))
      proc.send({id, method, params})
    })
    async function answerRequest(msg) {
      const p = msg.params || {}
      let accept = false
      if (msg.method === 'item/commandExecution/requestApproval') {
        const command = String(p.command || '')
        const {kind, risk} = classifyCommand(command, worktree)
        if (p.networkApprovalContext && !risk.includes('network access')) risk.unshift('network access')
        if (p.cwd && !checkPath(worktree, p.cwd).allowed) risk.unshift('runs outside the project copy')
        emit({type: 'status', text: 'Waiting for your approval: command'})
        try { accept = !signal?.aborted && (await approve({tool: 'shell', kind: p.networkApprovalContext ? 'network' : kind, risk, detail: unwrapShell(command) + (p.reason ? '\nReason: ' + p.reason : ''), cwd: p.cwd || worktree})) === true } catch { accept = false }
        emit({type: 'tool', text: (accept ? 'Allowed command: ' : 'Denied command: ') + unwrapShell(command).slice(0, 300)})
      } else if (msg.method === 'item/fileChange/requestApproval') {
        const verdict = judgeCodexChanges(fileItems.get(p.itemId), {worktree, policy})
        if (p.grantRoot && !checkPath(worktree, p.grantRoot).allowed) accept = false
        else if (verdict.request) {
          emit({type: 'status', text: 'Waiting for your approval: file changes'})
          try { accept = !signal?.aborted && (await approve(verdict.request)) === true } catch { accept = false }
        } else accept = verdict.accept === true
        emit({type: 'tool', text: (accept ? 'Allowed file changes' : 'Denied file changes') + (verdict.reason ? ' (' + verdict.reason + ')' : '')})
      } else {
        // Permission grants, user-input prompts, MCP elicitations and tool calls are not supported here.
        proc.send({id: msg.id, error: {code: -32601, message: 'Not supported by Dual Console.'}})
        return
      }
      if (!outcome && !settled && !signal?.aborted) proc.send({id: msg.id, result: {decision: accept ? 'accept' : 'decline'}})
    }
    function handle(msg) {
      if (outcome || settled) return
      if (msg.id !== undefined && !msg.method && pending.has(msg.id)) { const cb = pending.get(msg.id); pending.delete(msg.id); cb(msg); return }
      if (msg.method && msg.id !== undefined) { answerRequest(msg); return }
      const p = msg.params || {}
      if (msg.method === 'item/started' && p.item?.type === 'fileChange') fileItems.set(p.item.id, p.item.changes)
      else if (msg.method === 'item/completed') {
        const it = p.item || {}
        if (it.type === 'agentMessage' && it.text) { answer = it.text; emit({type: 'message', text: it.text}) }
        else if (it.type === 'commandExecution') emit({type: 'output', text: ('$ ' + it.command + '\n' + (it.aggregatedOutput || '') + (it.exitCode != null ? '\n[exit ' + it.exitCode + ']' : '')).slice(0, 4000)})
        else if (it.type === 'fileChange') emit({type: 'tool', text: 'Files ' + (it.status || '') + ': ' + (it.changes || []).map(c => c.path).join(', ').slice(0, 300)})
      } else if (msg.method === 'turn/completed') {
        const turn = p.turn || {}
        if (turn.status === 'completed') finish(null, {answer, threadId})
        else finish(new Error(turn.status === 'interrupted' ? 'Stopped.' : 'Codex could not finish: ' + (turn.error?.message || turn.status || 'unknown error')))
      } else if (msg.method === 'error' || msg.method === 'turn/failed') finish(new Error('Codex error: ' + JSON.stringify(p).slice(0, 300)))
    }
    ;(async () => {
      try {
        await call('initialize', {clientInfo: {name: 'dual_console_agent', version: '1.0.0', title: 'Dual Console agent'}})
        proc.send({method: 'initialized'})
        const common = {cwd: worktree, model, approvalPolicy: 'untrusted', sandbox: 'workspace-write'}
        const t = resume ? await call('thread/resume', {threadId: resume, ...common}) : await call('thread/start', {...common, ephemeral: false})
        threadId = t?.thread?.id || resume
        if (!threadId) throw new Error('Codex did not start a thread.')
        await call('turn/start', {threadId, effort, sandboxPolicy: sandboxPolicy(worktree), approvalPolicy: 'untrusted',
          input: [{type: 'text', text: task, text_elements: []}]})
      } catch (e) { finish(e) }
    })()
  })
}
