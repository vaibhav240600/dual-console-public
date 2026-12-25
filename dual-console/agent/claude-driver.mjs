// Agent mode (C23, Claude): drive Claude Code with its stdio permission protocol (the one the
// VS Code panel uses). Every shell command and every file write reaches the dashboard for a decision.
import {randomUUID} from 'node:crypto'
import {jsonProcess, killTree} from './proc.mjs'
import {checkPath, classifyCommand, describeEdit, fitDetail} from './risk.mjs'

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead'])
const NET_TOOLS = new Set(['WebFetch', 'WebSearch'])

export function claudeArgs({model, effort, sessionId, resume}) {
  return ['-p', '--model', model, ...(effort && effort !== 'default' ? ['--effort', effort] : []),
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio',
    '--permission-mode', 'default', '--safe-mode', '--strict-mcp-config', '--setting-sources', '',
    // Claude Code auto-runs commands it judges read-only; "ask" forces every shell call through us.
    '--settings', JSON.stringify({permissions: {ask: ['Bash', 'PowerShell'], defaultMode: 'default'}}),
    ...(resume ? ['--resume', resume] : ['--session-id', sessionId])]
}

// The exact change Claude proposes, as text for the approval card.
export function editContent(tool, input) {
  const block = (label, text) => label + '\n' + String(text ?? '')
  const swap = e => block('--- replace' + (e.replace_all ? ' (every match)' : ''), e.old_string) + '\n' + block('+++ with', e.new_string)
  if (tool === 'Write') return block('Full new content:', input.content)
  if (tool === 'Edit') return swap(input)
  if (tool === 'MultiEdit') return (Array.isArray(input.edits) ? input.edits : []).map((e, i) => '# change ' + (i + 1) + '\n' + swap(e || {})).join('\n\n')
  if (tool === 'NotebookEdit') return block('Cell ' + (input.cell_id ?? '') + ' (' + (input.edit_mode || 'replace') + '):', input.new_source)
  return JSON.stringify(input, null, 2)
}

// Decide one can_use_tool request. Returns {allow, message, request?} where request goes to approve().
export function judgeClaudeTool(tool, input, {worktree, policy}) {
  input = input && typeof input === 'object' ? input : {}
  if (EDIT_TOOLS.has(tool)) {
    const c = checkPath(worktree, input.file_path || input.notebook_path)
    if (!c.allowed) return {allow: false, message: 'Refused: ' + c.reason + '. Work only inside the project copy at ' + worktree + '.'}
    const summary = editContent(tool, input)
    if (policy === 'balanced' && !c.protected) return {allow: true}
    const d = describeEdit(c, summary)
    return {request: {tool, kind: 'edit', risk: d.risk, detail: d.detail, cwd: worktree}}
  }
  if (SHELL_TOOLS.has(tool)) {
    const {kind, risk} = classifyCommand(input.command, worktree)
    return {request: {tool, kind, risk, detail: fitDetail(input.command, risk), cwd: worktree}}
  }
  if (READ_TOOLS.has(tool)) {
    const target = input.file_path || input.path || input.notebook_path || worktree
    const c = checkPath(worktree, target)
    if (c.allowed) return {allow: true}
    return {request: {tool, kind: 'read', risk: ['reads outside the project copy'], detail: String(target), cwd: worktree}}
  }
  if (NET_TOOLS.has(tool)) return {request: {tool, kind: 'network', risk: ['network access'], detail: String(input.url || input.query || ''), cwd: worktree}}
  const risk = ['uses the ' + tool + ' tool']
  return {request: {tool, kind: 'other', risk, detail: fitDetail(JSON.stringify(input, null, 2), risk), cwd: worktree}}
}

export function runClaude({exe, prefixArgs = [], env, worktree, model, effort, task, resume, policy = 'ask', emit, approve, signal}) {
  return new Promise((resolve, reject) => {
    const sessionId = resume || randomUUID()
    let result = null, settled = false
    const finish = (err, value) => { if (settled) return; settled = true; signal?.removeEventListener('abort', onAbort); err ? reject(err) : resolve(value) }
    const proc = jsonProcess(exe, [...prefixArgs, ...claudeArgs({model, effort, sessionId, resume})], {
      cwd: worktree, env,
      onMessage: msg => handle(msg),
      onExit: (code, err) => {
        if (signal?.aborted) return finish(new Error('Stopped.'))
        if (result && !result.is_error) return finish(null, {answer: String(result.result || ''), sessionId: result.session_id || sessionId})
        finish(new Error(result?.result ? String(result.result).slice(0, 500) : 'Claude stopped unexpectedly' + (err ? ': ' + err.trim().split('\n').pop().slice(0, 300) : '.')))
      },
    })
    const onAbort = () => { proc.end(); killTree(proc.child) }
    signal?.addEventListener('abort', onAbort, {once: true})
    if (signal?.aborted) return onAbort()
    const reply = (requestId, response) => proc.send({type: 'control_response', response: {subtype: 'success', request_id: requestId, response}})
    async function decide(msg) {
      const {tool_name: tool, input} = msg.request
      const verdict = judgeClaudeTool(tool, input, {worktree, policy})
      let allow = verdict.allow, message = verdict.message
      if (verdict.request) {
        emit({type: 'status', text: 'Waiting for your approval: ' + tool})
        try { allow = !signal?.aborted && (await approve(verdict.request)) === true } catch { allow = false }
        message = allow ? '' : 'The user denied this ' + verdict.request.kind + '. Do not retry it; continue another way or explain what you need.'
      }
      emit({type: 'tool', text: (allow ? 'Allowed ' : 'Denied ') + tool + (verdict.request ? ': ' + verdict.request.detail.slice(0, 300) : '')})
      reply(msg.request_id, allow ? {behavior: 'allow', updatedInput: input} : {behavior: 'deny', message: message || 'Not allowed.'})
    }
    function handle(msg) {
      if (msg.type === 'control_request') {
        if (msg.request?.subtype === 'can_use_tool') decide(msg)
        else proc.send({type: 'control_response', response: {subtype: 'error', request_id: msg.request_id, error: 'Not supported by Dual Console.'}})
        return
      }
      if (msg.type === 'assistant') {
        for (const c of msg.message?.content || []) {
          if (c.type === 'text' && c.text?.trim()) emit({type: 'message', text: c.text})
          else if (c.type === 'tool_use') emit({type: 'tool', text: c.name + ': ' + JSON.stringify(c.input).slice(0, 300)})
        }
      } else if (msg.type === 'user') {
        for (const c of msg.message?.content || []) if (c.type === 'tool_result') {
          const text = Array.isArray(c.content) ? c.content.map(x => x.text || '').join('') : String(c.content || '')
          emit({type: 'output', text: text.slice(0, 4000)})
        }
      } else if (msg.type === 'result') {
        result = msg
        proc.end()
      }
    }
    proc.send({type: 'user', message: {role: 'user', content: [{type: 'text', text: task}]}})
  })
}
