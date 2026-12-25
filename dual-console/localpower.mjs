// Local model power control (C16, owned by Claude). Lets the user turn Ollama on and off from Dual Console
// so it does not have to run all the time.
// status() -> {installed, running, models:[{name, vramMB}], memoryMB, startsWithWindows}
// on()  -> starts a hidden, loopback-only Ollama server with cloud features off (for that process only)
// off() -> unloads loaded models, then stops this user's Ollama server and tray app
// setStartWithWindows(boolean) -> moves Ollama's own Startup shortcut out of (or back into) the Startup folder
// No user-supplied strings reach any command. Nothing outside Ollama's own processes and shortcut is touched.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {spawn as nodeSpawn, execFile as nodeExecFile} from 'node:child_process'
import {Notice} from './providers.mjs'

const HOST = '127.0.0.1'
const PORT = 11434
const LINK = 'Ollama.lnk'

export function createLocalPower({
  spawnImpl = nodeSpawn,
  execFileImpl = nodeExecFile,
  request = http.request,
  localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  systemRoot = process.env.SystemRoot || 'C:\\Windows',
  user = process.env.USERNAME || os.userInfo().username,
  env = process.env,
  port = PORT,
  wait = ms => new Promise(r => setTimeout(r, ms)),
  startMs = 20000,
} = {}) {
  const exe = path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe')
  const startup = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', LINK)
  const parked = path.join(localAppData, 'DualConsole', 'startup-disabled', LINK)
  const taskkill = path.join(systemRoot, 'System32', 'taskkill.exe')

  function call(method, route, body, ms = 3000) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
      const req = request({host: HOST, port, method, path: route, headers: {'content-type': 'application/json', ...(data ? {'content-length': data.length} : {})}}, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', t => { text += t; if (text.length > 1_000_000) req.destroy() })
        res.on('end', () => { if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode)); try { resolve(JSON.parse(text || '{}')) } catch { reject(new Error('bad json')) } })
      })
      req.on('error', reject)
      req.setTimeout(ms, () => req.destroy(new Error('timeout')))
      if (data) req.write(data)
      req.end()
    })
  }

  async function loaded() {
    const ps = await call('GET', '/api/ps')
    return (Array.isArray(ps?.models) ? ps.models : []).map(m => ({name: String(m?.name || m?.model || ''), vramMB: Math.round(Number(m?.size_vram) / 1048576) || 0,
      sizeMB: Math.round(Number(m?.size) / 1048576) || 0})).filter(m => /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(m.name))
  }

  async function running() {
    try { await call('GET', '/api/version', undefined, 1500); return true } catch { return false }
  }

  async function status() {
    const installed = fs.existsSync(exe)
    const up = await running()
    let models = []
    if (up) try { models = await loaded() } catch {}
    return {installed, running: up, models: models.map(({name, vramMB}) => ({name, vramMB})),
      memoryMB: models.reduce((n, m) => n + m.sizeMB, 0), startsWithWindows: fs.existsSync(startup)}
  }

  async function on() {
    if (!fs.existsSync(exe)) throw new Notice('Ollama is not installed. Install it from ollama.com first.')
    if (await running()) return status()
    // Only this server process gets these settings; Ollama's global configuration is left alone.
    const childEnv = {...env, OLLAMA_HOST: HOST + ':' + port, OLLAMA_NO_CLOUD: '1'}
    let child
    try { child = spawnImpl(exe, ['serve'], {env: childEnv, detached: true, windowsHide: true, stdio: 'ignore', shell: false}) } catch { throw new Notice('Ollama could not be started.') }
    child.on?.('error', () => {})
    child.unref?.()
    for (let waited = 0; waited < startMs; waited += 500) {
      if (await running()) return status()
      await wait(500)
    }
    throw new Notice('Ollama did not start within ' + Math.round(startMs / 1000) + ' seconds. Try again, or start Ollama from the Start menu.')
  }

  const kill = image => new Promise(resolve => {
    execFileImpl(taskkill, ['/F', '/T', '/IM', image, '/FI', 'USERNAME eq ' + user], {windowsHide: true, shell: false}, () => resolve())
  })

  async function off() {
    if (await running()) {
      let models = []
      try { models = await loaded() } catch {}
      // Unload first so GPU memory is released cleanly even if stopping fails.
      for (const m of models) try { await call('POST', '/api/generate', {model: m.name, keep_alive: 0}, 10000) } catch {}
    }
    await kill('ollama app.exe')
    await kill('ollama.exe')
    for (let waited = 0; waited < 5000; waited += 500) {
      if (!(await running())) return status()
      await wait(500)
    }
    throw new Notice('Ollama is still running. Quit it from its tray icon.')
  }

  async function setStartWithWindows(enabled) {
    if (typeof enabled !== 'boolean') throw new Notice('Choose on or off.')
    if (enabled) {
      if (fs.existsSync(startup)) return status()
      if (!fs.existsSync(parked)) throw new Notice('Ollama\'s startup shortcut was not found. Reinstalling Ollama recreates it.')
      fs.mkdirSync(path.dirname(startup), {recursive: true})
      fs.renameSync(parked, startup)
    } else {
      if (!fs.existsSync(startup)) return status()
      fs.mkdirSync(path.dirname(parked), {recursive: true})
      if (fs.existsSync(parked)) fs.rmSync(parked)
      fs.renameSync(startup, parked)
    }
    return status()
  }

  return {status, on, off, setStartWithWindows, _paths: {exe, startup, parked}}
}

const real = createLocalPower()
export const localPowerStatus = () => real.status()
export const localPowerOn = () => real.on()
export const localPowerOff = () => real.off()
export const setLocalStartWithWindows = enabled => real.setStartWithWindows(enabled)
