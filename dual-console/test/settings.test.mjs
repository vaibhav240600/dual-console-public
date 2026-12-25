import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {rmSync} from 'node:fs'
import {start} from '../server.mjs'
import {defaults} from '../providers.mjs'
import {Fake} from './fake.mjs'

class NativeFake extends Fake {
  async ask(provider,id,model,effort,input,signal,options) {
    this.calls.push({provider,id,input,options})
    return {answer:'Reply '+this.calls.length,actual:model,
      nativeId:options.persist?(options.resume??randomUUID()):undefined}
  }
}
async function fixture(t){
  const mock=new NativeFake()
  let app=await start(mock)
  const restart=async()=>{app.close();app=await start(mock)}
  t.after(()=>{app.close();rmSync(mock.dir,{recursive:true,force:true})})
  async function post(endpoint,data,expected=200) {
    const {origin,hash}=new URL(app.url)
    const res=await fetch(origin+'/api/'+endpoint,{method:'POST',body:JSON.stringify(data),
      headers:{origin,authorization:'Bearer '+hash.slice(1),'Content-Type':'application/json'}})
    const body=await res.json()
    assert.equal(res.status,expected,endpoint+' '+(body.error||'unexpected response'))
    return body
  }
  function ask(overrides={},expected=200){
    const {provider='codex',id='default'}=overrides
    return post('ask',{kind:'answer',provider,id,model:defaults[provider][0],effort:'medium',
      stamp:mock.status(provider,id).stamp,saving:true,native:true,question:'Start',...overrides},expected)
  }
  const save=(changes,expected)=>post('settings',{op:'save',changes},expected)
  return {mock,post,ask,save,restart}
}
const next=first=>({question:'Continue',ticket:first.link.ticket,follow:true,history:[{q:'Start',a:first.answer}]})

test('matching native follow-ups consume a ticket once and never resend the transcript',async t=>{
  const {ask,mock}=await fixture(t)
  const first=await ask()
  const {id,ticket}=first.link
  assert.ok(id&&ticket&&id!==ticket)
  assert.equal(first.nativeId,undefined)
  assert.equal(mock.calls[0].input,'Start')
  const second=await ask(next(first))
  assert.equal(second.link.id,id)
  assert.notEqual(second.link.ticket,ticket)
  assert.deepEqual(mock.calls[1].options,{persist:true,memory:false,resume:id})
  assert.equal(mock.calls[1].input,'Continue')
  const replay=await ask(next(first))
  assert.notEqual(replay.link.id,id)
  assert.equal(mock.calls[2].options.resume,undefined)
  assert.deepEqual(JSON.parse(mock.calls[2].input.split('\n').at(-1)),
    {question:'Continue',previous:[{user:'Start',assistant:first.answer}]})
})

test('native continuations require the correct profile, account, context and explicit follow-up',async t=>{
  const {ask,mock}=await fixture(t)
  const first=await ask()
  const follow=next(first)
  for(const change of [
    {ticket:first.link.id},{ticket:randomUUID()},{follow:false},{history:[]},
    {history:[{q:'Start',a:'Edited'}]},{provider:'claude'},{id:mock.list()[1].id}
  ]){
    const reply=await ask({...follow,...change})
    assert.equal(mock.calls.at(-1).options.resume,undefined)
    assert.notEqual(reply.link.id,first.link.id)
  }
  const stamp=mock.status('codex','default').stamp
  mock.version++
  const count=mock.calls.length
  await ask({...follow,stamp},400)
  assert.equal(mock.calls.length,count)
  await ask(follow)
  assert.equal(mock.calls.at(-1).options.resume,undefined)
})

test('both dashboard and per-turn consent gate native memory and settings changes invalidate tickets',async t=>{
  const {ask,save,mock}=await fixture(t)
  const first=await ask({memory:true})
  assert.equal(mock.calls.at(-1).options.memory,false)
  await save({memory:true})
  await ask(next(first))
  assert.deepEqual(mock.calls.at(-1).options,{persist:true,memory:false})
  await ask({memory:true})
  assert.deepEqual(mock.calls.at(-1).options,{persist:true,memory:true})
  for(const change of [{saving:false},{native:false},{kind:'combine',answers:{codex:'C',claude:'A'}}]){
    const result=await ask({memory:true,...change})
    assert.deepEqual(mock.calls.at(-1).options,{})
    assert.equal(result.link,undefined)
  }
  assert.equal((await save({save:false,memory:true})).memory,false)
  // The visible per-tab Save switch overrides the saved default, never the memory preference.
  await ask({saving:true,memory:true})
  assert.deepEqual(mock.calls.at(-1).options,{persist:true,memory:false})
  assert.equal((await save({save:true,native:false,memory:true})).memory,false)
  const result=await ask({memory:true})
  assert.deepEqual(mock.calls.at(-1).options,{})
  assert.equal(result.link,undefined)
})

test('invalid preferences fail atomically and incompatible model choices are normalized',async t=>{
  const {save,post,mock}=await fixture(t)
  const initial=await post('settings',{op:'get'})
  assert.equal(initial.memory,false)
  const prefs=await save({theme:'dark',lean:'saver',efficiency:true,auto:true,retention:30,
    claudeModel:'haiku',claudeEffort:'high',codexModel:defaults.codex.find(m=>m.includes('luna')),codexEffort:'ultra'})
  assert.equal(prefs.auto,false)
  assert.equal(prefs.codexEffort,'high')
  assert.equal(prefs.claudeEffort,'default')
  assert.equal(prefs.retention,30)
  for(const changes of [[],null,{theme:'light',threshold:0},{mode:'unknown'},{retention:-1},
    {codexModel:'unknown'},{claudeEffort:'ultra'},{memory:'true'},{unknown:false}]){
    await save(changes,400)
  }
  assert.deepEqual(await post('settings',{op:'get'}),prefs)
  assert.equal(mock.calls.length,0)
})

test('export includes only this pair’s chats and ratings, strips resume handles and rechecks sign-ins',async t=>{
  const {ask,mock,post}=await fixture(t)
  const reply=await ask()
  async function profilesFor(id){
    const pair={}
    for(const provider of ['codex','claude']){
      const {stamp}=await post('status',{provider,id})
      pair[provider]={id,stamp}
    }
    return pair
  }
  const profiles=await profilesFor('default')
  const other=await profilesFor(mock.list()[1].id)
  const record={question:'Start',mode:'codex',answers:{codex:reply.answer},links:{codex:reply.link}}
  const root=await post('history',{op:'save',profiles,record})
  await post('history',{op:'save',profiles,record:{...record,question:'Continue',sessionId:root.id}})
  await post('history',{op:'save',profiles:other,record:{mode:'claude',question:'Other pair',answers:{claude:'Other reply'}}})
  await post('efficiency',{op:'rate',profiles,learn:true,category:'creative',tier:'quick',outcome:'positive'})
  const exported=await post('settings',{op:'export',profiles})
  assert.deepEqual(exported.settings,await post('settings',{op:'get'}))
  assert.deepEqual(exported.chats.map(chat=>chat.map(turn=>turn.question)),[['Start','Continue']])
  assert.equal(exported.chats[0][0].answers.codex,reply.answer)
  assert.deepEqual(exported.ratings,[{category:'creative',tier:'quick',positive:1,negative:0}])
  for(const value of Object.values(reply.link))assert.equal(JSON.stringify(exported).includes(value),false)
  await post('settings',{op:'clear',profiles},400)
  assert.deepEqual(await post('settings',{op:'export',profiles}),exported)
  assert.equal((await post('settings',{op:'clear',profiles,confirm:'delete this pair'})).removed,2)
  const empty=await post('settings',{op:'export',profiles})
  assert.deepEqual(empty.chats,[])
  assert.deepEqual(empty.ratings,[])
  const remaining=await post('settings',{op:'export',profiles:other})
  assert.equal(remaining.chats[0][0].question,'Other pair')
  mock.version++
  await post('settings',{op:'export',profiles:other},400)
})
test('restart restores separate native threads and notes, then clean replay excludes the peer',async t=>{
 const {mock,post,ask,restart}=await fixture(t)
 const leads=['claude','codex']
 const profiles=Object.fromEntries(leads.map(k=>[k,{id:'default',stamp:mock.status(k,'default').stamp}]))
 const history=(op,args={})=>post('history',{profiles,op,verify:true,...args})
 const spec={profiles,continuity:true,follow:true}
 const replies={}
 for(const provider of leads)replies[provider]=await ask({...spec,provider})
 const record={mode:'both',question:'Start',answers:{},links:{}}
 for(const k of leads){record.answers[k]=replies[k].answer;record.links[k]=replies[k].link}
 const {id}=await history('save',{continuity:true,workspace:'one',record})
 await history('notes',{id,notes:'Keep blue',sharePeer:true})
 await restart()
 assert.equal((await history('bookmark',{workspace:'one'})).id,id)
 assert.equal((await history('bookmark',{workspace:'two'})).id,undefined)
 for(const provider of leads){
   await ask({...spec,provider,chatRoot:id,question:'Continue'})
   const c=mock.calls.at(-1)
   assert.equal(c.options.resume,replies[provider].link.id)
   assert.match(c.input,/Keep blue/)
 }
 await history('notes',{id,notes:'Keep blue',sharePeer:false,clean:true})
 await ask({...spec,chatRoot:id,question:'Continue'})
 assert.equal(mock.calls.at(-1).options.resume,undefined)
 assert.ok(!mock.calls.at(-1).input.includes(replies.claude.answer))
})
test('twelve turns keep the original native thread, summarize older work and recover once on expiry',async t=>{
 const {mock,post,ask,restart}=await fixture(t)
 const profiles=Object.fromEntries(['claude','codex'].map(k=>[k,{id:'default',stamp:mock.status(k,'default').stamp}]))
 const history=(op,args={})=>post('history',{profiles,op,verify:true,...args})
 let root,native
 for(let i=0;i<12;i++){
   if(i===6)await restart()
   const question=i?'Next '+i:'Keep the navy theme'
   const response=await ask({profiles,question,chatRoot:root,follow:true,continuity:true})
   if(i)assert.equal(mock.calls.at(-1).options.resume,native)
   native=response.link.id
   const saved=await history('save',{continuity:true,record:{question,answers:{codex:response.answer},links:{codex:response.link},mode:'codex',sessionId:root}})
   root=saved.sessionId
 }
 const result=await history('summarize',{id:root,provider:'codex',model:defaults.codex[0]})
 assert.equal(result.used,true)
 assert.match(mock.calls.at(-1).input,/Keep the navy theme/)
 assert.ok((await history('context',{id:root})).summary)
 const original=mock.ask.bind(mock)
 mock.ask=async(...args)=>{if(args[6].resume)throw Error('Session not found.');return original(...args)}
 const recovered=await ask({profiles,chatRoot:root,follow:true,continuity:true})
 assert.equal(recovered.recovered,true)
 assert.equal(mock.calls.at(-1).options.resume,undefined)
})
test('promotion preserves private notes and bookmarks, clean and retry never report unexpected recovery',async t=>{
 const {mock,post,ask,restart}=await fixture(t)
 const profiles=Object.fromEntries(['claude','codex'].map(k=>[k,{id:'default',stamp:mock.status(k,'default').stamp}]))
 const hist=(op,args={})=>post('history',{profiles,op,verify:true,workspace:'test',...args})
 const save=(question,sessionId)=>hist('save',{continuity:true,record:{question,sessionId,mode:'both',answers:{codex:'prior',claude:'PRIVATE'}}})
 const a=await save('first'),b=await save('second',a.id),c=await save('third',a.id)
 await hist('notes',{id:a.id,notes:'Keep blue',sharePeer:false})
 await hist('remove',{id:a.id})
 await restart()
 assert.equal((await hist('bookmark')).id,b.id)
 const state=await hist('context',{id:b.id})
 assert.equal(state.sharePeer,false)
 assert.equal(state.notes,'Keep blue')
 await hist('notes',{id:b.id,...state,clean:true})
 const spec={profiles,chatRoot:b.id,follow:true,continuity:true,question:'next'}
 assert.ok(!(await ask(spec)).recovered)
 assert.doesNotMatch(mock.calls.at(-1).input,/PRIVATE/)
 const retry=await ask({...spec,retryId:c.id})
 assert.ok(!retry.recovered)
 assert.doesNotMatch(mock.calls.at(-1).input,/third|PRIVATE/)
 await hist('deleteSession',{id:b.id})
 assert.equal((await hist('bookmark')).id,undefined)
})
