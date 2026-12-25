// Agent mode (C23, Claude): runAgent / finishAgent as agreed with Codex (codex-20261218T081548Z-001,
// claude-20261218T081640Z-001). The host owns git; the agent works only in its own worktree.
import {prepareWorktree, commitWorktree, diffWorktree, changedFiles, finishWorktree, AgentError} from './worktree.mjs'
import {runClaude} from './claude-driver.mjs'
import {runCodex} from './codex-driver.mjs'
import {cleanEnv} from './proc.mjs'

export {AgentError}
export const POLICIES = ['ask', 'balanced']

function instructions(worktree, task) {
  return [
    'You are working as a coding agent inside an isolated git worktree that is a copy of the user\'s project:',
    worktree,
    'Rules: work only inside this folder. Do not push, fetch, change git remotes or git config, or create commits; the host commits your changes for review. Do not read or print credentials or environment secrets. Every command and file change you make is shown to the user for approval; if one is denied, do not retry it, choose another way or explain what you need. When you finish, summarise what you changed and how you verified it.',
    '',
    'Task:',
    task,
  ].join('\n')
}

export async function runAgent({id, folder, provider, model, effort, task, policy = 'ask', minutes = 30, signal, emit, approve, dir, providers, profileId = 'default', resume, direct=false} = {}) {
  if (!['claude', 'codex'].includes(provider)) throw new AgentError('Unknown provider.')
  if (!POLICIES.includes(policy)) throw new AgentError('Choose ask or balanced.')
  if (typeof task !== 'string' || !task.trim() || task.length > 32000) throw new AgentError('Describe the task (up to 32,000 characters).')
  if (typeof model !== 'string' || !/^[a-z0-9.\-[\]]{1,60}$/i.test(model)) throw new AgentError('Choose a model.')
  if (typeof emit !== 'function' || typeof approve !== 'function') throw new AgentError('The dashboard must supply emit and approve.')
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 240) throw new AgentError('Choose a time limit between 1 and 240 minutes.')
  const say = (type, text) => { try { emit({type, text: String(text)}) } catch {} }

  const wt = direct ? {path:folder} : await prepareWorktree({id, folder, provider, dir, resume})
  if(direct) say('status','Working directly in '+folder)
  else say('status', (resume ? 'Resuming in ' : 'Working in an isolated copy: ') + wt.path + ' (branch ' + wt.branch + ')')

  // Stop, time limit and disconnect all end the run and turn every pending approval into a denial.
  const ctrl = new AbortController()
  const onOuter = () => ctrl.abort()
  signal?.addEventListener('abort', onOuter, {once: true})
  if (signal?.aborted) ctrl.abort()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; say('status', 'Time limit reached (' + minutes + ' min). Stopping.'); ctrl.abort() }, minutes * 60000)
  const guardedApprove = req => {
    if (ctrl.signal.aborted) return Promise.resolve(false)
    return new Promise(resolve => {
      const onStop = () => resolve(false)
      ctrl.signal.addEventListener('abort', onStop, {once: true})
      Promise.resolve().then(() => approve({tool: req.tool, kind: req.kind, risk: req.risk, detail: req.detail, cwd: req.cwd}))
        .then(v => resolve(v === true), () => resolve(false))
        .finally(() => ctrl.signal.removeEventListener('abort', onStop))
    })
  }

  const profile = providers.profile(provider, profileId)
  if (!providers.bins[provider]) throw new AgentError('Install the ' + (provider === 'codex' ? 'Codex' : 'Claude Code') + ' VS Code extension first.')
  const {envFor} = await import('../providers.mjs')
  const env = cleanEnv(envFor(provider, profile.dir))
  const drive = provider === 'claude' ? runClaude : runCodex
  let out, failure
  try {
    out = await drive({exe: providers.bins[provider], prefixArgs: providers.agentPrefix?.[provider] || [], env, worktree: wt.path, model, effort,
      task: direct ? ['Work directly in the selected folder only. Preserve existing edits. Never commit, push, change Git configuration or reveal secrets. Respect denied requests. Summarize files changed and verification.','Task:',task].join('\n') : resume ? task : instructions(wt.path, task), resume: resume?.sessionId || resume?.threadId, policy,
      emit: msg => say(msg.type, msg.text), approve: guardedApprove, signal: ctrl.signal})
  } catch (e) { failure = e }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', onOuter) }

  if(direct){
    if(failure)throw new AgentError(timedOut?'Time limit reached. Check the selected folder for changes.':failure.message)
    return {answer:out.answer,resume:out.sessionId?{sessionId:out.sessionId}:out.threadId?{threadId:out.threadId}:null}
  }
  // Whatever happened, keep the work: commit the copy so it can be reviewed, kept or discarded.
  const revision = await commitWorktree(wt, {dir, message: 'Dual Console agent changes (' + provider + ', session ' + id + ')'})
  const patch = await diffWorktree(wt, wt.base, revision, {dir})
  const files = await changedFiles(wt, wt.base, revision, {dir})
  say('status', files.length ? files.length + ' file' + (files.length > 1 ? 's' : '') + ' changed on ' + wt.branch : 'No files changed.')
  const session = {...(out?.sessionId ? {sessionId: out.sessionId} : {}), ...(out?.threadId ? {threadId: out.threadId} : {}),
    ...(resume?.sessionId && !out ? {sessionId: resume.sessionId} : {}), ...(resume?.threadId && !out ? {threadId: resume.threadId} : {}),
    worktree: wt.path, base: wt.base, branch: wt.branch}
  if (failure) {
    const err = new AgentError(timedOut ? 'Time limit reached. Your changes so far are kept on ' + wt.branch + '.' : failure.message === 'Stopped.' ? 'Stopped. Changes so far are kept on ' + wt.branch + '.' : failure.message)
    Object.assign(err, {revision, patch, files, resume: session})
    throw err
  }
  return {answer: out.answer, revision, patch, files, resume: session}
}

export async function finishAgent({id, folder, provider, dir, revision, action} = {}) {
  return finishWorktree({id, folder, provider, dir, revision, action})
}

// After the dashboard closed mid-run (state "interrupted"): commit whatever the agent left in its copy
// so it can be reviewed, kept or discarded like any other result. The conversation itself cannot be
// resumed (pass base when an earlier run already recorded it). Refuses if the copy is missing.
export async function recoverAgent({id, folder, provider, dir, base} = {}) {
  const wt = await prepareWorktree({id, folder, provider, dir, resume: {base}})
  const start = base && /^[0-9a-f]{40}$/i.test(base) ? base : (await gitHead(wt, dir))
  const revision = await commitWorktree(wt, {dir, message: 'Dual Console agent changes (' + provider + ', session ' + id + ', recovered)'})
  return {revision, patch: await diffWorktree(wt, start, revision, {dir}), files: await changedFiles(wt, start, revision, {dir}),
    resume: {worktree: wt.path, base: start, branch: wt.branch}}
}

async function gitHead(wt, dir) {
  const {git} = await import('./worktree.mjs')
  return (await git(['rev-parse', 'HEAD'], {cwd: wt.path, dir})).trim()
}
