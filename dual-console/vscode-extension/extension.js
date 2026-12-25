'use strict'
// Dual Console for VS Code.
// Shows the local Dual Console dashboard in a secondary side bar tab and an optional editor tab.
// No telemetry. The private dashboard link never goes to logs, settings or the clipboard.
const vscode = require('vscode')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const crypto = require('crypto')

const VIEW_ID = 'dualConsole.view'
const MAX_PROMPT = 15000
const START_TIMEOUT_MS = 20000
const RESULT_TIMEOUT_MS = 4000
// Dashboard commands agreed with Codex (C10): registry id -> VS Code command and title.
// Only these ids ever cross the bridge; there are no arguments and no send actions.
const COMMANDS = [
  ['new', 'dualConsole.newChat', 'New Chat'],
  ['settings', 'dualConsole.dashboardSettings', 'Dashboard Settings'],
  ['history', 'dualConsole.history', 'Chat History'],
  ['usage', 'dualConsole.usage', 'Usage'],
  ['dual', 'dualConsole.modeDual', 'Use Dual Mode'],
  ['claude', 'dualConsole.modeClaude', 'Use Claude Only'],
  ['codex', 'dualConsole.modeCodex', 'Use Codex Only'],
  ['export', 'dualConsole.exportChat', 'Export Chat'],
  ['help', 'dualConsole.help', 'Keyboard Shortcuts and Help'],
  ['palette', 'dualConsole.palette', 'Dashboard Command Palette'],
  ['accounts', 'dualConsole.accounts', 'Accounts'],
]
const COMMAND_IDS = COMMANDS.map(c => c[0])
// Gateway (C13-G): hand one prompt to the official Claude Code and Codex panels, PRE-FILLED ONLY.
// Each panel then works under its own extension's permissions; nothing is ever sent from here.
const GATEWAY = {
  claude: { extension: 'anthropic.claude-code', path: '/open', name: 'Claude Code' },
  codex: { extension: 'openai.chatgpt', path: '/', name: 'Codex' },
}
const GATEWAY_IDS = Object.keys(GATEWAY)
const GATEWAY_GAP_MS = 2000
// C22: agent mode can open a terminal or Source Control in VS Code, only at an agent copy
// (<data>/worktrees/<session>/<claude|codex>) or with no folder. Nothing is typed into the terminal.
const WORKBENCH = ['terminal', 'scm']
let lastWorkbench = 0
let lastGateway = 0
// Settings sync (C13-V): harmless preferences only, application scope, mirrored with the dashboard's own allow-list.
// No permissions, secrets, provider choices, auto-combine or history retention.
const SYNC = {
  mode: ['both', 'codex', 'claude'], theme: ['system', 'dark', 'light'], motion: [true, false],
  sendKey: ['ctrl', 'enter'], lean: ['quality', 'balanced', 'saver'], editor: ['codex', 'claude'], reactive: [true, false],
}
let settingsRev = 0
const syncValid = (k, v) => Object.hasOwn(SYNC, k) && SYNC[k].includes(v)
// Only values the user set explicitly in their user settings are sent, so the dashboard keeps its own choices otherwise.
function syncValues() {
  const out = {}
  for (const k of Object.keys(SYNC)) {
    const v = (config().inspect(k) || {}).globalValue
    if (v !== undefined && syncValid(k, v)) out[k] = v
  }
  return out
}
function sendWorkspace(host) {
  const trusted = vscode.workspace.isTrusted && !vscode.env.remoteName
  const roots = vscode.workspace.workspaceFolders || []
  const editor = vscode.window.activeTextEditor
  const selected = roots.length === 1 ? roots[0] : editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)
  const folder = trusted && selected?.uri.scheme === 'file' ? selected.uri.fsPath : null
  host.webview.postMessage({cmd:'workspace', trusted:!!trusted, folder})
}
function refreshWorkspace() {
  for (const h of hosts) if (h.connected) sendWorkspace(h)
}
function sendSettings(host) { host.webview.postMessage({ cmd: 'settings', rev: ++settingsRev, values: syncValues() }) }
async function settingsFromDashboard(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return 0
  let written = 0
  for (const [k, v] of Object.entries(values)) {
    if (!syncValid(k, v)) { testState.settingsRejected++; continue }
    await config().update(k, v, vscode.ConfigurationTarget.Global)
    written++
  }
  testState.settingsWritten += written
  return written
}
const commandTitle = id => (COMMANDS.find(c => c[0] === id) || [])[2] || id

let log
let statusItem
let server = null            // { proc, url, origin, embeddable }
let starting = null          // Promise<server> while starting
let lastError = ''
let pendingPrefill = null    // text waiting for a connected dashboard
let pendingCommand = null    // registry id waiting for a loaded dashboard
const awaiting = new Map()   // registry id -> timer until the dashboard answers
const hosts = new Set()      // { webview, kind, loaded, connected, sig }
const testState = { prefillAcks: 0, forwarded: 0, commandsForwarded: 0, commandsOk: 0, commandsFailed: 0, commandsUnanswered: 0, commandsRejected: 0, gatewayOpened: [], gatewayRejected: 0, settingsApplied: [], settingsWritten: 0, settingsRejected: 0, workbenchOpened: [], workbenchRejected: 0 }

const config = () => vscode.workspace.getConfiguration('dualConsole')
// Paths to run come from user settings or defaults only, never from a workspace or folder setting,
// so an opened project cannot make the extension start a different program.
function userSetting(key) {
  const i = config().inspect(key) || {}
  const v = i.globalValue !== undefined ? i.globalValue : i.defaultValue
  return String(v === undefined || v === null ? '' : v).trim()
}
const redact = text => String(text).replace(/#[0-9a-f]{16,}/gi, '#<private>')

function nodeExe() {
  const set = userSetting('node')
  if (set) return set
  const standard = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe')
  return fs.existsSync(standard) ? standard : 'node'
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    const k = cp.spawn(taskkill, ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    k.on('error', () => { try { proc.kill() } catch {} })
  } else {
    try { proc.kill() } catch {}
  }
}

// True when the running server lets VS Code webviews show it (the --embed headers).
function probeFraming(url) {
  return new Promise(resolve => {
    const u = new URL(url)
    const req = http.get({ host: u.hostname, port: u.port, path: '/', headers: { Host: u.host } }, res => {
      res.resume()
      const csp = String(res.headers['content-security-policy'] || '')
      const ancestors = (csp.match(/frame-ancestors([^;]*)/i) || [])[1] || ''
      resolve(!res.headers['x-frame-options'] && /vscode-webview:/i.test(ancestors))
    })
    req.on('error', () => resolve(false))
    req.setTimeout(5000, () => { req.destroy(); resolve(false) })
  })
}

function startServer() {
  if (server && server.proc.exitCode === null) return Promise.resolve(server)
  if (starting) return starting
  starting = new Promise((resolve, reject) => {
    const dir = userSetting('folder')
    const entry = path.join(dir, 'server.mjs')
    if (!dir || !fs.existsSync(entry)) {
      reject(new Error('Could not find server.mjs in "' + dir + '". Set "Dual Console: Folder" in Settings.'))
      return
    }
    log.appendLine('Starting the Dual Console server from ' + dir)
    let proc
    try {
      proc = cp.spawn(nodeExe(), [entry, '--embed'], { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      reject(new Error('Could not start Node.js: ' + e.message))
      return
    }
    let out = ''
    let settled = false
    const settle = async (err, url) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) { killTree(proc); reject(err); return }
      const embeddable = await probeFraming(url)
      server = { proc, url, origin: new URL(url).origin, embeddable }
      log.appendLine('Server ready on ' + server.origin + (embeddable
        ? ' (VS Code may show it).'
        : ' (this dashboard version blocks VS Code tabs; showing the fallback).'))
      resolve(server)
    }
    const timer = setTimeout(() => settle(new Error('The Dual Console server did not start within 20 seconds.')), START_TIMEOUT_MS)
    proc.stdout.setEncoding('utf8').on('data', text => {
      out = (out + text).slice(-4000)
      log.append(redact(text))
      const match = out.match(/http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{16,}/i)
      if (match) settle(null, match[0])
    })
    proc.stderr.setEncoding('utf8').on('data', text => log.append(redact(text)))
    proc.on('error', e => settle(new Error('Could not start Node.js: ' + e.message)))
    proc.on('exit', code => {
      log.appendLine('Server stopped (exit code ' + code + ').')
      if (server && server.proc === proc) {
        server = null
        lastError = 'The Dual Console server stopped unexpectedly. Press Try again to restart it.'
        for (const h of hosts) h.connected = false
        renderAll()
      }
      settle(new Error('The Dual Console server stopped before it was ready (exit code ' + code + ').'))
    })
  }).finally(() => { starting = null })
  return starting
}

function stopServer() {
  if (server) { killTree(server.proc); server = null }
  for (const h of hosts) h.connected = false
}

function themeKind() {
  const k = vscode.window.activeColorTheme.kind
  return k === vscode.ColorThemeKind.Light ? 'light'
    : k === vscode.ColorThemeKind.HighContrast ? 'high-contrast'
    : k === vscode.ColorThemeKind.HighContrastLight ? 'high-contrast-light'
    : 'dark'
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

function page(state) {
  const nonce = crypto.randomBytes(16).toString('base64')
  const csp = [
    "default-src 'none'",
    'frame-src http://127.0.0.1:*',
    "style-src 'nonce-" + nonce + "'",
    "script-src 'nonce-" + nonce + "'",
  ].join('; ')
  const style = `
    html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; background: var(--vscode-sideBar-background, var(--vscode-editor-background)); color: var(--vscode-foreground); font: 13px var(--vscode-font-family); }
    iframe { border: 0; width: 100%; height: 100%; display: block; background: transparent; }
    .box { padding: 18px 16px; line-height: 1.5; }
    .box h2 { font-size: 14px; margin: 0 0 8px; }
    .box p { margin: 0 0 12px; color: var(--vscode-descriptionForeground); }
    button { font: inherit; padding: 5px 12px; margin: 0 8px 8px 0; border: 0; border-radius: 2px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
    button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }`
  let body
  if (state.kind === 'embedded') {
    body = '<iframe id="dc" title="Dual Console" src="' + escapeHtml(state.url) + '"'
      + ' sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"'
      + ' allow="clipboard-write" referrerpolicy="no-referrer"></iframe>'
  } else if (state.kind === 'blocked') {
    body = '<div class="box"><h2>Dual Console is running</h2>'
      + '<p>This version of the dashboard can\'t appear inside VS Code yet. Codex is adding that. '
      + 'Open it in your browser for now, then press Restart after the update.</p>'
      + '<button data-cmd="openBrowser">Open in browser</button><button class="secondary" data-cmd="restart">Restart</button></div>'
  } else if (state.kind === 'error') {
    body = '<div class="box"><h2>Dual Console could not start</h2><p>' + escapeHtml(state.message) + '</p>'
      + '<button data-cmd="restart">Try again</button><button class="secondary" data-cmd="settings">Settings</button>'
      + '<button class="secondary" data-cmd="showLog">Show log</button></div>'
  } else {
    body = '<div class="box"><p>Starting Dual Console…</p></div>'
  }
  const origin = state.kind === 'embedded' ? state.origin : ''
  const script = `
    const COMMANDS = ${JSON.stringify(COMMAND_IDS)};
    const GATEWAY = ${JSON.stringify(GATEWAY_IDS)};
    const MAX = ${MAX_PROMPT};
    const WORKBENCH = ${JSON.stringify(WORKBENCH)};
    const SYNC = ${JSON.stringify(SYNC)};
    const vscode = acquireVsCodeApi();
    const frame = document.getElementById('dc');
    const origin = ${JSON.stringify(origin)};
    let loaded = false, queue = [];
    const toFrame = msg => { if (frame && loaded) frame.contentWindow.postMessage(msg, origin); else queue.push(msg); };
    if (frame) frame.addEventListener('load', () => {
      loaded = true;
      frame.contentWindow.postMessage({ type: 'dual-console/hello' }, origin);
      for (const m of queue.splice(0)) frame.contentWindow.postMessage(m, origin);
      vscode.postMessage({ cmd: 'frameLoaded' });
    });
    window.addEventListener('message', e => {
      const d = e.data || {};
      if (frame && e.source === frame.contentWindow) {
        if (e.origin !== origin) return;
        if (d.type === 'dual-console/ready') vscode.postMessage({ cmd: 'connected' });
        if (d.type === 'dual-console/prefilled') vscode.postMessage({ cmd: 'prefilled' });
        if (d.type === 'dual-console/command-result' && COMMANDS.includes(d.command) && typeof d.ok === 'boolean')
          vscode.postMessage({ cmd: 'commandResult', command: d.command, ok: d.ok });
        if (d.type === 'dual-console/settings-applied' && Number.isSafeInteger(d.rev) && Array.isArray(d.accepted) && Array.isArray(d.rejected))
          vscode.postMessage({ cmd: 'settingsApplied', rev: d.rev, accepted: d.accepted.filter(k => typeof k === 'string').slice(0, 20), rejected: d.rejected.filter(k => typeof k === 'string').slice(0, 20) });
        if (d.type === 'dual-console/settings-changed' && d.values && typeof d.values === 'object' && !Array.isArray(d.values)) {
          const values = {};
          for (const [k, v] of Object.entries(d.values)) if (Object.hasOwn(SYNC, k) && SYNC[k].includes(v)) values[k] = v;
          if (Object.keys(values).length) vscode.postMessage({ cmd: 'settingsChanged', values });
        }
        if (d.type === 'dual-console/gateway') {
          const ok = Array.isArray(d.targets) && d.targets.length > 0 && d.targets.length <= GATEWAY.length
            && d.targets.every(t => GATEWAY.includes(t)) && new Set(d.targets).size === d.targets.length
            && typeof d.text === 'string' && d.text.trim().length > 0 && d.text.length <= MAX;
          vscode.postMessage(ok ? { cmd: 'gateway', targets: d.targets, text: d.text } : { cmd: 'gatewayRejected' });
        }
        if (d.type === 'dual-console/workbench') {
          const ok = WORKBENCH.includes(d.action) && (d.cwd === undefined || (typeof d.cwd === 'string' && d.cwd.length > 0 && d.cwd.length <= 1000));
          vscode.postMessage(ok ? { cmd: 'workbench', action: d.action, cwd: d.cwd } : { cmd: 'workbenchRejected' });
        }
        return;
      }
      if (d.cmd === 'workspace') toFrame({type:'dual-console/workspace', folder:d.folder, trusted:d.trusted});
      if (d.cmd === 'command') {
        if (typeof d.id === 'string' && COMMANDS.includes(d.id)) { toFrame({ type: 'dual-console/command', command: d.id }); vscode.postMessage({ cmd: 'commandForwarded', command: d.id }); }
        else vscode.postMessage({ cmd: 'commandRejected' });
      }
      if (d.cmd === 'prefill' && typeof d.text === 'string') { toFrame({ type: 'dual-console/prefill', text: d.text }); vscode.postMessage({ cmd: 'forwarded' }); }
      if (d.cmd === 'theme' && typeof d.kind === 'string') toFrame({ type: 'dual-console/theme', kind: d.kind });
      if (d.cmd === 'gatewayResult' && d.results && typeof d.results === 'object') toFrame({ type: 'dual-console/gateway-result', results: d.results });
      if (d.cmd === 'workbenchResult' && WORKBENCH.includes(d.action) && typeof d.result === 'string') toFrame({ type: 'dual-console/workbench-result', action: d.action, result: d.result });
      if (d.cmd === 'settings' && Number.isSafeInteger(d.rev) && d.values && typeof d.values === 'object') toFrame({ type: 'dual-console/settings', rev: d.rev, values: d.values });
    });
    for (const b of document.querySelectorAll('button[data-cmd]')) b.addEventListener('click', () => vscode.postMessage({ cmd: b.dataset.cmd }));
  `
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="' + csp + '">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<style nonce="' + nonce + '">' + style + '</style></head><body>'
    + body + '<script nonce="' + nonce + '">' + script + '</script></body></html>'
}

function stateFor() {
  if (server && server.embeddable) return { kind: 'embedded', url: server.url, origin: server.origin }
  if (server) return { kind: 'blocked' }
  if (lastError) return { kind: 'error', message: lastError }
  return { kind: 'starting' }
}

// Re-render a view only when its state really changes, so an open dashboard (and the
// conversation inside it) is never reloaded just because another view was opened.
function render(host, force) {
  const s = stateFor()
  const sig = s.kind + '|' + (s.url || '') + '|' + (s.message || '')
  if (!force && host.sig === sig) return
  host.sig = sig
  host.renders = (host.renders || 0) + 1
  host.loaded = false
  host.connected = false
  host.webview.html = page(s)
}

function renderAll() { for (const h of hosts) render(h) }

async function ensureRunning() {
  try {
    lastError = ''
    if (!server) { renderAll(); await startServer() }
    return true
  } catch (e) {
    lastError = e.message
    log.appendLine('Error: ' + redact(e.message))
    return false
  } finally {
    renderAll()
  }
}

function attach(webview, kind) {
  const host = { webview, kind, loaded: false, connected: false }
  hosts.add(host)
  webview.options = { enableScripts: true, localResourceRoots: [] }
  webview.onDidReceiveMessage(async msg => {
    if (!msg || typeof msg.cmd !== 'string') return
    if (msg.cmd === 'frameLoaded') {
      host.loaded = true
      webview.postMessage({ cmd: 'theme', kind: themeKind() })
      if (pendingPrefill !== null) deliverPrefill(host)
      if (pendingCommand !== null) deliverCommand(host)
    }
    if (msg.cmd === 'connected') {
      host.connected = true
      sendWorkspace(host)
      sendSettings(host)
      if (pendingPrefill !== null) deliverPrefill(host)
      if (pendingCommand !== null) deliverCommand(host)
    }
    if (msg.cmd === 'forwarded') testState.forwarded++
    if (msg.cmd === 'commandForwarded') testState.commandsForwarded++
    if (msg.cmd === 'commandRejected') testState.commandsRejected++
    if (msg.cmd === 'commandResult' && COMMAND_IDS.includes(msg.command) && typeof msg.ok === 'boolean') commandResult(msg.command, msg.ok)
    if (msg.cmd === 'gatewayRejected') testState.gatewayRejected++
    if (msg.cmd === 'settingsApplied') testState.settingsApplied.push({ rev: msg.rev, accepted: msg.accepted, rejected: msg.rejected })
    if (msg.cmd === 'settingsChanged') await settingsFromDashboard(msg.values)
    if (msg.cmd === 'gateway') {
      const results = await openGateway(msg.targets, msg.text)
      webview.postMessage({ cmd: 'gatewayResult', results })
    }
    if (msg.cmd === 'workbenchRejected') testState.workbenchRejected++
    if (msg.cmd === 'workbench') {
      const result = await openWorkbench(msg.action, msg.cwd)
      webview.postMessage({ cmd: 'workbenchResult', action: msg.action, result })
    }
    if (msg.cmd === 'prefilled') testState.prefillAcks++
    if (msg.cmd === 'openBrowser') vscode.commands.executeCommand('dualConsole.openInBrowser')
    if (msg.cmd === 'restart') vscode.commands.executeCommand('dualConsole.restart')
    if (msg.cmd === 'settings') vscode.commands.executeCommand('workbench.action.openSettings', 'dualConsole')
    if (msg.cmd === 'showLog') log.show(true)
  })
  render(host, true)
  ensureRunning()
  return host
}

function deliverPrefill(host) {
  if (pendingPrefill === null) return
  host.webview.postMessage({ cmd: 'prefill', text: pendingPrefill })
  pendingPrefill = null
}

function deliverCommand(host) {
  if (pendingCommand === null) return
  const id = pendingCommand
  pendingCommand = null
  host.webview.postMessage({ cmd: 'command', id })
  clearTimeout(awaiting.get(id))
  awaiting.set(id, setTimeout(() => {
    awaiting.delete(id)
    testState.commandsUnanswered++
    vscode.window.setStatusBarMessage('Dual Console did not respond to "' + commandTitle(id) + '". It may need an update; try Restart Dashboard.', 5000)
  }, RESULT_TIMEOUT_MS))
}

function commandResult(id, ok) {
  if (!awaiting.has(id)) return
  clearTimeout(awaiting.get(id))
  awaiting.delete(id)
  if (ok) { testState.commandsOk++; return }
  testState.commandsFailed++
  vscode.window.setStatusBarMessage('Dual Console could not run "' + commandTitle(id) + '" right now.', 5000)
}

function gatewayUri(target, text) {
  const g = GATEWAY[target]
  // Uri.from keeps this query as the decoded form, so the encoded prompt arrives intact after transport.
  return vscode.Uri.from({ scheme: vscode.env.uriScheme, authority: g.extension, path: g.path, query: 'prompt=' + encodeURIComponent(text) })
}

// Validated again here: fixed targets, text only, length cap, at most one hand-off every 2 seconds.
async function openGateway(targets, text) {
  const results = {}
  const valid = Array.isArray(targets) && targets.length > 0 && targets.every(t => GATEWAY_IDS.includes(t))
    && new Set(targets).size === targets.length && typeof text === 'string' && text.trim() && text.length <= MAX_PROMPT
  if (!valid) { testState.gatewayRejected++; return results }
  const now = Date.now()
  if (now - lastGateway < GATEWAY_GAP_MS) { for (const t of targets) results[t] = 'busy'; return results }
  lastGateway = now
  const missing = []
  for (const t of targets) {
    if (!vscode.extensions.getExtension(GATEWAY[t].extension)) { results[t] = 'missing'; missing.push(GATEWAY[t].name); continue }
    try {
      results[t] = (await vscode.env.openExternal(gatewayUri(t, text))) ? 'opened' : 'failed'
      if (results[t] === 'opened') testState.gatewayOpened.push(t)
    } catch { results[t] = 'failed' }
  }
  if (missing.length) vscode.window.showInformationMessage('Install the ' + missing.join(' and ') + ' extension to hand prompts to it.')
  else vscode.window.setStatusBarMessage('Dual Console: prompt placed in ' + targets.map(t => GATEWAY[t].name).join(' and ') + '. Review and send it there.', 6000)
  return results
}

function agentWorktrees() {
  if (process.env.DC_TEST_OUT && process.env.DC_AGENT_WORKTREES) return process.env.DC_AGENT_WORKTREES
  return path.join(process.env.LOCALAPPDATA || path.join(require('os').homedir(), '.local', 'share'), 'DualConsole', 'worktrees')
}

// The real path of an agent copy, or null. Exactly <worktrees>/<session id>/<claude|codex>, a git worktree.
function agentCopy(p) {
  if (typeof p !== 'string' || !p || p.length > 1000) return null
  let real, base
  try { real = fs.realpathSync.native(p); base = fs.realpathSync.native(agentWorktrees()) } catch { return null }
  const rel = path.relative(base, real)
  const parts = rel.split(path.sep)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || parts.length !== 2) return null
  if (!/^[a-z0-9][a-z0-9-]{3,39}$/i.test(parts[0]) || !['claude', 'codex'].includes(parts[1])) return null
  try { if (!fs.statSync(real).isDirectory() || !fs.statSync(path.join(real, '.git')).isFile()) return null } catch { return null }
  return real
}

// Validated again here. Opens only; never types or runs anything. At most one action a second.
async function openWorkbench(action, cwd) {
  const folder = cwd === undefined || cwd === null ? null : agentCopy(cwd)
  if (!WORKBENCH.includes(action) || (cwd !== undefined && cwd !== null && !folder)) { testState.workbenchRejected++; return 'rejected' }
  const now = Date.now()
  if (now - lastWorkbench < 1000) return 'busy'
  lastWorkbench = now
  const label = folder ? path.basename(path.dirname(folder)) + '/' + path.basename(folder) : null
  try {
    if (action === 'terminal') {
      const t = vscode.window.createTerminal({ name: label ? 'Dual agent ' + label : 'Dual Console', cwd: folder || undefined })
      t.show()
      testState.workbenchOpened.push({ action, cwd: folder, name: t.name })
      return 'opened'
    }
    let repo = false
    if (folder) try { await vscode.commands.executeCommand('git.openRepository', folder); repo = true } catch {}
    await vscode.commands.executeCommand('workbench.view.scm')
    testState.workbenchOpened.push({ action, cwd: folder, repo })
    if (folder && !repo) vscode.window.setStatusBarMessage('Dual Console: Source Control opened; the agent copy could not be added (is the Git extension on?).', 6000)
    return folder && !repo ? 'opened-view' : 'opened'
  } catch { return 'failed' }
}

// C16: call the dashboard's own API with its private key (only fixed routes and operations are used here).
function dashboardApi(route, body) {
  return new Promise((resolve, reject) => {
    if (!server) return reject(new Error('Dual Console is not running.'))
    const u = new URL(server.url)
    const data = Buffer.from(JSON.stringify(body))
    const req = http.request({ host: u.hostname, port: u.port, method: 'POST', path: '/api/' + route, headers: {
      Host: u.host, Origin: u.origin, Authorization: 'Bearer ' + u.hash.slice(1), 'Content-Type': 'application/json', 'Content-Length': data.length } }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', t => { text += t })
      res.on('end', () => { let json = {}; try { json = JSON.parse(text) } catch {}; res.statusCode === 200 ? resolve(json) : reject(new Error(json.error || 'Request failed.')) })
    })
    req.on('error', () => reject(new Error('Could not reach Dual Console.')))
    req.setTimeout(30000, () => req.destroy())
    req.end(data)
  })
}
const LOCAL_OPS = ['status', 'on', 'off', 'startup']
async function localPower(op, enabled) {
  if (!LOCAL_OPS.includes(op)) throw new Error('Unsupported operation.')
  if (!(await ensureRunning()) || !server) throw new Error(lastError || 'Dual Console could not start.')
  return dashboardApi('local-power', op === 'startup' ? { op, enabled: enabled === true } : { op })
}
async function localModelsMenu() {
  try {
    const s = await localPower('status')
    if (!s.installed) { vscode.window.showInformationMessage('Ollama is not installed. Install it from ollama.com to use local models.'); return }
    const state = s.running ? 'Running' + (s.models.length ? ' · ' + s.models.map(m => m.name).join(', ') : '') : 'Off'
    const pick = await vscode.window.showQuickPick([
      { label: s.running ? '$(debug-stop) Turn local models off' : '$(play) Turn local models on', op: s.running ? 'off' : 'on' },
      { label: s.startsWithWindows ? '$(close) Stop starting with Windows' : '$(check) Start with Windows', op: 'startup', enabled: !s.startsWithWindows },
    ], { title: 'Local models · ' + state, placeHolder: 'Ollama uses memory only while it is on' })
    if (!pick) return
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Dual Console: local models…' }, () => localPower(pick.op, pick.enabled))
    vscode.window.setStatusBarMessage('Local models: ' + (r.running ? 'on' : 'off') + (r.startsWithWindows ? ' · starts with Windows' : ''), 5000)
  } catch (e) { vscode.window.showWarningMessage('Local models: ' + e.message) }
}

// Show the dashboard, then hand it one registry command. Nothing is ever sent to a model.
async function runDashboardCommand(id) {
  if (!COMMAND_IDS.includes(id)) return
  pendingCommand = id
  if (panel && panel.visible) panel.reveal()
  else await vscode.commands.executeCommand(VIEW_ID + '.focus')
  const ready = [...hosts].filter(h => h.loaded)
  const target = ready.find(h => h.kind === 'panel' && panel && panel.visible) || ready.find(h => h.kind === 'view') || ready[0]
  if (target) deliverCommand(target)
  if (server && !server.embeddable) {
    pendingCommand = null
    const pick = await vscode.window.showInformationMessage(
      'Dual Console can\'t appear inside VS Code in this version. Use "' + commandTitle(id) + '" in the browser instead.', 'Open in browser')
    if (pick === 'Open in browser') vscode.commands.executeCommand('dualConsole.openInBrowser')
  }
}

class ViewProvider {
  resolveWebviewView(view) {
    const host = attach(view.webview, 'view')
    view.onDidDispose(() => hosts.delete(host))
  }
}

let panel = null
function openPanel() {
  if (panel) { panel.reveal(); return panel }
  panel = vscode.window.createWebviewPanel('dualConsole.panel', 'Dual Console', vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] })
  const host = attach(panel.webview, 'panel')
  panel.onDidDispose(() => { hosts.delete(host); panel = null })
  return panel
}

function buildPrompt(editor) {
  const doc = editor.document
  const parts = editor.selections.filter(s => !s.isEmpty).map(s => doc.getText(s))
  let code = parts.join('\n\n')
  let note = ''
  if (code.length > MAX_PROMPT - 400) { code = code.slice(0, MAX_PROMPT - 400); note = '\n(Selection shortened to fit.)' }
  const name = vscode.workspace.asRelativePath(doc.uri, false)
  const fence = '`'.repeat(3)
  return 'About this ' + doc.languageId + ' from ' + name + ':\n\n' + fence + doc.languageId + '\n' + code + '\n' + fence + note + '\n\n'
}

function updateStatusBar() {
  if (config().get('statusBar')) statusItem.show(); else statusItem.hide()
}

function activate(context) {
  log = vscode.window.createOutputChannel('Dual Console')
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusItem.text = '$(comment-discussion) Dual'
  statusItem.tooltip = 'Open Dual Console (Ctrl+Alt+D)'
  statusItem.command = 'dualConsole.open'
  updateStatusBar()

  context.subscriptions.push(
    log, statusItem,
    vscode.window.registerWebviewViewProvider(VIEW_ID, new ViewProvider(), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('dualConsole.open', () => vscode.commands.executeCommand(VIEW_ID + '.focus')),
    vscode.commands.registerCommand('dualConsole.openInEditor', () => { openPanel() }),
    vscode.commands.registerCommand('dualConsole.openInBrowser', async () => {
      if (await ensureRunning() && server) vscode.env.openExternal(vscode.Uri.parse(server.url, true))
    }),
    vscode.commands.registerCommand('dualConsole.restart', async () => {
      stopServer()
      lastError = ''
      await ensureRunning()
    }),
    vscode.commands.registerCommand('dualConsole.askSelection', async () => {
      const editor = vscode.window.activeTextEditor
      if (!editor || editor.selections.every(s => s.isEmpty)) {
        vscode.window.showInformationMessage('Select some text first, then ask Codex + Claude about it.')
        return
      }
      const text = buildPrompt(editor)
      pendingPrefill = text
      if (panel && panel.visible) panel.reveal()
      else await vscode.commands.executeCommand(VIEW_ID + '.focus')
      const ready = [...hosts].filter(h => h.loaded)
      const target = ready.find(h => h.kind === 'panel' && panel && panel.visible) || ready.find(h => h.kind === 'view') || ready[0]
      if (target) deliverPrefill(target)
      if (server && !server.embeddable) {
        // The dashboard can't be shown here yet, so the text can't be placed for you.
        pendingPrefill = null
        const pick = await vscode.window.showInformationMessage(
          'Dual Console can\'t appear inside VS Code until Codex finishes its update. Copy the prompt to paste into the browser?', 'Copy prompt')
        if (pick === 'Copy prompt') await vscode.env.clipboard.writeText(text)
      }
    }),
    ...COMMANDS.map(([id, command]) => vscode.commands.registerCommand(command, () => runDashboardCommand(id))),
    vscode.commands.registerCommand('dualConsole.localModels', localModelsMenu),
    vscode.commands.registerCommand('dualConsole.gateway', async () => {
      const editor = vscode.window.activeTextEditor
      const selected = editor && !editor.selections.every(s => s.isEmpty) ? buildPrompt(editor) : ''
      const text = selected || await vscode.window.showInputBox({ prompt: 'Prompt to place in Claude Code and Codex (you send it there)', ignoreFocusOut: true })
      if (text && text.trim()) await openGateway(['claude', 'codex'], text)
    }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      for (const h of hosts) h.webview.postMessage({ cmd: 'theme', kind: themeKind() })
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(refreshWorkspace),
    vscode.workspace.onDidGrantWorkspaceTrust(refreshWorkspace),
    vscode.window.onDidChangeActiveTextEditor(editor=>{
      if(editor && (vscode.workspace.workspaceFolders||[]).length>1)refreshWorkspace()
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('dualConsole.statusBar')) updateStatusBar()
      if (Object.keys(SYNC).some(k => e.affectsConfiguration('dualConsole.' + k))) for (const h of hosts) if (h.connected) sendSettings(h)
    }),
    { dispose: stopServer },
  )

  // Read-only state for the extension's own tests.
  return {
    _state: () => ({
      running: !!(server && server.proc.exitCode === null),
      pid: server ? server.proc.pid : null,
      origin: server ? server.origin : null,
      embeddable: server ? server.embeddable : null,
      hosts: [...hosts].map(h => ({ kind: h.kind, loaded: h.loaded, connected: h.connected, renders: h.renders || 0 })),
      pendingPrefill: pendingPrefill !== null,
      pendingCommand,
      awaiting: [...awaiting.keys()],
      lastError,
      ...testState,
    }),
    _stop: stopServer,
    // Sends an unvalidated id straight to the views, to prove the view-side check drops it.
    _rawCommand: id => { for (const h of hosts) h.webview.postMessage({ cmd: 'command', id }) },
    _gatewayUri: (target, text) => gatewayUri(target, text).toString(),
    _openGateway: (targets, text) => openGateway(targets, text),
    _openWorkbench: (action, cwd) => openWorkbench(action, cwd),
    _settingsFromDashboard: values => settingsFromDashboard(values),
    _localPower: op => localPower(op),
  }
}

function deactivate() {
  for (const t of awaiting.values()) clearTimeout(t)
  awaiting.clear()
  stopServer()
}

module.exports = { activate, deactivate }
