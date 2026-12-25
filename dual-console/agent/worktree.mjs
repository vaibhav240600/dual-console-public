// Agent mode (C23, Claude): host-only git operations. Agents never run these; the dashboard does.
// Every call disables hooks, fsmonitor, credential helpers and all network transports, and never
// touches the user's current branch or working files. Remote URLs are never read or stored.
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {inside} from './risk.mjs'

const ID = /^[a-z0-9][a-z0-9-]{3,39}$/i
const PROVIDERS = ['claude', 'codex']
export class AgentError extends Error {}
const fail = msg => { throw new AgentError(msg) }

function hooksDir(dir) {
  const d = path.join(dir, 'agent-hooks-empty')
  fs.mkdirSync(d, {recursive: true})
  return d
}

// Run git with safety overrides. Returns stdout; throws AgentError with stderr on failure.
export function git(args, {cwd, dir, input, allowFail = false, ms = 60000} = {}) {
  return new Promise((resolve, reject) => {
    const safe = ['-c', 'core.hooksPath=' + hooksDir(dir), '-c', 'core.fsmonitor=false', '-c', 'credential.helper=',
      '-c', 'protocol.allow=never', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false']
    const env = {}
    for (const k of ['SystemRoot', 'WINDIR', 'Path', 'PATHEXT', 'USERPROFILE', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH', 'ComSpec']) if (process.env[k]) env[k] = process.env[k]
    Object.assign(env, {GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', GIT_CONFIG_NOSYSTEM: '1', LANG: 'C'})
    const child = spawn('git', [...safe, ...args], {cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']})
    let out = '', err = '', done = false
    const timer = setTimeout(() => { if (!done) { child.kill(); reject(new AgentError('git timed out: ' + args[0])) } }, ms)
    child.stdout.setEncoding('utf8').on('data', d => { out += d })
    child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-4000) })
    child.on('error', e => { done = true; clearTimeout(timer); reject(new AgentError('Git is not available: ' + e.message)) })
    child.on('close', code => {
      done = true; clearTimeout(timer)
      if (code === 0 || allowFail) resolve(allowFail ? {code, out, err} : out)
      else reject(new AgentError('git ' + args[0] + ' failed: ' + (err.trim().split('\n').pop() || 'exit ' + code)))
    })
    child.stdin.end(input || '')
  })
}

function protectedRoots(dir) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(dir, 'agent-protected.json'), 'utf8'))
    return Array.isArray(list) ? list.filter(p => typeof p === 'string' && p.trim()) : []
  } catch { return [] }
}

// Refuse protected folders (listed in <data dir>/agent-protected.json as an array of paths) and the data folder.
function guardFolder(real, dir) {
  for (const p of protectedRoots(dir)) {
    let r; try { r = fs.realpathSync.native(p) } catch { r = path.resolve(p) }
    if (inside(r, real) || inside(real, r)) fail('This folder is protected. Change the protected folders in Settings to use it.')
  }
  let d; try { d = fs.realpathSync.native(dir) } catch { d = path.resolve(dir) }
  if (inside(d, real) || inside(real, d)) fail('The Dual Console data folder cannot be used as a project.')
}

const SKIP = ['.git', '**/__pycache__/**', '**/*.pyc', '**/.pytest_cache/**', '**/.mypy_cache/**', '**/node_modules/**', '**/.venv/**', '**/.DS_Store', '**/Thumbs.db']
const PATHSPEC = ['--', '.', ...SKIP.map(p => ':(exclude,glob)' + p)]

// Host git steps that write to a shared repository (worktree add/remove, commits, branch delete) take
// turns per repository, so sessions on the same project never race on git's lock files. Agents
// themselves still run in parallel, each in its own copy.
const repoLocks = new Map()
export function withRepoLock(root, fn) {
  const key = path.resolve(root).toLowerCase()
  const prev = repoLocks.get(key) || Promise.resolve()
  const run = prev.catch(() => {}).then(fn)
  const tail = run.catch(() => {})
  repoLocks.set(key, tail)
  tail.then(() => { if (repoLocks.get(key) === tail) repoLocks.delete(key) })
  return run
}

export function worktreePath(dir, id, provider) { return path.join(dir, 'worktrees', id, provider) }
export function branchName(id, provider) { return 'dual/' + id + '/' + provider }

// Validate the project and create (or reuse, when resuming) the agent's isolated worktree.
export async function prepareWorktree({id, folder, provider, dir, resume} = {}) {
  if (!ID.test(String(id))) fail('Invalid session id.')
  if (!PROVIDERS.includes(provider)) fail('Unknown provider.')
  if (typeof folder !== 'string' || !folder.trim() || !fs.existsSync(folder)) fail('Choose an existing project folder.')
  const real = fs.realpathSync.native(folder)
  if (!fs.statSync(real).isDirectory()) fail('Choose a folder, not a file.')
  guardFolder(real, dir)
  const top = (await git(['rev-parse', '--show-toplevel'], {cwd: real, dir}).catch(() => fail('This folder is not a git repository. Run git init first.'))).trim()
  const root = fs.realpathSync.native(top)
  guardFolder(root, dir)   // the repository root can be a parent of the chosen folder
  const base = (await git(['rev-parse', '--verify', 'HEAD^{commit}'], {cwd: root, dir}).catch(() => fail('The repository has no commits yet. Make a first commit before starting an agent.'))).trim()
  return withRepoLock(root, () => createOrResume({id, provider, dir, resume, root, base}))
}

async function createOrResume({id, provider, dir, resume, root, base}) {
  const branch = branchName(id, provider)
  const wt = worktreePath(dir, id, provider)
  if (resume) {
    if (!fs.existsSync(wt)) fail('The agent copy for this session no longer exists. Start a new session.')
    const head = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], {cwd: wt, dir})).trim()
    if (head !== branch) fail('The agent copy is on an unexpected branch. Start a new session.')
    const recorded = resume.base && /^[0-9a-f]{40}$/i.test(resume.base) ? resume.base : base
    return {root, base: recorded, branch, path: fs.realpathSync.native(wt)}
  }
  if (fs.existsSync(wt)) fail('An agent copy for this session already exists.')
  const exists = await git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], {cwd: root, dir, allowFail: true})
  if (exists.code === 0) fail('Branch ' + branch + ' already exists. Use a new session.')
  fs.mkdirSync(path.dirname(wt), {recursive: true})
  await git(['worktree', 'add', '-b', branch, wt, base], {cwd: root, dir, ms: 180000})
  return {root, base, branch, path: fs.realpathSync.native(wt)}
}

// Commit whatever the agent left in its copy. Returns the revision (the base when nothing changed).
export function commitWorktree(wt, {dir, message}) {
  return withRepoLock(wt.root || wt.path, () => commitNow(wt, {dir, message}))
}

async function commitNow(wt, {dir, message}) {
  // Caches and dependency folders created by tests or builds are never part of the agent's change.
  await git(['add', '-A', ...PATHSPEC], {cwd: wt.path, dir})
  const staged = await git(['diff', '--cached', '--quiet'], {cwd: wt.path, dir, allowFail: true})
  if (staged.code !== 0) {
    await git(['-c', 'user.name=Dual Console agent', '-c', 'user.email=agent@dual-console.local', 'commit', '--no-verify', '-q', '-F', '-'],
      {cwd: wt.path, dir, input: String(message || 'Agent changes').slice(0, 4000)})
  }
  return (await git(['rev-parse', 'HEAD'], {cwd: wt.path, dir})).trim()
}

export async function diffWorktree(wt, base, revision, {dir, max = 2 * 1024 * 1024} = {}) {
  if (base === revision) return ''
  const out = await git(['diff', '--no-color', '--no-ext-diff', base, revision], {cwd: wt.path, dir, ms: 120000})
  return out.length > max ? out.slice(0, max) + '\n[diff truncated at 2 MB]\n' : out
}

export async function changedFiles(wt, base, revision, {dir} = {}) {
  if (base === revision) return []
  return (await git(['diff', '--name-status', '--no-renames', base, revision], {cwd: wt.path, dir})).trim().split('\n').filter(Boolean)
}

// Remove only this session's worktree through git. A few retries cover Windows file locks; after
// that the failure is reported, and nothing is deleted any other way.
async function removeWorktree(root, wt, dir) {
  if (!fs.existsSync(wt)) return
  let r
  for (let i = 0; i < 3; i++) {
    r = await git(['worktree', 'remove', '--force', wt], {cwd: root, dir, allowFail: true})
    if (r.code === 0) return
    await new Promise(res => setTimeout(res, 700))
  }
  fail('Could not remove the agent copy at ' + wt + ' (' + ((r.err || '').trim().split('\n').pop() || 'git worktree remove failed') + '). Close any program using it and try again.')
}

// Uncommitted work in the agent copy (ignoring caches) that a review has not seen.
async function unreviewed(wt, dir) {
  if (!fs.existsSync(wt)) return false
  return (await git(['status', '--porcelain', '--untracked-files=all', ...PATHSPEC], {cwd: wt, dir})).trim() !== ''
}

// action 'branch': keep dual/<id>/<provider> at revision in the user's repo; 'discard': delete it.
export async function finishWorktree({id, folder, provider, dir, revision, action} = {}) {
  if (!ID.test(String(id)) || !PROVIDERS.includes(provider)) fail('Invalid session.')
  if (action !== 'branch' && action !== 'discard') fail('Choose branch or discard.')
  const real = fs.realpathSync.native(folder)
  const root = fs.realpathSync.native((await git(['rev-parse', '--show-toplevel'], {cwd: real, dir})).trim())
  return withRepoLock(root, () => finishNow({id, provider, dir, revision, action, root}))
}

async function finishNow({id, provider, dir, revision, action, root}) {
  const branch = branchName(id, provider)
  const wt = worktreePath(dir, id, provider)
  const tip = await git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], {cwd: root, dir, allowFail: true})
  if (revision && tip.code === 0 && tip.out.trim() !== revision) fail('The agent branch changed after review. Review it again before ' + (action === 'branch' ? 'keeping' : 'discarding') + ' it.')
  if (action === 'branch') {
    if (tip.code !== 0) fail('The agent branch no longer exists.')
    if (!revision) fail('Review the changes before keeping them.')
    if (await unreviewed(wt, dir)) fail('The agent copy has changes that were not reviewed. Review it again before keeping it.')
    await removeWorktree(root, wt, dir)
    return {branch, revision: tip.out.trim()}
  }
  await removeWorktree(root, wt, dir)
  if (tip.code === 0) await git(['branch', '-D', branch], {cwd: root, dir})
  try { fs.rmdirSync(path.dirname(wt)) } catch {}
  return {discarded: true}
}
