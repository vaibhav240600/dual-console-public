import {tempDir} from './temp-dir.mjs'
// C11-A: contributor adapters for Antigravity (agy) and GitHub Copilot CLI. Mock processes only; no provider is called.
import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import fs from 'node:fs'
import path from 'node:path'
import {createExtras, cleanEnv, AUTO, MAX_PROMPT, EXTRA_IDS} from '../extras.mjs'
import {Notice} from '../providers.mjs'

const tmp = tempDir('dc-extras-')
test.after(() => fs.rmSync(tmp, {recursive: true, force: true}))

// A fake CLI: script(exe, args) returns {out, err, code} or {hang: true}.
function fakeSpawn(script, calls) {
  return (exe, args, opts) => {
    const child = new EventEmitter()
    child.stdout = new PassThrough(); child.stderr = new PassThrough()
    child.pid = 4242; child.exitCode = null; child.signalCode = null
    child.kill = () => { child.exitCode = 1; child.emit('close', 1) }
    if (/taskkill/i.test(exe)) { setImmediate(() => calls.killed?.()); return Object.assign(new EventEmitter(), {on() {}}) }
    const call = {exe, args, opts}
    child.stdin = new PassThrough()
    child.stdin.on('data', buf=>{call.input=(call.input||'')+buf.toString()})
    calls.push(call)
    const r = script(exe, args) || {}
    if (!r.hang) setImmediate(() => {
      if (r.out) child.stdout.write(r.out)
      if (r.err) child.stderr.write(r.err)
      child.stdout.end(); child.stderr.end()
      child.exitCode = r.code ?? 0
      setImmediate(() => child.emit('close', r.code ?? 0))
    })
    else calls.killed = () => { child.exitCode = 1; child.emit('close', 1) }
    return child
  }
}
function make(script, {installed = ['agy', 'copilot'], env = {}} = {}) {
  const calls = []
  const ex = createExtras({spawnImpl: fakeSpawn(script, calls), exists: p => installed.some(id => p.includes(id === 'agy' ? 'agy.exe' : 'copilot.exe')),
    home: path.join(tmp, 'home'), localAppData: path.join(tmp, 'local'), workRoot: path.join(tmp, 'work'), env})
  return {ex, calls}
}
const MODELS = 'Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n'
const HELP = `Usage: copilot [options]
  -p, --prompt <text>        Run a prompt in non-interactive mode
  --model <model>            Set the AI model to use (choices: "claude-sonnet-4.5", "gpt-5", "--evil")
  --deny-tool [tools...]     Tools the CLI may not use
  --allow-all-tools          Allow all tools to run without confirmation
  -s, --silent               Output only the agent response
  --stream <mode>
  --sync-session[=<on|off>]
  --disallow-temp-dir
  --disable-builtin-mcps     Disable all built-in MCP servers
  --no-custom-instructions   Disable loading of custom instructions
`

test('ids and auto model are fixed', () => {
  assert.deepEqual(EXTRA_IDS, ['agy', 'copilot'])
  assert.equal(AUTO, 'default')
})

test('agy status: models listed from the CLI, signed-out and missing cases fail closed', async () => {
  let {ex, calls} = make(() => ({out: MODELS}))
  const s = await ex.extraStatus('agy')
  assert.deepEqual(s, {installed: true, ready: true, detail: 'Signed in. 2 models available.', models: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low']})
  assert.deepEqual(calls[0].args, ['models'])
  assert.match(calls[0].opts.cwd, /agy-empty$/)
  assert.equal(calls[0].opts.shell, false)
  ;({ex} = make(() => ({err: 'Error: not logged in', code: 1})))
  assert.equal((await ex.extraStatus('agy')).ready, false)
  assert.match((await ex.extraStatus('agy')).detail, /agy login/)
  ;({ex} = make(() => ({out: MODELS}), {installed: []}))
  assert.deepEqual(await ex.extraStatus('agy'), {installed: false, ready: false, detail: 'Antigravity CLI was not found. Install Antigravity, then run "agy login" once in a terminal.', models: []})
  await assert.rejects(ex.extraStatus('deepseek'), Notice)
})

test('agy ask: plan mode, sandbox, no permission bypass, prompt last and never read as a flag', async () => {
  const {ex, calls} = make(() => ({out: JSON.stringify({result: '  Four.  ', model: 'gemini-4-hydrogen-high', usage: {input_tokens: 12, output_tokens: 3}})}))
  const r = await ex.askExtra('agy', 'gemini-4-hydrogen-high', '--help me add 2+2')
  assert.deepEqual(r, {answer: 'Four.', actual: 'gemini-4-hydrogen-high', stats: {input: 12, output: 3}})
  const a = calls[0].args
  for (const f of ['--mode', 'plan', '--sandbox', '--disable-slash-commands', '--output-format', 'json', '--model']) assert(a.includes(f), f)
  assert(!a.some(x => /dangerously|skip-permissions|add-dir|continue|conversation|resume/i.test(x)), a.join(' '))
  assert.equal(a.at(-2), '--print')
  assert.equal(a.at(-1), 'Question: --help me add 2+2')
  const auto = make(() => ({out: '{"response":"ok"}'}))
  assert.equal((await auto.ex.askExtra('agy', AUTO, 'hi')).actual, AUTO)
  assert(!auto.calls[0].args.includes('--model'))
})

test('agy ask: stream output, unknown format, errors and sign-in never leak raw output', async () => {
  let {ex} = make(() => ({out: '{"type":"progress"}\n{"type":"result","text":"Done"}\n'}))
  assert.equal((await ex.askExtra('agy', AUTO, 'x')).answer, 'Done')
  ;({ex} = make(() => ({out: '{"weird":true, "secret":"C:\\\\Users\\\\someone"}'})))
  await assert.rejects(ex.askExtra('agy', AUTO, 'x'), e => e instanceof Notice && !/someone|Users/.test(e.message))
  ;({ex} = make(() => ({err: 'fatal: C:\\Users\\someone\\x failed for someone@example.com', code: 3})))
  await assert.rejects(ex.askExtra('agy', AUTO, 'x'), e => e.message === 'Antigravity could not answer (exit code 3).')
  ;({ex} = make(() => ({err: 'Please log in first', code: 1})))
  await assert.rejects(ex.askExtra('agy', AUTO, 'x'), /agy login/)
})

test('input validation: ids, model ids that look like flags, empty and oversized prompts', async () => {
  const {ex, calls} = make(() => ({out: '{"result":"x"}'}))
  await assert.rejects(ex.askExtra('codex', AUTO, 'x'), /Unknown provider/)
  await assert.rejects(ex.askExtra('agy', '--dangerously-skip-permissions', 'x'), /valid model/)
  await assert.rejects(ex.askExtra('agy', 'a b', 'x'), /valid model/)
  await assert.rejects(ex.askExtra('agy', AUTO, '   '), /question/)
  await assert.rejects(ex.askExtra('agy', AUTO, 'x'.repeat(MAX_PROMPT + 1)), /24,000/)
  assert.equal(calls.length, 0, 'nothing started for invalid input')
})

test('copilot: missing CLI and unsafe versions fail closed before any prompt is sent', async () => {
  let {ex, calls} = make(() => ({out: 'GitHub Copilot CLI was not found. Run copilot in a terminal to install it', code: 127}))
  assert.deepEqual(await ex.extraStatus('copilot'), {installed: false, ready: false,
    detail: 'GitHub Copilot CLI is not installed. Install it (see docs.github.com/copilot, "Install Copilot CLI"), run "copilot" once in a terminal to sign in, then refresh.', models: []})
  await assert.rejects(ex.askExtra('copilot', AUTO, 'x'), /not installed/)
  assert(calls.every(c => c.args.join(' ') === '--help'), 'only --help was run')
  ;({ex, calls} = make(() => ({out: 'Usage: copilot\n  -p, --prompt <text>  Run a prompt\n  --allow-all-tools\n'})))
  assert.equal((await ex.extraStatus('copilot')).ready, false)
  await assert.rejects(ex.askExtra('copilot', AUTO, 'x'), /no non-interactive mode with tools switched off/)
  assert(calls.every(c => c.args.join(' ') === '--help'))
})

test('copilot ask: tools denied, never allow-all, models from --help, plain answer', async () => {
  const {ex, calls} = make((exe, args) => args[0] === '--help' ? {out: HELP} : {out: 'Four.\n'})
  const s = await ex.extraStatus('copilot')
  assert.equal(s.ready, true)
  assert.deepEqual(s.models, ['claude-sonnet-4.5', 'gpt-5'], 'flag-like choices are dropped')
  const r = await ex.askExtra('copilot', 'gpt-5', '-x what is 2+2')
  assert.deepEqual(r, {answer: 'Four.', actual: 'gpt-5'})
  const a = calls.at(-1).args
  assert.deepEqual(a.slice(0, 4), ['--deny-tool', 'shell', '--deny-tool', 'write'])
  for (const f of ['--disable-builtin-mcps', '--no-custom-instructions', '--silent']) assert(a.includes(f), f)
  assert(!a.some(x => /allow-all|allow-tool|yolo|resume|continue/i.test(x)), a.join(' '))
  assert.equal(calls.at(-1).input,'-x what is 2+2')
  for (const flag of ['--disallow-temp-dir','--sync-session=off','--stream','url','memory','read']) assert(a.includes(flag))
  const special='& | % ^ " + multi\nline भारत'
  await ex.askExtra('copilot',AUTO,special)
  const sent=calls.at(-1)
  assert.equal(sent.input,special)
  assert(!sent.args.includes(special))
  assert.equal(sent.opts.shell,false)
  assert(!sent.exe.includes('shim'))
  assert.match(sent.exe,/copilot-win32-.*[\\/]copilot\.exe$/)
  await assert.rejects(ex.askExtra('copilot', 'gpt-9', 'x'), /valid model/)
})

test('copilot ask: sign-in and failures are reported without raw output', async () => {
  let {ex} = make((exe, args) => args[0] === '--help' ? {out: HELP} : {err: 'Error: Not logged in as someone@example.com', code: 1})
  await assert.rejects(ex.askExtra('copilot', AUTO, 'x'), e => /Run "copilot" once/.test(e.message) && !/someone/.test(e.message))
  ;({ex} = make((exe, args) => args[0] === '--help' ? {out: HELP} : {out: '', code: 0}))
  await assert.rejects(ex.askExtra('copilot', AUTO, 'x'), /empty reply/)
})

test('Stop aborts a running request and the process tree is ended', async () => {
  const {ex} = make(() => ({hang: true}))
  const ctl = new AbortController()
  const p = ex.askExtra('agy', AUTO, 'long question', ctl.signal)
  setTimeout(() => ctl.abort(), 20)
  await assert.rejects(p, /Stopped/)
  await assert.rejects(ex.askExtra('agy', AUTO, 'x', AbortSignal.abort()), /Stopped/)
})

test('child environment drops credentials held in variables', () => {
  const env = cleanEnv({PATH: 'p', USERPROFILE: 'u', GITHUB_TOKEN: 't', GH_TOKEN: 't', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k',
    DEEPSEEK_API_KEY: 'k', COPILOT_GITHUB_TOKEN: 't', GEMINI_API_KEY: 'k', MY_SECRET: 's', npm_config_password: 'x'})
  assert.deepEqual(Object.keys(env).sort(), ['NO_COLOR', 'PATH', 'USERPROFILE'])
})
