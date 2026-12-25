// Optional contributor providers (C11-A, owned by Claude): Antigravity CLI (agy) and GitHub Copilot CLI.
// extraStatus(id)                      -> {installed, ready, detail, models}
// askExtra(id, model, prompt, signal)  -> {answer, actual, stats?}   or throws Notice
// Rules: the user's existing local sign-in only, an empty working folder, no tool use or writes we can switch off,
// no permission bypass flags, and no personal data, paths or raw provider output in status details or errors.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn as nodeSpawn} from 'node:child_process'
import {Notice} from './providers.mjs'

export const EXTRA_IDS = ['agy', 'copilot']
export const AUTO = 'default'
export const MAX_PROMPT = 24000          // Windows command lines stop near 32,767 characters
const STATUS_MS = 30000
const ASK_MS = 180000
const MODEL_ID = /^[a-z0-9][a-z0-9._:-]{0,63}$/i
const NAMES = {agy: 'Antigravity', copilot: 'GitHub Copilot'}

const SETUP = {
  agy: 'Antigravity CLI was not found. Install Antigravity, then run "agy login" once in a terminal.',
  agyLogin: 'Antigravity is installed but not signed in. Run "agy login" once in a terminal, then refresh.',
  copilot: 'GitHub Copilot CLI is not installed. Install it (see docs.github.com/copilot, "Install Copilot CLI"), run "copilot" once in a terminal to sign in, then refresh.',
  copilotUnsafe: 'This GitHub Copilot CLI version has no non-interactive mode with tools switched off, so Dual Console will not run it. Update the CLI, then refresh.',
  copilotLogin: 'GitHub Copilot is not signed in. Run "copilot" once in a terminal and sign in, then refresh.',
}

// Environment for a child: drop credentials held in variables, so only the CLI's own stored sign-in is used.
export function cleanEnv(source = process.env) {
  const env = {}
  for (const [k, v] of Object.entries(source))
    if (!/(TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL)/i.test(k) && !/^(ANTHROPIC|OPENAI|CLAUDE|CODEX|GH_|GITHUB_|GEMINI|GOOGLE_API|COPILOT_)/i.test(k)) env[k] = v
  env.NO_COLOR = '1'
  return env
}

function stopTree(child, spawnImpl) {
  if (!child.pid || child.exitCode !== null || child.signalCode) return
  if (process.platform === 'win32') {
    const k = spawnImpl(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'})
    k.on?.('error', () => { try { child.kill() } catch {} })
  } else try { child.kill() } catch {}
}

export function createExtras({
  spawnImpl = nodeSpawn,
  exists = p => fs.existsSync(p),
  home = os.homedir(),
  localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  workRoot,
  env = process.env,
} = {}) {
  const work = workRoot || path.join(localAppData, 'DualConsole', 'extras')
  const nativeCopilot = [
    path.join(env.APPDATA || path.join(home,'AppData','Roaming'),'npm','node_modules','@github','copilot','node_modules','@github','copilot-win32-'+process.arch,'copilot.exe'),
    path.join(localAppData,'Microsoft','WinGet','Links','copilot.exe'),
    path.join(localAppData,'Programs','GitHub Copilot CLI','copilot.exe')
  ]
  const exe = {
    agy: path.join(home, '.gemini', 'bin', 'agy.exe'),
    // Never route a prompt through a shim or a command interpreter.
    copilot: nativeCopilot.find(exists) || nativeCopilot[0],
  }

  // A separate working directory keeps the active project out of the CLI workspace.
  function emptyDir(id) {
    const dir = path.join(work, id + '-empty')
    fs.mkdirSync(dir, {recursive: true})
    return dir
  }

  function run(id, args, {signal, ms, input}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Notice('Stopped.'))
      let child
      try {
        child = spawnImpl(exe[id], args, {cwd: emptyDir(id), env: cleanEnv(env), shell: false, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']})
      } catch { return reject(new Notice(NAMES[id] + ' could not be started.')) }
      let out = '', err = '', failed = null, settled = false
      const fail = msg => { if (!failed && !settled) { failed = new Notice(msg); stopTree(child, spawnImpl) } }
      const timer = setTimeout(() => fail(NAMES[id] + ' timed out.'), ms)
      const abort = () => fail('Stopped.')
      signal?.addEventListener('abort', abort, {once: true})
      child.stdout.setEncoding('utf8').on('data', t => { out += t; if (out.length > 4_000_000) fail(NAMES[id] + ' output exceeded the limit.') })
      child.stderr.setEncoding('utf8').on('data', t => { err = (err + t).slice(-20000) })
      const done = (code, startError) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        if (failed) return reject(failed)
        if (startError) return reject(new Notice(NAMES[id] + ' could not be started.'))
        resolve({code, out, err})
      }
      child.on('error', () => done(null, true))
      child.on('close', code => done(code))
      if (input !== undefined) {
        child.stdin.on('error', () => fail('Could not pass the prompt to ' + NAMES[id] + '.'))
        child.stdin.end(input, 'utf8')
      }
    })
  }

  const signedOut = text => /\b(not (logged|signed) in|log ?in required|sign ?in required|please (log|sign) ?in|unauthori[sz]ed|authenticat(e|ion) (required|failed))\b/i.test(text)
  const notFound = r => r.code === 127 || /was not found|not installed/i.test(r.out + r.err)

  // Flags that copilot --help must offer before it is used at all.
  function copilotCaps(help) {
    const has = f => new RegExp('(^|[\\s,])' + f.replace(/[-]/g, '\\-') + '(?=[\\s,=<\\[]|$)', 'm').test(help)
    const caps = {prompt: has('--prompt') || has('-p'), deny: has('--deny-tool'), silent: has('--silent'),
      noMcp: has('--disable-builtin-mcps'), noInstructions: has('--no-custom-instructions'), model: has('--model')}
    const choices = (help.match(/--model[^\n]*\(choices:\s*([^)]*)\)/) || [])[1] || ''
    caps.models = [...choices.matchAll(/"([^"]+)"/g)].map(m => m[1]).filter(m => MODEL_ID.test(m))
    caps.safe = caps.prompt && caps.deny && caps.noMcp && caps.noInstructions && caps.silent &&
      ['--disallow-temp-dir','--sync-session','--stream'].every(has)
    return caps
  }

  async function extraStatus(id) {
    if (!EXTRA_IDS.includes(id)) throw new Notice('Unknown provider.')
    if (!exists(exe[id])) return {installed: false, ready: false, detail: SETUP[id], models: []}
    if (id === 'agy') {
      let r
      try { r = await run('agy', ['models'], {ms: STATUS_MS}) } catch { return {installed: true, ready: false, detail: 'Could not check Antigravity. Try again.', models: []} }
      if (signedOut(r.out + r.err)) return {installed: true, ready: false, detail: SETUP.agyLogin, models: []}
      const models = r.out.split(/\r?\n/).map(l => l.split('\t')[0].trim()).filter(m => MODEL_ID.test(m) && !/^fetching$/i.test(m))
      if (r.code !== 0 || !models.length) return {installed: true, ready: false, detail: 'Antigravity did not list any models. Check its sign-in with "agy login".', models: []}
      return {installed: true, ready: true, detail: 'Signed in. ' + models.length + ' models available.', models}
    }
    let r
    try { r = await run('copilot', ['--help'], {ms: STATUS_MS}) } catch { return {installed: false, ready: false, detail: 'Could not check GitHub Copilot CLI. Try again.', models: []} }
    if (notFound(r)) return {installed: false, ready: false, detail: SETUP.copilot, models: []}
    const caps = copilotCaps(r.out + '\n' + r.err)
    if (!caps.safe) return {installed: true, ready: false, detail: SETUP.copilotUnsafe, models: []}
    return {installed: true, ready: true, detail: 'Installed. Sign-in is checked on first use.', models: caps.models}
  }

  // The prompt goes last and never starts with "-", so no CLI can read it as an option.
  function safePrompt(prompt) {
    const p = prompt.trim()
    return /^-/.test(p) ? 'Question: ' + p : p
  }

  function parseAgy(out, model) {
    let obj = null
    try { obj = JSON.parse(out) } catch {
      for (const line of out.trim().split(/\r?\n/).reverse()) { try { obj = JSON.parse(line); break } catch {} }
    }
    const pick = (...v) => v.find(x => typeof x === 'string' && x.trim())
    const answer = obj && pick(obj.result, obj.response, obj.text, obj.output, obj.content, obj.message?.content, obj.final?.text)
    if (!answer) throw new Notice('Antigravity replied in a format Dual Console does not recognize. Update Dual Console or the CLI.')
    const u = obj.usage || obj.stats || {}
    const input = Number(u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? u.promptTokens)
    const output = Number(u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? u.completionTokens)
    const actual = pick(obj.model, obj.modelId, obj.model_id) || model
    return {answer: answer.trim(), actual, ...(Number.isFinite(input) && Number.isFinite(output) ? {stats: {input, output}} : {})}
  }

  async function askExtra(id, model, prompt, signal) {
    if (!EXTRA_IDS.includes(id)) throw new Notice('Unknown provider.')
    if (typeof model !== 'string' || !(model === AUTO || MODEL_ID.test(model))) throw new Notice('Choose a valid model.')
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Notice('Type a question first.')
    if (prompt.length > MAX_PROMPT) throw new Notice(NAMES[id] + ' accepts up to ' + MAX_PROMPT.toLocaleString('en-US') + ' characters including context.')
    if (!exists(exe[id])) throw new Notice(SETUP[id])
    const text = safePrompt(prompt)
    if (id === 'agy') {
      // Plan mode and the sandbox limit what the agent may do; no permission bypass is ever passed.
      const args = ['--output-format', 'json', '--mode', 'plan', '--sandbox', '--disable-slash-commands', '--print-timeout', Math.floor(ASK_MS / 1000 - 10) + 's',
        ...(model === AUTO ? [] : ['--model', model]), '--print', text]
      const r = await run('agy', args, {signal, ms: ASK_MS})
      if (signedOut(r.out + r.err)) throw new Notice(SETUP.agyLogin)
      if (r.code !== 0) throw new Notice('Antigravity could not answer (exit code ' + r.code + ').')
      return parseAgy(r.out, model)
    }
    const help = await run('copilot', ['--help'], {signal, ms: STATUS_MS})
    if (notFound(help)) throw new Notice(SETUP.copilot)
    const caps = copilotCaps(help.out + '\n' + help.err)
    if (!caps.safe) throw new Notice(SETUP.copilotUnsafe)
    if (model !== AUTO && caps.models.length && !caps.models.includes(model)) throw new Notice('Choose a valid model.')
    const args = [
      '--deny-tool', 'shell', '--deny-tool', 'write', '--deny-tool', 'read', '--deny-tool', 'url', '--deny-tool', 'memory',
      '--disallow-temp-dir', '--sync-session=off', '--stream', 'off',
      ...(caps.noMcp ? ['--disable-builtin-mcps'] : []),
      ...(caps.noInstructions ? ['--no-custom-instructions'] : []),
      ...(caps.silent ? ['--silent'] : []),
      ...(model !== AUTO && caps.model ? ['--model', model] : []),
      '--prompt', 'Answer the question in the piped input. Do not use tools or access files.',
    ]
    const r = await run('copilot', args, {signal, ms: ASK_MS, input: prompt})
    if (signedOut(r.out + r.err)) throw new Notice(SETUP.copilotLogin)
    if (r.code !== 0) throw new Notice('GitHub Copilot could not answer (exit code ' + r.code + ').')
    const answer = r.out.trim()
    if (!answer) throw new Notice('GitHub Copilot returned an empty reply.')
    return {answer, actual: model}
  }

  return {extraStatus, askExtra, _exe: exe, _copilotCaps: copilotCaps}
}

const real = createExtras()
export const extraStatus = id => real.extraStatus(id)
export const askExtra = (id, model, prompt, signal) => real.askExtra(id, model, prompt, signal)
