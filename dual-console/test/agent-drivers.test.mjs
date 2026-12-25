import {tempDir} from './temp-dir.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {runAgent, finishAgent} from '../agent/engine.mjs'
import {judgeClaudeTool, claudeArgs} from '../agent/claude-driver.mjs'
import {judgeCodexChanges, sandboxPolicy} from '../agent/codex-driver.mjs'

const tmp = p => tempDir(p)
function repo() {
  const r = tmp('dc-agent-repo-')
  const g = (...a) => execFileSync('git', a, {cwd: r, stdio: 'pipe'})
  g('init', '-q'); fs.writeFileSync(path.join(r, 'app.py'), 'print("hi")\n')
  g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base')
  return fs.realpathSync.native(r)
}

// Stand-in Claude Code speaking the stdio control protocol observed live (claude 2.1.351).
const MOCK_CLAUDE = `
const fs=require('fs'),path=require('path');let buf='',step=0,log=[];const out=o=>process.stdout.write(JSON.stringify(o)+'\\n')
const steps=[
 {tool:'Write',input:{file_path:path.join(process.cwd(),'hello.txt'),content:'hi'}},
 {tool:'Bash',input:{command:'git status --short'}},
 {tool:'Write',input:{file_path:path.resolve(process.cwd(),'..','escape.txt'),content:'x'}},
 {tool:'Read',input:{file_path:path.join(process.cwd(),'app.py')}},
]
function next(){ if(step<steps.length){const s=steps[step];out({type:'control_request',request_id:'r'+step,request:{subtype:'can_use_tool',tool_name:s.tool,input:s.input}})}
 else{out({type:'result',subtype:'success',is_error:false,result:'decisions '+JSON.stringify(log),session_id:'sess-xyz'})} }
process.stdin.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\\n'))>=0){const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1)
 if(m.type==='user'){out({type:'system',subtype:'init'});next()}
 else if(m.type==='control_response'){const s=steps[step],r=m.response.response;log.push(s.tool+':'+r.behavior)
   if(r.behavior==='allow'&&s.tool==='Write')fs.writeFileSync(s.input.file_path,s.input.content)
   out({type:'user',message:{content:[{type:'tool_result',content:r.behavior}]}});step++;
   if(process.env.MOCK_HANG&&step===2){return};next()}}})
process.stdin.on('end',()=>process.exit(0))
`
// Stand-in Codex app-server speaking the JSON-RPC protocol observed live (codex-cli 0.179).
const MOCK_CODEX = `
const fs=require('fs'),path=require('path');let buf='',sid=1000,thread='th-1',log=[];const out=o=>process.stdout.write(JSON.stringify(o)+'\\n')
const waits=new Map();const ask=(method,params)=>new Promise(r=>{const id=++sid;waits.set(id,r);out({id,method,params})})
async function turn(cwd){
 out({method:'item/started',params:{item:{type:'fileChange',id:'fc1',changes:[{path:path.join(cwd,'b.txt'),kind:{type:'add'},diff:'+b'}],status:'inProgress'}}})
 const a=await ask('item/fileChange/requestApproval',{threadId:thread,turnId:'t',itemId:'fc1',startedAtMs:0});log.push('edit:'+a.decision)
 if(a.decision==='accept')fs.writeFileSync(path.join(cwd,'b.txt'),'b')
 const c=await ask('item/commandExecution/requestApproval',{kind:'command',threadId:thread,turnId:'t',itemId:'c1',startedAtMs:0,command:'npm install left-pad',cwd});log.push('cmd:'+c.decision)
 out({method:'item/started',params:{item:{type:'fileChange',id:'fc2',changes:[{path:'C:/Windows/evil.txt',kind:{type:'add'},diff:'+x'}]}}})
 const e=await ask('item/fileChange/requestApproval',{threadId:thread,turnId:'t',itemId:'fc2',startedAtMs:0});log.push('outside:'+e.decision)
 out({method:'item/completed',params:{item:{type:'agentMessage',id:'m',text:'decisions '+JSON.stringify(log)}}})
 out({method:'turn/completed',params:{threadId:thread,turn:{id:'t',status:'completed'}}})}
let cwd
process.stdin.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\\n'))>=0){const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1)
 if(m.id!==undefined&&waits.has(m.id)){const r=waits.get(m.id);waits.delete(m.id);r(m.result||{});continue}
 if(m.method==='initialize')out({id:m.id,result:{}})
 else if(m.method==='thread/start'||m.method==='thread/resume'){cwd=m.params.cwd;out({id:m.id,result:{thread:{id:thread}}})}
 else if(m.method==='turn/start'){if(JSON.stringify(m.params.sandboxPolicy.writableRoots)!==JSON.stringify([cwd]))process.exit(9);out({id:m.id,result:{}});turn(cwd)}}})
process.stdin.on('end',()=>process.exit(0))
`
function setup() {
  const dir = tmp('dc-agent-data-'), mocks = tmp('dc-agent-mocks-')
  fs.writeFileSync(path.join(mocks, 'claude.cjs'), MOCK_CLAUDE)
  fs.writeFileSync(path.join(mocks, 'codex.cjs'), MOCK_CODEX)
  const providers = {bins: {claude: process.execPath, codex: process.execPath}, agentPrefix: {claude: [path.join(mocks, 'claude.cjs')], codex: [path.join(mocks, 'codex.cjs')]},
    profile: () => ({dir: tmp('dc-agent-profile-')})}
  return {dir, providers}
}

test('claude argument and judgement rules: shell always asks, outside edits refused, balanced only skips plain edits', () => {
  const args = claudeArgs({model: 'haiku', sessionId: 'abc'})
  assert.ok(args.includes('--permission-prompt-tool') && args.includes('stdio') && args.includes('--safe-mode'))
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.ask, ['Bash', 'PowerShell'])
  const wt = path.resolve('C:/data/wt')
  for (const policy of ['ask', 'balanced']) {
    assert.ok(judgeClaudeTool('Bash', {command: 'git status'}, {worktree: wt, policy}).request, 'shell always reaches the user')
    assert.ok(judgeClaudeTool('PowerShell', {command: 'dir'}, {worktree: wt, policy}).request)
    assert.equal(judgeClaudeTool('Write', {file_path: 'C:/elsewhere/x'}, {worktree: wt, policy}).allow, false)
    assert.ok(judgeClaudeTool('Edit', {file_path: path.join(wt, 'package.json')}, {worktree: wt, policy}).request, 'protected files always ask')
    assert.equal(judgeClaudeTool('Read', {file_path: path.join(wt, 'a.py')}, {worktree: wt, policy}).allow, true)
    assert.ok(judgeClaudeTool('Read', {file_path: 'C:/Users/me/.ssh/id_rsa'}, {worktree: wt, policy}).request)
    assert.equal(judgeClaudeTool('WebFetch', {url: 'https://x'}, {worktree: wt, policy}).request.kind, 'network')
  }
  assert.ok(judgeClaudeTool('Write', {file_path: path.join(wt, 'a.py')}, {worktree: wt, policy: 'ask'}).request)
  assert.equal(judgeClaudeTool('Write', {file_path: path.join(wt, 'a.py')}, {worktree: wt, policy: 'balanced'}).allow, true)
})

test('codex judgement: sandbox limited to the copy, outside changes refused without asking', () => {
  const wt = path.resolve('C:/data/wt')
  assert.deepEqual(sandboxPolicy(wt).writableRoots, [wt])
  assert.equal(sandboxPolicy(wt).networkAccess, false)
  assert.equal(judgeCodexChanges([{path: 'C:/x/y', kind: {type: 'add'}}], {worktree: wt, policy: 'balanced'}).accept, false)
  assert.ok(judgeCodexChanges([{path: path.join(wt, 'a'), kind: {type: 'update'}, diff: '-a\n+b'}], {worktree: wt, policy: 'ask'}).request)
  assert.equal(judgeCodexChanges([{path: path.join(wt, 'a'), kind: {type: 'update'}}], {worktree: wt, policy: 'balanced'}).accept, true)
  assert.ok(judgeCodexChanges([{path: path.join(wt, 'a'), kind: {type: 'delete'}}], {worktree: wt, policy: 'ask'}).request.risk.includes('deletes files'))
  assert.ok(judgeCodexChanges([], {worktree: wt, policy: 'balanced'}).request, 'unknown changes always ask')
})

test('runAgent with Claude: approvals routed, outside write refused, work committed and finishable', async () => {
  const r = repo(), {dir, providers} = setup(), asked = [], events = []
  const res = await runAgent({id: 'sess-c001', folder: r, provider: 'claude', model: 'haiku', task: 'Make hello.txt', dir, providers,
    emit: e => events.push(e), approve: async req => { asked.push(req); return true }})
  assert.match(res.answer, /Write:allow/)
  assert.match(res.answer, /Bash:allow/)
  assert.match(res.answer, /Write:deny/, 'outside write refused')
  assert.deepEqual(asked.map(a => a.kind), ['edit', 'command'], 'outside write never reached the user; in-copy read needed no approval')
  assert.ok(asked[1].risk.length && asked[1].detail === 'git status --short')
  assert.ok(!fs.existsSync(path.join(path.dirname(res.resume.worktree), '..', 'escape.txt')))
  assert.match(res.patch, /hello\.txt/)
  assert.deepEqual(res.files, ['A\thello.txt'])
  assert.equal(res.resume.sessionId, 'sess-xyz')
  assert.ok(events.some(e => e.type === 'status' && /isolated copy/.test(e.text)))
  assert.ok(!fs.existsSync(path.join(r, 'hello.txt')), 'user folder untouched')
  const kept = await finishAgent({id: 'sess-c001', folder: r, provider: 'claude', dir, revision: res.revision, action: 'branch'})
  assert.equal(kept.branch, 'dual/sess-c001/claude')
})

test('runAgent with Codex: denial respected, sandbox root checked, outside change refused', async () => {
  const r = repo(), {dir, providers} = setup(), asked = []
  const res = await runAgent({id: 'sess-x001', folder: r, provider: 'codex', model: 'gpt-6-luna', effort: 'low', task: 'Add b.txt', dir, providers,
    emit: () => {}, approve: async req => { asked.push(req); return req.kind === 'edit' }})
  assert.match(res.answer, /edit:accept/)
  assert.match(res.answer, /cmd:decline/, 'network command denied by the user')
  assert.match(res.answer, /outside:decline/, 'outside change refused without asking')
  assert.deepEqual(asked.map(a => a.kind), ['edit', 'network'])
  assert.ok(asked[1].risk.includes('installs software (network access)'))
  assert.deepEqual(res.files, ['A\tb.txt'])
  assert.equal(res.resume.threadId, 'th-1')
  assert.deepEqual(await finishAgent({id: 'sess-x001', folder: r, provider: 'codex', dir, revision: res.revision, action: 'discard'}), {discarded: true})
})

test('Stop while an approval is pending: approval becomes a denial, process ends, work kept', async () => {
  const r = repo(), {dir, providers} = setup(), ctrl = new AbortController()
  process.env.MOCK_HANG = '1'
  try {
    let resolveApprove
    const run = runAgent({id: 'sess-s001', folder: r, provider: 'claude', model: 'haiku', task: 'x', dir, providers, signal: ctrl.signal, emit: () => {},
      approve: req => req.kind === 'edit' ? Promise.resolve(true) : new Promise(res => { resolveApprove = res })})
    const deadline=Date.now()+30000
    while(!resolveApprove&&Date.now()<deadline)await new Promise(res=>setTimeout(res,30))
    assert.ok(resolveApprove,'reached pending command approval')
    ctrl.abort()
    const err = await run.catch(e => e)
    assert.match(err.message, /Stopped\. Changes so far are kept on dual\/sess-s001\/claude/)
    assert.ok(err.revision && err.files.includes('A\thello.txt'), 'partial work committed for review')
    resolveApprove?.(true)
  } finally { delete process.env.MOCK_HANG }
})

test('input validation and policy limits', async () => {
  const {dir, providers} = setup(), r = repo(), base = {id: 'sess-v001', folder: r, provider: 'claude', model: 'haiku', task: 't', dir, providers, emit() {}, approve: async () => true}
  await assert.rejects(runAgent({...base, policy: 'full'}), /ask or balanced/)
  await assert.rejects(runAgent({...base, provider: 'gpt'}), /Unknown provider/)
  await assert.rejects(runAgent({...base, task: ' '}), /Describe the task/)
  await assert.rejects(runAgent({...base, minutes: 0}), /time limit/)
  await assert.rejects(runAgent({...base, approve: undefined}), /emit and approve/)
})

test('recoverAgent: an interrupted copy becomes a reviewable revision', async () => {
  const {recoverAgent} = await import('../agent/engine.mjs')
  const {prepareWorktree} = await import('../agent/worktree.mjs')
  const r = repo(), dir = tmp('dc-agent-data-')
  const wt = await prepareWorktree({id: 'sess-v001', folder: r, provider: 'codex', dir})
  fs.writeFileSync(path.join(wt.path, 'half.txt'), 'left by an interrupted run')
  const res = await recoverAgent({id: 'sess-v001', folder: r, provider: 'codex', dir})
  assert.equal(res.resume.base, wt.base)
  assert.deepEqual(res.files, ['A\thalf.txt'])
  assert.match(res.patch, /\+left by an interrupted run/)
  assert.ok(!res.resume.sessionId && !res.resume.threadId, 'conversation is not claimed resumable')
  const kept = await finishAgent({id: 'sess-v001', folder: r, provider: 'codex', dir, revision: res.revision, action: 'branch'})
  assert.equal(kept.revision, res.revision)
  await assert.rejects(recoverAgent({id: 'sess-v002', folder: r, provider: 'codex', dir}), /no longer exists/)
})
test('direct agent edits current plain and Git folders without commits or staging',async()=>{
  for(const folder of [tmp('dc-plain-'),repo()]){
    const {dir,providers}=setup()
    const git=(...a)=>execFileSync('git',a,{cwd:folder,encoding:'utf8'})
    const base=fs.existsSync(path.join(folder,'.git'))?git('rev-parse','HEAD'):null
    fs.writeFileSync(path.join(folder,'app.py'),'user edit')
    const result=await runAgent({id:'direct-one',folder,provider:'claude',model:'haiku',task:'Create hello',dir,providers,
      direct:true,policy:'ask',emit:()=>{},approve:async r=>r.kind==='edit'})
    assert.equal(fs.readFileSync(path.join(folder,'hello.txt'),'utf8'),'hi')
    assert.equal(fs.readFileSync(path.join(folder,'app.py'),'utf8'),'user edit')
    assert.equal(result.revision,undefined)
    if(base){
      assert.equal(git('rev-parse','HEAD'),base)
      assert.equal(git('diff','--cached','--name-only'),'')
    }else assert.ok(!fs.existsSync(path.join(folder,'.git')))
  }
})
