import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import {EventEmitter} from 'node:events'
import {runCodex} from '../agent/codex-driver.mjs'

const mock = `
const fs=require('node:fs'),path=require('node:path');
const out=o=>process.stdout.write(JSON.stringify(o)+'\\n');
const keep=setInterval(()=>{},1000);
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);
  if(m.method==='initialize')out({id:m.id,result:{}});
  if(m.method==='thread/start')out({id:m.id,result:{thread:{id:'thread'}}});
  if(m.method==='turn/start'){
    out({id:m.id,result:{}});
    out({method:'item/completed',params:{item:{type:'agentMessage',text:'ready:'+process.pid}}});
    if(process.env.MOCK_COMPLETE==='yes'){
      out({method:'turn/completed',params:{turn:{status:'completed'}}});
      setTimeout(()=>{fs.writeFileSync(path.join(process.cwd(),'closed.txt'),'final cleanup');clearInterval(keep);process.exit(0)},250);
    }
  }
});
`

function fixture(t) {
  const root = fs.realpathSync.native(os.tmpdir())
  const folder = fs.mkdtempSync(path.join(root, 'dc-agent-stop-'))
  const script = path.join(folder, 'mock.cjs')
  fs.writeFileSync(script, mock)
  t.after(() => {
    assert.equal(path.dirname(folder), root)
    assert.match(path.basename(folder), /^dc-agent-stop-/)
    fs.rmSync(folder, {recursive: true, force: true})
  })
  return {folder, spec: {exe: process.execPath, prefixArgs: [script], worktree: folder, model: 'fixture', effort: 'low', task: 'fixture', approve: async () => false}}
}

test('Codex completion waits for CLI closure before releasing its result', {timeout: 10000}, async t => {
  const {folder, spec} = fixture(t)
  let pid
  const answer = await runCodex({...spec, env: {...process.env, MOCK_COMPLETE: 'yes'}, emit: e => { if(e.text.startsWith('ready:'))pid=Number(e.text.slice(6)) }})
  assert.equal(answer.threadId, 'thread')
  assert.equal(fs.readFileSync(path.join(folder, 'closed.txt'), 'utf8'), 'final cleanup')
  assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'})
})

test('Codex Stop rejects only after its process closes', {timeout: 10000}, async t => {
  const {spec} = fixture(t), controller = new AbortController()
  let ready
  const running = new Promise(resolve => { ready = resolve })
  const run = runCodex({...spec, env: {...process.env, MOCK_COMPLETE: 'no'}, signal: controller.signal, emit: e => { if(e.text.startsWith('ready:'))ready(Number(e.text.slice(6))) }})
  const result = run.catch(e => e)
  t.after(() => { controller.abort() })
  const pid = await running
  controller.abort()
  assert.match((await result).message, /^Stopped\./)
  assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'})
})

test('an already cancelled Codex run does not launch a process', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(runCodex({exe: 'missing-cli', signal: controller.signal}), /^Error: Stopped\./)
})

test('a failed CLI launch closes and reports failure without hanging', {timeout: 10000}, async t => {
  const {folder, spec} = fixture(t)
  await assert.rejects(runCodex({...spec, exe: path.join(folder, 'missing-cli.exe'), emit() {}}), /Codex stopped unexpectedly.*ENOENT/)
})

test('Stop waits for close and ignores an approval that resolves after cancellation', async () => {
  const source = fs.readFileSync(new URL('../agent/codex-driver.mjs', import.meta.url), 'utf8')
    .replace(/^import .+\n/gm, '').replace(/^export /gm, '')
  let callbacks, allow, settled = false, kills = 0
  const sent = [], controller = new AbortController()
  const approval = new Promise(resolve => { allow = resolve })
  const context = {setTimeout, clearTimeout, classifyCommand: () => ({kind: 'command', risk: []}), unwrapShell: s => s,
    killTree: () => { kills++ }, jsonProcess: (exe, args, hooks) => { callbacks = hooks; return {child: {}, send: m => sent.push(m), end() {}} }}
  vm.createContext(context)
  vm.runInContext(source, context)
  const run = context.runCodex({resume: 'thread', signal: controller.signal, emit() {}, approve: () => approval})
  const result = run.catch(e => e).finally(() => { settled = true })
  callbacks.onMessage({id: 99, method: 'item/commandExecution/requestApproval', params: {command: 'fixture'}})
  controller.abort()
  allow(true)
  await new Promise(setImmediate)
  assert.equal(kills, 1)
  assert.equal(settled, false, 'requesting termination must not settle the driver')
  assert.equal(sent.some(m => m.id === 99 && m.result?.decision === 'accept'), false)
  callbacks.onExit(0, '')
  assert.match((await result).message, /^Stopped\./)
})

function killFixture() {
  const source = fs.readFileSync(new URL('../agent/proc.mjs', import.meta.url), 'utf8')
    .replace(/^import .+\n/gm, '').replace(/^export /gm, '')
  const child = Object.assign(new EventEmitter(), {pid: 123, exitCode: null, signalCode: null})
  const helper = Object.assign(new EventEmitter(), {pid: 456, exitCode: null, signalCode: null})
  const calls = [], timers = []
  child.kill = signal => { calls.push(['child', signal]); return true }
  helper.kill = signal => { calls.push(['helper', signal]); return true }
  const context = {path, process: {platform: 'win32', env: {}}, spawn: () => helper,
    setTimeout: fn => { const timer = {fn, unref() {}}; timers.push(timer); return timer }, clearTimeout: timer => { if(timer)timer.cleared = true }}
  vm.createContext(context)
  vm.runInContext(source, context)
  context.killTree(child)
  return {child, helper, calls, timers}
}

test('Windows tree kill falls back when taskkill exits unsuccessfully or cannot start', () => {
  for (const failure of ['exit', 'error']) {
    const {helper, calls} = killFixture()
    helper.emit(failure, failure === 'exit' ? 1 : new Error('unavailable'))
    assert.deepEqual(calls, [['child', 'SIGKILL']])
  }
})

test('a stalled taskkill gets a bounded fallback without claiming the child closed', () => {
  const {child, calls, timers} = killFixture()
  timers[0].fn()
  assert.deepEqual(calls, [['child', 'SIGKILL'], ['helper', 'SIGKILL']])
  assert.equal(child.exitCode, null)
})
