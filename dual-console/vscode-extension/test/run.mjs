// Tests the Dual Console VS Code extension in an isolated VS Code: a temporary profile,
// no other extensions, and an instrumented scratch copy of the dashboard (an ask counter,
// plus the ready/ack handshake only if the dashboard does not send it yet).
// Nothing is sent to Codex or Claude. Usage: node vscode-extension/test/run.mjs [--keep]
import {spawn, execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ext = path.resolve(here, '..')
const repo = path.resolve(ext, '..')
const keep = process.argv.includes('--keep')
const code = process.env.DC_VSCODE_EXE || path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-console-ext-test-'))
const dash = path.join(tmp, 'dashboard')
const notes = []

// 1. Instrumented scratch copy of the dashboard.
fs.mkdirSync(path.join(dash, 'public'), {recursive: true})
for (const f of fs.readdirSync(repo)) if (f.endsWith('.mjs') || f === 'package.json') fs.copyFileSync(path.join(repo, f), path.join(dash, f))
for (const f of fs.readdirSync(path.join(repo, 'public'))) fs.copyFileSync(path.join(repo, 'public', f), path.join(dash, 'public', f))
// Record exactly which dashboard bytes are under test (before instrumentation).
const {createHash} = await import('node:crypto')
const tested = []
for (const f of [...fs.readdirSync(dash).filter(f => f.endsWith('.mjs')), ...fs.readdirSync(path.join(dash, 'public')).map(f => 'public/' + f)])
  tested.push(createHash('sha256').update(fs.readFileSync(path.join(dash, f))).digest('hex') + '  ' + f)
console.log('Dashboard files under test (SHA-256):\n' + tested.join('\n'))
const serverFile = path.join(dash, 'server.mjs')
let srv = fs.readFileSync(serverFile, 'utf8')
const anchor = "if(req.method!=='POST'||!req.url.startsWith('/api/'))"
if (srv.includes(anchor)) {
  srv = "import {appendFileSync as __dcCount} from 'node:fs'\n" +
    srv.replace(anchor, "if(req.url==='/api/ask')__dcCount(new URL('./asks.log',import.meta.url),'ask\\n')\n    " + anchor)
  srv=srv.replace('const b=JSON.parse(raw)',"const b=JSON.parse(raw)\n      if(req.url==='/api/workbench'&&b.op==='connect'&&b.folder.toLowerCase()===process.env.DC_TEST_ROOT.toLowerCase())__dcCount(new URL('./workspace.log',import.meta.url),'connected')") 
  fs.writeFileSync(serverFile, srv)
} else notes.push('ask counter not installed (server route changed); the no-auto-send check is not meaningful')
const appFile = path.join(dash, 'public', 'app.js')
let app = fs.readFileSync(appFile, 'utf8')
const guard = "if(window.parent===window||e.source!==window.parent||!/^vscode-webview:\\/\\/[a-z0-9-]+$/i.test(e.origin))return"
if (!app.includes('dual-console/ready')) {
  app += "\n// TEST SHIM: hello -> ready\nwindow.addEventListener('message',e=>{" + guard +
    "\n  if((e.data||{}).type==='dual-console/hello')e.source.postMessage({type:'dual-console/ready'},e.origin)})\n"
  notes.push('ready handshake shimmed for the test; the dashboard does not send it yet')
}
if (!app.includes('dual-console/prefilled')) {
  app += "\n// TEST SHIM: acknowledge once the dashboard's own handler has filled #prompt\nwindow.addEventListener('message',e=>{" + guard +
    "\n  const d=e.data||{};if(d.type==='dual-console/prefill'&&typeof d.text==='string')setTimeout(()=>{const v=document.querySelector('#prompt')?.value||'';if(v.includes(d.text.trim().slice(0,40)))e.source.postMessage({type:'dual-console/prefilled'},e.origin)},300)})\n"
  notes.push('prefill acknowledgement shimmed for the test; it still checks the real prompt box')
}
let commandShim = false
if (!app.includes('dual-console/command')) {
  // Stand-in for the dashboard's C10 command handler: 'help' never answers, 'export' fails, the rest succeed.
  app += "\n// TEST SHIM: command registry results\nwindow.addEventListener('message',e=>{" + guard +
    "\n  const d=e.data||{};if(d.type!=='dual-console/command'||typeof d.command!=='string'||d.command==='help')return;e.source.postMessage({type:'dual-console/command-result',command:d.command,ok:d.command!=='export'},e.origin)})\n"
  notes.push('command results shimmed for the test; the dashboard does not handle dual-console/command yet')
  commandShim = true
}
fs.writeFileSync(appFile, app)

// 1b. Stand-ins for the Claude Code and Codex extensions (same ids), recording what their link handlers receive.
const fakes = path.join(tmp, 'fakes'), gatewayLog = path.join(tmp, 'gateway.log')
for (const [publisher, name] of [['anthropic', 'claude-code'], ['openai', 'chatgpt']]) {
  const dir = path.join(fakes, publisher + '.' + name)
  fs.mkdirSync(dir, {recursive: true})
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name, publisher, version: '0.0.1', engines: {vscode: '^1.96.0'},
    main: './extension.js', activationEvents: ['onUri', 'onStartupFinished']}))
  fs.writeFileSync(path.join(dir, 'extension.js'), `const vscode=require('vscode'),fs=require('fs');
exports.activate=c=>c.subscriptions.push(vscode.window.registerUriHandler({handleUri(u){fs.appendFileSync(process.env.DC_GATEWAY_LOG,JSON.stringify({id:'${publisher}.${name}',path:u.path,query:u.query})+'\\n')}}))`)
}

// 2. Isolated VS Code profile and a clean environment (no settings inherited from a running VS Code).
const ud = path.join(tmp, 'ud'), exts = path.join(tmp, 'ext'), out = path.join(tmp, 'results.json')
fs.mkdirSync(path.join(ud, 'User'), {recursive: true})
fs.mkdirSync(exts)
fs.writeFileSync(path.join(ud, 'User', 'settings.json'), JSON.stringify({
  'dualConsole.folder': dash, 'dualConsole.mode': 'claude', 'dualConsole.sendKey': 'enter', 'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false,
  'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false,
  'extensions.autoCheckUpdates': false, 'chat.disableAIFeatures': true,
}, null, 1))
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VSCODE_|ELECTRON_|CLAUDE|ANTHROPIC|CODEX|OPENAI)/i.test(k)))
const agentWt = path.join(out, '..', 'agent-worktrees'); fs.mkdirSync(path.join(agentWt, 'sess-t001', 'claude'), {recursive: true}); fs.writeFileSync(path.join(agentWt, 'sess-t001', 'claude', '.git'), 'gitdir: nowhere\n')
fs.mkdirSync(path.join(agentWt, 'sess-t001', 'other'), {recursive: true})
Object.assign(env, {DC_AGENT_WORKTREES: agentWt, DC_TEST_OUT: out, DC_ASK_LOG: path.join(dash, 'asks.log'), DC_COMMAND_SHIM: commandShim ? '1' : '', DC_GATEWAY_LOG: gatewayLog})
env.DC_TEST_ROOT=path.join(tmp,'plain workspace')
fs.mkdirSync(env.DC_TEST_ROOT)
const child = spawn(code, [env.DC_TEST_ROOT,'--user-data-dir=' + ud, '--extensions-dir=' + exts, '--extensionDevelopmentPath=' + ext,
  '--extensionDevelopmentPath=' + path.join(fakes, 'anthropic.claude-code'), '--extensionDevelopmentPath=' + path.join(fakes, 'openai.chatgpt'),
  '--extensionTestsPath=' + path.join(here, 'suite.js'), '--disable-workspace-trust', '--skip-welcome',
  '--skip-release-notes', '--disable-telemetry', '--new-window'], {env, stdio: 'ignore'})
const exit = await new Promise(resolve => {
  const timer = setTimeout(() => {
    try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F']) } catch {}
    resolve('timeout after 180 s')
  }, 180000)
  child.on('exit', c => { clearTimeout(timer); resolve(c) })
  child.on('error', e => { clearTimeout(timer); resolve('could not start VS Code: ' + e.message) })
})
await new Promise(r => setTimeout(r, 2000))

// 3. Results and leftover processes.
const results = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : [{name: 'results written', ok: false, detail: ''}]
results.push({name:'trusted VS Code folder reached the dashboard connect API',ok:fs.existsSync(path.join(dash,'workspace.log')),detail:''})
let left = '?'
try {
  left = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${path.basename(tmp)}*' } | Measure-Object).Count`],
  {encoding: 'utf8'}).trim()
} catch {}
results.push({name: 'no leftover processes', ok: left === '0', detail: 'count ' + left})
for (const n of notes) results.push({name: 'note', ok: true, detail: n})
for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.detail ? '  (' + r.detail + ')' : ''))
console.log('VS Code exit: ' + exit)
const failed = results.filter(r => !r.ok).length
if (!keep && !failed) fs.rmSync(tmp, {recursive: true, force: true})
else console.log('Test files kept in ' + tmp)
process.exit(failed ? 1 : 0)
