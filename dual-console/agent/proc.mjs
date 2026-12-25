// Agent mode (C23, Claude): child-process helpers shared by the drivers.
import {spawn} from 'node:child_process'
import path from 'node:path'

// Kill a process and everything it started (Windows: taskkill /T /F).
export function killTree(child) {
  if (!child || !child.pid || child.exitCode !== null || child.signalCode) return
  const force = () => { if (child.exitCode === null && !child.signalCode) try { child.kill('SIGKILL') } catch {} }
  if (process.platform === 'win32') {
    let k
    const timer = setTimeout(() => {
      force()
      if (k && k.exitCode === null && !k.signalCode) try { k.kill('SIGKILL') } catch {}
    }, 1500)
    timer.unref?.()
    child.once('close', () => { if (!k || k.exitCode !== null || k.signalCode) clearTimeout(timer) })
    try {
      k = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'})
      k.once('error', force)
      k.once('exit', code => { if (code !== 0) force() })
      k.once('close', () => { if (child.exitCode !== null || child.signalCode) clearTimeout(timer) })
    } catch { force() }
  } else force()
}

// Spawn a JSON-lines process. onMessage(obj) gets every parsed stdout line; stderr is kept (bounded).
export function jsonProcess(exe, args, {cwd, env, onMessage, onExit}) {
  const child = spawn(exe, args, {cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']})
  let buf = '', err = ''
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d
    if (buf.length > 64 * 1024 * 1024) { buf = ''; killTree(child); return }
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      if (!line) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      try { onMessage(msg) } catch (e) { err += '\n' + e.message }
    }
  })
  child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-8000) })
  child.stdin.on('error', () => {})
  child.on('close', code => onExit?.(code, err))
  // A process error does not prove the process and its pipes have closed.
  child.on('error', e => { err = (err + '\nCLI process error: ' + e.message).slice(-8000) })
  return {child, send: obj => { if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.write(JSON.stringify(obj) + '\n') }, end: () => { try { child.stdin.end() } catch {} }}
}

// Strip anything that could redirect billing or inject configuration into a child process.
export function cleanEnv(env) {
  const out = {}
  for (const [k, v] of Object.entries(env || {})) if (!/^(ANTHROPIC_|OPENAI_|CODEX_API|CLAUDE_CODE_OAUTH|AWS_|GOOGLE_|AZURE_|NODE_OPTIONS|ELECTRON_|VSCODE_|CLAUDECODE)/i.test(k)) out[k] = v
  return out
}
