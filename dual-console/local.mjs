// Local model helper (owned by Claude): models running on this PC through Ollama. Nothing leaves the machine.
// localStatus()                     -> {installed, ready, detail, models}
// askLocal(model, prompt, signal)   -> {answer, actual, stats?}   or throws Notice
// setLocalThink(boolean): hidden reasoning is OFF by default (a one-line answer drops from ~80 s to ~2 s on a 4 GB GPU).
// Rules: loopback 127.0.0.1 only (OLLAMA_HOST is ignored, so nothing can be forwarded to another machine),
// models already installed only (never pulls), fixed error text without raw server output.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {Notice} from './providers.mjs'

export const LOCAL_AUTO = 'default'
export const LOCAL_MAX_PROMPT = 24000
const HOST = '127.0.0.1'
const DEFAULT_PORT = 11434
const STATUS_MS = 4000
const ASK_MS = 300000                    // small models on a laptop GPU can be slow
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}(:[a-z0-9][a-z0-9._-]{0,63})?$/i
const NAME = 'Local model'

const SETUP = {
  missing: 'Ollama is not installed. Install it from ollama.com, then add a model, for example "ollama pull deepseek-r1:1.5b".',
  stopped: 'Ollama is installed but not running. Start Ollama from the Start menu, then refresh.',
  noModels: 'Ollama is running but has no models yet. In a terminal, run "ollama pull deepseek-r1:1.5b", then refresh.',
}

export function createLocal({
  port = DEFAULT_PORT,
  exists = p => fs.existsSync(p),
  localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  request = http.request,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port.')
  const exe = path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe')

  // One JSON call to the local Ollama server. The host is fixed to loopback.
  function call(method, route, body, {signal, ms}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Notice('Stopped.'))
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
      let done = false
      const finish = (err, value) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); err ? reject(err) : resolve(value) }
      const req = request({host: HOST, port, method, path: route, headers: {'content-type': 'application/json', ...(data ? {'content-length': data.length} : {})}}, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', t => { text += t; if (text.length > 8_000_000) { req.destroy(); finish(new Notice(NAME + ' output exceeded the limit.')) } })
        res.on('end', () => {
          if (res.statusCode !== 200) return finish(Object.assign(new Notice(NAME + ' could not answer (HTTP ' + res.statusCode + ').'), {status: res.statusCode}))
          try { finish(null, JSON.parse(text)) } catch { finish(new Notice(NAME + ' replied in an unexpected format.')) }
        })
      })
      const abort = () => { req.destroy(); finish(new Notice('Stopped.')) }
      const timer = setTimeout(() => { req.destroy(); finish(new Notice(NAME + ' timed out. Try a smaller model or a shorter question.')) }, ms)
      signal?.addEventListener('abort', abort, {once: true})
      req.on('error', e => finish(Object.assign(new Notice(SETUP.stopped), {offline: e?.code === 'ECONNREFUSED' || e?.code === 'ECONNRESET'})))
      if (data) req.write(data)
      req.end()
    })
  }

  const localEntry=m=>m&&typeof m==='object'&&!m.remote_model&&!m.remote_host&&!m.details?.remote_model&&!m.details?.remote_host&&
    ![m.name,m.model,m.details?.parent_model].some(v=>typeof v==='string'&&/(?:^|[:._-])cloud(?:$|[:._-])/i.test(v))
  async function installedModels(signal) {
    const tags = await call('GET', '/api/tags', undefined, {signal, ms: STATUS_MS})
    return (Array.isArray(tags?.models) ? tags.models : []).filter(localEntry).map(m => String(m?.name || m?.model || '')).filter(m => MODEL_ID.test(m))
  }

  async function localStatus() {
    const installed = exists(exe)
    let models
    try { models = await installedModels() } catch {
      return {installed, ready: false, detail: installed ? SETUP.stopped : SETUP.missing, models: []}
    }
    if (!models.length) return {installed: true, ready: false, detail: SETUP.noModels, models: []}
    return {installed: true, ready: true, detail: 'Running on this PC. ' + models.length + (models.length === 1 ? ' model' : ' models') + ' installed.', models}
  }

  // DeepSeek-R1 style models think aloud between <think> tags; only the answer is returned.
  const stripThinking = text => text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim()

  let think = false
  const setThink = on => { think = on === true }

  async function askLocal(model, prompt, signal) {
    if (typeof model !== 'string' || !(model === LOCAL_AUTO || MODEL_ID.test(model))) throw new Notice('Choose a valid model.')
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Notice('Type a question first.')
    if (prompt.length > LOCAL_MAX_PROMPT) throw new Notice(NAME + ' accepts up to ' + LOCAL_MAX_PROMPT.toLocaleString('en-US') + ' characters including context.')
    let models
    try { models = await installedModels(signal) } catch (e) { throw e.message === 'Stopped.' ? e : new Notice(exists(exe) ? SETUP.stopped : SETUP.missing) }
    if (!models.length) throw new Notice(SETUP.noModels)
    const pick = model === LOCAL_AUTO ? (models.find(m => /deepseek/i.test(m)) || models[0]) : model
    if (!models.includes(pick)) throw new Notice('That model is not installed on this PC. Choose one of the installed models.')
    // An alias can look local in /api/tags. Inspect the model without sending the prompt.
    const info=await call('POST','/api/show',{model:pick},{signal,ms:STATUS_MS})
    if(!localEntry(info)||!info.model_info||!Object.keys(info.model_info).length)
      throw new Notice('Could not verify a local model. Choose an installed model on this PC.')
    const r = await call('POST', '/api/chat', {model: pick, stream: false, think, messages: [{role: 'user', content: prompt}], options: {num_ctx: 8192}}, {signal, ms: ASK_MS})
    const raw = typeof r?.message?.content === 'string' ? r.message.content : ''
    const answer = stripThinking(raw).split(/<think>/i)[0].trim()
    if (!answer) throw new Notice(NAME + ' returned an empty reply.')
    const input = Number(r.prompt_eval_count), output = Number(r.eval_count)
    return {answer, actual: typeof r.model === 'string' && MODEL_ID.test(r.model) ? r.model : pick,
      ...(Number.isFinite(input) && Number.isFinite(output) ? {stats: {input, output}} : {})}
  }

  return {localStatus, askLocal, _exe: exe, setThink}
}

const real = createLocal()
export const localStatus = () => real.localStatus()
export const askLocal = (model, prompt, signal) => real.askLocal(model, prompt, signal)
export const setLocalThink = on => real.setThink(on)
