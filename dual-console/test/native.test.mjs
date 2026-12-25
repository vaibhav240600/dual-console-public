import {tempDir} from './temp-dir.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {argumentsFor, parseReply, Providers} from '../providers.mjs'

const uuid='01948c55-76fd-76b9-b807-bc84256e0265'
const value=(args,key)=>args[args.indexOf(key)+1]
function response(provider,id){
  const lines=provider==='codex'
    ?[{type:'thread.started',thread_id:id},{type:'item.completed',item:{type:'agent_message',text:'Hello'}}]
    :[{type:'result',subtype:'success',session_id:id,result:'Hello'}]
  return {code:0,err:'',out:lines.map(event=>JSON.stringify(event)).join('\n')}
}

test('Codex sets sandbox and policy before exec resume and never selects --last',()=>{
  const args=argumentsFor('codex','gpt-6.3-astra','medium',{persist:true,resume:uuid})
  assert.equal(args[0],'exec')
  assert.deepEqual(args.slice(-3),['resume',uuid,'-'])
  assert.equal(value(args,'--sandbox'),'read-only')
  assert.ok(args.indexOf('--sandbox')<args.indexOf('resume'))
  assert.ok(args.some(s=>s.startsWith('developer_instructions=')))
  assert.ok(!args.includes('--no-subagents'))
  assert.ok(argumentsFor('codex','gpt-6-luna','low',{persist:true}).includes('--no-subagents'))
  for(const option of ['--ignore-user-config','--json','approval_policy="never"','features.multi_agent=false','features.shell_tool=false','features.view_image=false','features.hooks=false','mcp_servers={}','web_search="disabled"','memories.generate_memories=false','memories.use_memories=false']){
    assert.ok(args.includes(option),option)
  }
  for(const option of ['--last','--ephemeral','--trust'])assert.ok(!args.includes(option))
  const on=argumentsFor('codex','gpt-6-luna','high',{persist:true,memory:true})
  assert.ok(on.includes('features.memories=true')&&on.includes('memories.use_memories=true')&&on.includes('memories.generate_memories=true'))
  assert.ok(!on.includes('features.memories=false'))
  assert.ok(on.includes('features.external_agent_memory_import=false'))
  assert.ok(!on.includes('resume'))
})

test('Claude uses new IDs or resumes the exact ID, without granting tools for memory',()=>{
  const first=argumentsFor('claude','sonnet','medium',{persist:true})
  const next=argumentsFor('claude','sonnet','medium',{persist:true})
  assert.match(value(first,'--session-id'),/^[\da-f-]{36}$/)
  assert.notEqual(value(first,'--session-id'),value(next,'--session-id'))
  assert.ok(!first.includes('--resume'))
  const resume=argumentsFor('claude','haiku','default',{persist:true,resume:uuid,memory:true})
  assert.equal(value(resume,'--resume'),uuid)
  assert.ok(!resume.includes('--session-id'))
  for(const args of [first,resume]){
    assert.ok(args.includes('--append-system-prompt'))
    assert.ok(args.includes('--safe-mode')&&args.includes('--strict-mcp-config')&&args.includes('--disable-slash-commands'))
    assert.equal(value(args,'--tools'),'')
    assert.equal(value(args,'--permission-mode'),'dontAsk')
    assert.ok(!args.includes('--no-session-persistence'))
  }
})

test('native parsing checks ids and never exposes a session id in private mode',()=>{
  for(const provider of ['codex','claude']){
    const opts={persist:true,expectedId:uuid}
    assert.equal(parseReply(provider,response(provider,uuid),opts).nativeId,uuid)
    assert.equal(parseReply(provider,response(provider,uuid)).nativeId,undefined)
    for(const id of ['--last','latest','../../chat.jsonl',uuid+'\n',uuid.replace('019','018'),undefined]){
      assert.throws(()=>parseReply(provider,response(provider,id),opts),/verify the native session/)
    }
    for(const resume of ['--last','latest','../../chat.jsonl',uuid+'\n',{}]){
      assert.throws(()=>argumentsFor(provider,'model','medium',{persist:true,resume}),/Invalid native session/)
    }
    assert.throws(()=>argumentsFor(provider,'model','medium',{resume:uuid}),/Invalid native session/)
    assert.throws(()=>argumentsFor(provider,'model','medium',{persist:'true'}),/Invalid session options/)
  }
})

test('ask keeps ordinary prompts on stdin in the dedicated folder and uses private flags by default',async()=>{
  const dir=tempDir('dual-provider-native-')
  const p=new Providers(dir)
  const prompt='Example question in हिन्दी'
  let invocation
  p.call=async(provider,profile,args,opts)=>{
    invocation={provider,profile,args,opts}
    return response(provider,args.includes('--session-id')?value(args,'--session-id'):uuid)
  }
  for(const provider of ['codex','claude']){
    const send=opts=>p.ask(provider,'default',provider==='codex'?'gpt-6-luna':'sonnet','medium',prompt,undefined,opts)
    const first=await send({persist:true})
    assert.equal(first.answer,'Hello')
    assert.ok(first.nativeId)
    assert.equal(invocation.opts.input,prompt)
    assert.ok(!invocation.args.join(' ').includes(prompt))
    assert.equal(invocation.opts.cwd,path.join(dir,'chats'))
    assert.equal(invocation.opts.memory,false)
    const resumed=await send({persist:true,resume:uuid,memory:true})
    assert.equal(resumed.nativeId,uuid)
    assert.equal(invocation.opts.memory,true)
    const privateReply=await send({memory:true})
    assert.equal(privateReply.nativeId,undefined)
    assert.ok(!invocation.opts.memory)
    assert.ok(invocation.args.includes(provider==='claude'?'--no-session-persistence':'--ephemeral'))
  }
})

test('nativeStatus probes versions only, handles missing CLIs and suppresses diagnostics',async()=>{
  const dir=tempDir('dual-provider-native-')
  const p=new Providers(dir)
  p.bins={codex:'codex'}
  const calls=[]
  p.call=async(provider,profile,args)=>{
    calls.push([provider,profile,args])
    if(provider==='claude')throw new Error('private error')
    return {code:0,out:'codex-cli 0.179.0-alpha.5.1\nprivate details'}
  }
  assert.deepEqual(await p.nativeStatus(),{
    codex:{installed:true,version:'0.179.0-alpha.5.1'},
    claude:{installed:false,version:''},
    folder:path.join(dir,'chats')
  })
  assert.deepEqual(calls,[['codex','default',['--version']],['claude','default',['--version']]])
})
