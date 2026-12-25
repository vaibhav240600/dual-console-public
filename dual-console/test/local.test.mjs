// Local Ollama helper: a stand-in Ollama server on a random loopback port. No real model is called.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {createLocal, LOCAL_AUTO, LOCAL_MAX_PROMPT} from '../local.mjs'
import {Notice} from '../providers.mjs'

// handler(req, body) -> {status, json} | {hang: true}
async function fakeOllama(handler) {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', t => { body += t })
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : undefined
      seen.push({method: req.method, url: req.url, host: req.headers.host, body: parsed})
      const r = req.url==='/api/show'&&parsed.model!=='alias:latest'?{json:{model_info:{'general.architecture':'llama'}}}:handler(req, parsed) || {}
      if (r.hang) return
      res.writeHead(r.status ?? 200, {'content-type': 'application/json'})
      res.end(typeof r.json === 'string' ? r.json : JSON.stringify(r.json ?? {}))
    })
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  return {port: server.address().port, seen, close: () => new Promise(ok => { server.closeAllConnections(); server.close(ok) })}
}
test('cloud tags, remote metadata and aliased cloud models cannot receive private prompts',async()=>{
  const f=await fakeOllama(req=>req.url==='/api/tags'?{json:{models:[
    {name:'other:cloud'},{name:'large:24b-cloud'},{name:'hidden',remote_model:'remote'},
    {name:'alias:latest'}]}}:{json:{remote_host:'https://example.org',model_info:{type:'remote'}}})
  try{
    const local=createLocal(opts(f.port))
    assert.deepEqual((await local.localStatus()).models,['alias:latest'])
    await assert.rejects(local.askLocal('alias:latest','private question'),/verify a local model/)
    assert(!JSON.stringify(f.seen).includes('private question'))
    assert(!f.seen.some(s=>s.url==='/api/chat'))
  }finally{await f.close()}
})

const TAGS = {models: [{name: 'llama3.2:1b'}, {name: 'deepseek-r1:1.5b'}, {name: '--evil'}]}
const opts = (port, installed = true) => ({port, exists: () => installed, localAppData: 'X:\\nowhere'})

test('status: models listed from the local server, flag-like names dropped', async () => {
  const f = await fakeOllama(() => ({json: TAGS}))
  try {
    const s = await createLocal(opts(f.port)).localStatus()
    assert.deepEqual(s, {installed: true, ready: true, detail: 'Running on this PC. 2 models installed.', models: ['llama3.2:1b', 'deepseek-r1:1.5b']})
    assert.equal(f.seen[0].url, '/api/tags')
    assert.match(f.seen[0].host, /^127\.0\.0\.1:/)
  } finally { await f.close() }
})

test('status: not installed, installed but stopped, and no models', async () => {
  const dead = await fakeOllama(() => ({json: TAGS})); const port = dead.port; await dead.close()
  assert.deepEqual(await createLocal(opts(port, false)).localStatus(), {installed: false, ready: false,
    detail: 'Ollama is not installed. Install it from ollama.com, then add a model, for example "ollama pull deepseek-r1:1.5b".', models: []})
  assert.equal((await createLocal(opts(port, true)).localStatus()).detail, 'Ollama is installed but not running. Start Ollama from the Start menu, then refresh.')
  const empty = await fakeOllama(() => ({json: {models: []}}))
  try { assert.match((await createLocal(opts(empty.port)).localStatus()).detail, /no models yet/) } finally { await empty.close() }
})

test('ask: auto picks an installed DeepSeek model, strips thinking, returns stats', async () => {
  const f = await fakeOllama((req, body) => req.url === '/api/tags' ? {json: TAGS}
    : {json: {model: body.model, message: {role: 'assistant', content: '<think>secret reasoning</think>\n\nFour.'}, prompt_eval_count: 9, eval_count: 2, done: true}})
  try {
    const r = await createLocal(opts(f.port)).askLocal(LOCAL_AUTO, 'What is 2+2?')
    assert.deepEqual(r, {answer: 'Four.', actual: 'deepseek-r1:1.5b', stats: {input: 9, output: 2}})
    const chat = f.seen.find(s => s.url === '/api/chat')
    assert.equal(chat.method, 'POST')
    assert.deepEqual(chat.body, {model: 'deepseek-r1:1.5b', stream: false, think: false, messages: [{role: 'user', content: 'What is 2+2?'}], options: {num_ctx: 8192}})
  } finally { await f.close() }
})

test('ask: only installed models, never pulls; validation happens before any request', async () => {
  const f = await fakeOllama(() => ({json: TAGS}))
  try {
    const local = createLocal(opts(f.port))
    await assert.rejects(local.askLocal('qwen3:70b', 'x'), /not installed on this PC/)
    assert(!f.seen.some(s => /pull|create|delete|copy|push/.test(s.url)), 'no model-management calls')
    const before = f.seen.length
    await assert.rejects(local.askLocal('--evil', 'x'), /valid model/)
    await assert.rejects(local.askLocal('a b', 'x'), /valid model/)
    await assert.rejects(local.askLocal(LOCAL_AUTO, '  '), /question/)
    await assert.rejects(local.askLocal(LOCAL_AUTO, 'x'.repeat(LOCAL_MAX_PROMPT + 1)), /24,000/)
    assert.equal(f.seen.length, before, 'invalid input sends nothing')
  } finally { await f.close() }
})

test('ask: server errors and odd replies give fixed messages without raw output', async () => {
  let mode = 'error'
  const f = await fakeOllama(req => req.url === '/api/tags' ? {json: TAGS}
    : mode === 'error' ? {status: 500, json: {error: 'C:\\Users\\someone\\model failed for someone@example.com'}}
    : mode === 'garbage' ? {json: 'not json {'} : {json: {message: {content: '<think>only thinking</think>'}}})
  try {
    const local = createLocal(opts(f.port))
    await assert.rejects(local.askLocal('llama3.2:1b', 'x'), e => e instanceof Notice && e.message === 'Local model could not answer (HTTP 500).')
    mode = 'garbage'
    await assert.rejects(local.askLocal('llama3.2:1b', 'x'), /unexpected format/)
    mode = 'empty'
    await assert.rejects(local.askLocal('llama3.2:1b', 'x'), /empty reply/)
  } finally { await f.close() }
})

test('Stop aborts a running answer', async () => {
  const f = await fakeOllama(req => req.url === '/api/tags' ? {json: TAGS} : {hang: true})
  try {
    const ctl = new AbortController()
    const p = createLocal(opts(f.port)).askLocal('llama3.2:1b', 'long question', ctl.signal)
    setTimeout(() => ctl.abort(), 50)
    await assert.rejects(p, /Stopped/)
    await assert.rejects(createLocal(opts(f.port)).askLocal('llama3.2:1b', 'x', AbortSignal.abort()), /Stopped/)
  } finally { await f.close() }
})

test('loopback only: OLLAMA_HOST is ignored and the port must be valid', async () => {
  process.env.OLLAMA_HOST = 'http://203.0.113.9:11434'
  const f = await fakeOllama(() => ({json: TAGS}))
  try {
    await createLocal(opts(f.port)).localStatus()
    assert.match(f.seen.at(-1).host, /^127\.0\.0\.1:/)
  } finally { delete process.env.OLLAMA_HOST; await f.close() }
  assert.throws(() => createLocal({port: 0}), /Invalid port/)
  assert.throws(() => createLocal({port: '11434'}), /Invalid port/)
})
