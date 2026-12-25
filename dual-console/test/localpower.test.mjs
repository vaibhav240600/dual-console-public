import {tempDir} from './temp-dir.mjs'
// C16 local power control: a stand-in Ollama server and fake process tools. Nothing real is started or stopped.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {EventEmitter} from 'node:events'
import {createLocalPower} from '../localpower.mjs'

async function fakeOllama({models = []} = {}) {
  const seen = []
  let up = true
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', t => { body += t })
    req.on('end', () => {
      seen.push({method: req.method, url: req.url, body: body ? JSON.parse(body) : undefined})
      if (!up) { req.socket.destroy(); return }
      res.writeHead(200, {'content-type': 'application/json'})
      if (req.url === '/api/version') return res.end('{"version":"0.40.23"}')
      if (req.url === '/api/ps') return res.end(JSON.stringify({models}))
      res.end('{}')
    })
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  return {port: server.address().port, seen, setUp: v => { up = v }, close: () => new Promise(ok => { server.closeAllConnections(); server.close(ok) })}
}
function dirs() {
  const root = tempDir('dc-power-')
  const localAppData = path.join(root, 'local'), appData = path.join(root, 'roaming')
  fs.mkdirSync(path.join(localAppData, 'Programs', 'Ollama'), {recursive: true})
  fs.writeFileSync(path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'), '')
  const startupDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  fs.mkdirSync(startupDir, {recursive: true})
  return {root, localAppData, appData, startupDir}
}
const fastWait = () => new Promise(r => setTimeout(r, 5))

test('status reports running state, loaded models and memory, and start-with-Windows', async () => {
  const f = await fakeOllama({models: [{name: 'qwen3.5:4b', size: 4089446400, size_vram: 2097152000}, {name: '--evil', size: 1}]})
  const d = dirs()
  fs.writeFileSync(path.join(d.startupDir, 'Ollama.lnk'), 'lnk')
  try {
    const s = await createLocalPower({port: f.port, localAppData: d.localAppData, appData: d.appData}).status()
    assert.deepEqual(s, {installed: true, running: true, models: [{name: 'qwen3.5:4b', vramMB: 2000}], memoryMB: 3900, startsWithWindows: true})
  } finally { await f.close() }
})

test('on() starts a hidden loopback-only server with cloud off, and waits until it answers', async () => {
  const f = await fakeOllama(); f.setUp(false)
  const d = dirs(), spawned = []
  const spawnImpl = (exe, args, opts) => { spawned.push({exe, args, opts}); setTimeout(() => f.setUp(true), 20); return Object.assign(new EventEmitter(), {unref() {}}) }
  try {
    const s = await createLocalPower({port: f.port, localAppData: d.localAppData, appData: d.appData, spawnImpl, wait: fastWait, env: {PATH: 'x'}}).on()
    assert.equal(s.running, true)
    assert.equal(spawned.length, 1)
    assert.deepEqual(spawned[0].args, ['serve'])
    assert.match(spawned[0].exe, /Programs[\\/]Ollama[\\/]ollama\.exe$/)
    assert.equal(spawned[0].opts.env.OLLAMA_HOST, '127.0.0.1:' + f.port)
    assert.equal(spawned[0].opts.env.OLLAMA_NO_CLOUD, '1')
    assert.equal(spawned[0].opts.shell, false)
    assert.equal(spawned[0].opts.windowsHide, true)
    const again = await createLocalPower({port: f.port, localAppData: d.localAppData, appData: d.appData, spawnImpl, wait: fastWait}).on()
    assert.equal(again.running, true)
    assert.equal(spawned.length, 1, 'already running: nothing new is started')
  } finally { await f.close() }
})

test('on() fails clearly when Ollama is missing or never comes up', async () => {
  const f = await fakeOllama(); f.setUp(false)
  const d = dirs()
  try {
    fs.rmSync(path.join(d.localAppData, 'Programs', 'Ollama', 'ollama.exe'))
    await assert.rejects(createLocalPower({port: f.port, localAppData: d.localAppData, appData: d.appData}).on(), /not installed/)
    fs.writeFileSync(path.join(d.localAppData, 'Programs', 'Ollama', 'ollama.exe'), '')
    const spawnImpl = () => Object.assign(new EventEmitter(), {unref() {}})
    await assert.rejects(createLocalPower({port: f.port, localAppData: d.localAppData, appData: d.appData, spawnImpl, wait: fastWait, startMs: 50}).on(), /did not start/)
  } finally { await f.close() }
})

test('off() unloads loaded models first, then stops only this user\'s Ollama processes', async () => {
  const f = await fakeOllama({models: [{name: 'deepseek-r1:1.5b', size: 1, size_vram: 1}]})
  const d = dirs(), killed = []
  const execFileImpl = (file, args, opts, cb) => { killed.push({file, args, opts}); if (killed.length === 2) f.setUp(false); cb(null) }
  try {
    const s = await createLocalPower({port: f.port, localAppData: d.localAppData, appData: d.appData, execFileImpl, wait: fastWait, user: 'someone', systemRoot: 'C:\\Windows'}).off()
    assert.equal(s.running, false)
    const unload = f.seen.find(x => x.url === '/api/generate')
    assert.deepEqual(unload.body, {model: 'deepseek-r1:1.5b', keep_alive: 0})
    assert.equal(killed.length, 2)
    assert.equal(killed[0].file, path.join('C:\\Windows', 'System32', 'taskkill.exe'))
    assert.deepEqual(killed.map(k => k.args), [['/F', '/T', '/IM', 'ollama app.exe', '/FI', 'USERNAME eq someone'], ['/F', '/T', '/IM', 'ollama.exe', '/FI', 'USERNAME eq someone']])
    assert(killed.every(k => k.opts.shell === false))
  } finally { await f.close() }
})

test('start with Windows moves only Ollama\'s own shortcut, reversibly', async () => {
  const f = await fakeOllama(); f.setUp(false)
  const d = dirs()
  const link = path.join(d.startupDir, 'Ollama.lnk')
  fs.writeFileSync(link, 'shortcut-bytes')
  fs.writeFileSync(path.join(d.startupDir, 'Other.lnk'), 'other')
  try {
    const p = createLocalPower({port: f.port, localAppData: d.localAppData, appData: d.appData})
    assert.equal((await p.setStartWithWindows(false)).startsWithWindows, false)
    assert(!fs.existsSync(link))
    assert.equal(fs.readFileSync(p._paths.parked, 'utf8'), 'shortcut-bytes')
    assert(fs.existsSync(path.join(d.startupDir, 'Other.lnk')), 'other startup items untouched')
    assert.equal((await p.setStartWithWindows(false)).startsWithWindows, false, 'idempotent')
    assert.equal((await p.setStartWithWindows(true)).startsWithWindows, true)
    assert.equal(fs.readFileSync(link, 'utf8'), 'shortcut-bytes')
    await assert.rejects(p.setStartWithWindows('yes'), /on or off/)
    fs.rmSync(link)
    await assert.rejects(p.setStartWithWindows(true), /not found/)
  } finally { await f.close() }
})
