'use strict'
// Runs inside an isolated VS Code (Extension Development Host). Writes results to DC_TEST_OUT.
const vscode = require('vscode')
const fs = require('fs')
const os = require('os')
const path = require('path')

const OUT = process.env.DC_TEST_OUT
const ASKLOG = process.env.DC_ASK_LOG
const results = []
const sleep = ms => new Promise(r => setTimeout(r, ms))
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) })
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(fn, ms) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(200) }
  return null
}
const asks = () => (fs.existsSync(ASKLOG) ? fs.readFileSync(ASKLOG, 'utf8').split('\n').filter(Boolean).length : 0)

exports.run = async function () {
  const t0 = Date.now()
  try {
    const ext = vscode.extensions.getExtension('local-dualconsole.dual-console')
    check('extension found', !!ext)
    const api = await ext.activate()
    check('extension activates', ext.isActive)
    const cmds = await vscode.commands.getCommands(true)
    const mine = ['dualConsole.open', 'dualConsole.openInEditor', 'dualConsole.openInBrowser', 'dualConsole.askSelection', 'dualConsole.restart',
      'dualConsole.newChat', 'dualConsole.dashboardSettings', 'dualConsole.history', 'dualConsole.usage', 'dualConsole.modeDual', 'dualConsole.modeClaude',
      'dualConsole.modeCodex', 'dualConsole.exportChat', 'dualConsole.help', 'dualConsole.palette', 'dualConsole.accounts', 'dualConsole.localModels']
    check('commands registered', mine.every(c => cmds.includes(c)), mine.filter(c => !cmds.includes(c)).join(', ') || 'all ' + mine.length)
    check('view focus command exists (tab in the side bar)', cmds.includes('dualConsole.view.focus'))

    await vscode.commands.executeCommand('dualConsole.open')
    const s1 = await until(() => { const s = api._state(); return s.running && s.hosts.length ? s : null }, 30000)
    check('tab opens and starts the server', !!s1, s1 ? JSON.stringify({ pid: s1.pid, hosts: s1.hosts }) : JSON.stringify(api._state()))
    check('server allows VS Code to show it (header probe)', s1 && s1.embeddable === true, s1 && s1.embeddable)

    const loaded = await until(() => api._state().hosts.some(h => h.loaded), 20000)
    check('dashboard page loads in the tab', !!loaded)
    const ready = await until(() => api._state().hosts.some(h => h.connected), 20000)
    check('dashboard script runs inside the tab (ready handshake)', !!ready, ready ? 'ready received' : 'no ready message within 20 s')

    const doc = await vscode.workspace.openTextDocument({ language: 'javascript', content: 'function add(a, b) {\n  return a + b\n}\n' })
    const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One)
    editor.selection = new vscode.Selection(0, 0, 2, 1)
    const asksBefore = asks()
    const acksBefore = api._state().prefillAcks
    await vscode.commands.executeCommand('dualConsole.askSelection')
    const acked = await until(() => api._state().prefillAcks > acksBefore, 15000)
    check('selected code lands in the prompt box', !!acked, JSON.stringify(api._state()))
    await sleep(3000)
    check('nothing is sent automatically', asks() === asksBefore, 'ask requests: ' + (asks() - asksBefore))

    // C13-V settings sync: explicit user values reach the dashboard, live changes follow, dashboard changes come back validated.
    const applied = await until(() => api._state().settingsApplied.find(a => a.accepted.includes('mode') && a.accepted.includes('sendKey')), 10000)
    check('VS Code settings reach the dashboard', !!applied && applied.rejected.length === 0, JSON.stringify(api._state().settingsApplied))
    const cfg = () => vscode.workspace.getConfiguration('dualConsole')
    await cfg().update('lean', 'saver', vscode.ConfigurationTarget.Global)
    const live = await until(() => api._state().settingsApplied.find(a => a.accepted.includes('lean')), 10000)
    check('a settings change in VS Code is sent live', !!live, JSON.stringify(api._state().settingsApplied.slice(-2)))
    const rejBeforeS = api._state().settingsRejected
    const wrote = await api._settingsFromDashboard({ editor: 'claude', mode: 'evil', permissions: 'all' })
    check('dashboard changes are written back, bad keys and values refused', wrote === 1 && cfg().inspect('editor').globalValue === 'claude'
      && api._state().settingsRejected === rejBeforeS + 2 && cfg().inspect('mode').globalValue === 'claude', 'wrote ' + wrote)
    check('synced settings cannot be set by a project', ['mode', 'theme', 'motion', 'sendKey', 'lean', 'editor', 'reactive']
      .every(k => ext.packageJSON.contributes.configuration.properties['dualConsole.' + k].scope === 'application'))

    // C16: the extension reads local model status through the dashboard's authenticated API (status only in tests).
    const power = await api._localPower('status').catch(e => ({ error: e.message }))
    check('local model status through the dashboard API', typeof power.installed === 'boolean' && typeof power.running === 'boolean', JSON.stringify(power))
    const badOp = await api._localPower('rm').then(() => 'accepted', e => e.message)
    check('only fixed local model operations are allowed', badOp === 'Unsupported operation.', badOp)

    // C10 command bridge: registry ids only, results reported back, nothing sent to a model.
    const st = () => api._state()
    const asksBeforeCmd = asks()
    const okBefore = st().commandsOk, fwdBefore = st().commandsForwarded
    await vscode.commands.executeCommand('dualConsole.modeClaude')
    await vscode.commands.executeCommand('dualConsole.newChat')
    if (process.env.DC_COMMAND_SHIM) {
      const ok2 = await until(() => st().commandsOk >= okBefore + 2, 10000)
      check('dashboard commands reach the dashboard and report success', !!ok2, JSON.stringify(st()))
      const failBefore = st().commandsFailed
      await vscode.commands.executeCommand('dualConsole.exportChat')
      check('a failed dashboard command is reported', !!await until(() => st().commandsFailed > failBefore, 10000), 'failed ' + st().commandsFailed)
      const unBefore = st().commandsUnanswered
      await vscode.commands.executeCommand('dualConsole.help')
      check('a command with no answer times out cleanly', !!await until(() => st().commandsUnanswered > unBefore && !st().awaiting.length, 10000), JSON.stringify(st().awaiting))
    } else {
      const done = await until(() => st().commandsOk + st().commandsFailed >= okBefore + 2, 10000)
      check('dashboard answers registry commands', !!done, JSON.stringify(st()))
    }
    check('commands were forwarded by the view', st().commandsForwarded >= fwdBefore + 2, 'forwarded ' + st().commandsForwarded)
    const rejBefore = st().commandsRejected, fwdMid = st().commandsForwarded
    api._rawCommand('send')
    api._rawCommand('<img src=x>')
    const rej = await until(() => st().commandsRejected >= rejBefore + 2, 5000)
    check('ids outside the registry are dropped by the view', !!rej && st().commandsForwarded === fwdMid, 'rejected ' + st().commandsRejected)
    await sleep(1500)
    check('commands send nothing to Codex or Claude', asks() === asksBeforeCmd, 'ask requests: ' + (asks() - asksBeforeCmd))

    // C13-G gateway: prompt reaches both panels' link handlers intact, pre-fill only, validated, rate limited.
    const GLOG = process.env.DC_GATEWAY_LOG
    const glog = () => (fs.existsSync(GLOG) ? fs.readFileSync(GLOG, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [])
    const tricky = 'DC-TEST fix a+b & c=d 100% #1 "quoted" &session=x\nline two ✓'
    const res = await api._openGateway(['claude', 'codex'], tricky)
    check('gateway opens both panels', res.claude === 'opened' && res.codex === 'opened', JSON.stringify(res))
    const got = await until(() => glog().length >= 2 ? glog() : null, 10000)
    const claudeHit = got && got.find(g => g.id === 'anthropic.claude-code'), codexHit = got && got.find(g => g.id === 'openai.chatgpt')
    // Parse exactly as the real handlers do (Claude Code jSt regex + decode; Codex URLSearchParams).
    const claudeParse = q => { const m = /(?:^|&)prompt=(.*?)(?=&(?:session|windowId)=|$)/s.exec(q); if (!m) return null; const t = m[1]
      return (t.includes(' ') ? t : t.replaceAll('+', ' ')).replace(/%[0-9a-f]{2}(?:%[89ab][0-9a-f])*/gi, r => { try { return decodeURIComponent(r) } catch { return r } }) }
    check('Claude Code link carries the exact prompt', claudeHit && claudeHit.path === '/open' && claudeParse(claudeHit.query) === tricky, claudeHit && claudeHit.query.slice(0, 120))
    check('Codex link carries the exact prompt', codexHit && codexHit.path === '/' && new URLSearchParams(codexHit.query).get('prompt') === tricky && [...new URLSearchParams(codexHit.query).keys()].join() === 'prompt', codexHit && codexHit.query.slice(0, 120))
    const busy = await api._openGateway(['claude'], 'DC-TEST again')
    check('a second hand-off within 2 s is refused', busy.claude === 'busy', JSON.stringify(busy))
    const rejBeforeG = st().gatewayRejected
    for (const bad of [[['claude', 'claude'], 'x'], [['terminal'], 'x'], [[], 'x'], [['codex'], '   '], [['codex'], 'x'.repeat(20000)]]) await api._openGateway(bad[0], bad[1])
    check('invalid targets or text are refused', st().gatewayRejected === rejBeforeG + 5, 'rejected ' + (st().gatewayRejected - rejBeforeG))
    await sleep(1500)
    check('gateway sends nothing to Codex or Claude', asks() === asksBeforeCmd && glog().length === 2, 'asks ' + (asks() - asksBeforeCmd) + ', links ' + glog().length)

    // C22 workbench: terminal and Source Control open only at an agent copy, nothing is typed.
    const AW = process.env.DC_AGENT_WORKTREES, wtc = path.join(AW, 'sess-t001', 'claude')
    const termsBefore = vscode.window.terminals.length
    const term = await api._openWorkbench('terminal', wtc)
    const newTerm = vscode.window.terminals.find(t => t.name === 'Dual agent sess-t001/claude')
    check('terminal opens at the agent copy', term === 'opened' && newTerm && String(newTerm.creationOptions.cwd).toLowerCase() === fs.realpathSync.native(wtc).toLowerCase(), term + ' ' + (newTerm && newTerm.creationOptions.cwd))
    check('a second action within 1 s waits', (await api._openWorkbench('scm')) === 'busy')
    await sleep(1100)
    const scm = await api._openWorkbench('scm', wtc)
    check('Source Control opens for the agent copy', scm === 'opened' || scm === 'opened-view', scm)
    const rejW = st().workbenchRejected
    for (const bad of [['terminal', os.tmpdir()], ['terminal', path.join(AW, 'sess-t001')], ['terminal', path.join(AW, 'sess-t001', 'other')], ['terminal', path.join(wtc, '..', '..', '..')], ['run', wtc], ['terminal', 'x'.repeat(2000)]]) await api._openWorkbench(bad[0], bad[1])
    check('other folders and actions are refused', st().workbenchRejected === rejW + 6 && vscode.window.terminals.length === termsBefore + 1, 'rejected ' + (st().workbenchRejected - rejW) + ', terminals +' + (vscode.window.terminals.length - termsBefore))
    if (newTerm) newTerm.dispose()

    const viewRendersBefore = api._state().hosts.find(h => h.kind === 'view').renders
    await vscode.commands.executeCommand('dualConsole.openInEditor')
    const both = await until(() => { const s = api._state(); return s.hosts.length >= 2 && s.hosts.every(h => h.loaded) ? s : null }, 20000)
    check('editor tab also loads', !!both, JSON.stringify(api._state().hosts))
    const viewRendersAfter = api._state().hosts.find(h => h.kind === 'view').renders
    check('side bar dashboard not reloaded by the editor tab', viewRendersAfter === viewRendersBefore, 'renders ' + viewRendersBefore + ' -> ' + viewRendersAfter)

    const pid = api._state().pid
    api._stop()
    const gone = await until(() => !alive(pid), 10000)
    check('server stops on cleanup', !!gone, 'pid ' + pid)
  } catch (e) {
    check('unexpected error', false, (e && e.stack) || e)
  } finally {
    check('duration', true, Math.round((Date.now() - t0) / 1000) + ' s')
    fs.writeFileSync(OUT, JSON.stringify(results, null, 1))
  }
}
