import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {AgentStore} from '../agent-store.mjs'
import {Fake} from './fake.mjs'
import fs from 'node:fs'
import path from 'node:path'

const params={provider:'claude',profileId:'default',stamp:'claudedefault1'}
test('different dashboards reject parent and child projects while allowing siblings',t=>{
 const p=new Fake(),a=new AgentStore(p,{}),b=new AgentStore(p,{})
 const root=new Fake().dir,child=path.join(root,'child'),sibling=path.join(root,'sibling')
 fs.mkdirSync(child);fs.mkdirSync(sibling)
 t.after(()=>{a.close();b.close()})
 const parentRelease=a.acquire(root)
 assert.throws(()=>b.acquire(child),/another dashboard/)
 parentRelease()
 const childRelease=a.acquire(child)
 try{
   assert.throws(()=>b.acquire(root),/another dashboard/)
   b.acquire(sibling)()
 }finally{childRelease()}
 b.acquire(root)()
})
const fixture=(t,engine)=>{
 const p=new Fake()
 const project=new Fake().dir
 const store=new AgentStore(p,engine)
 const request=b=>store.request({...params,...b},p.status.bind(p),new AbortController().signal)
 const begin=()=>request({op:'start',confirm:true,task:'test',model:'sonnet',effort:'medium',minutes:5,folder:project})
 t.after(()=>store.close())
 return {request,begin,store,p}
}
test('approvals apply to one request and one account, review survives reopening',async t=>{
 const {begin,request,store,p}=fixture(t,{
  async runAgent({approve}){
   const first=await approve({tool:'shell',detail:'git status',kind:'command',risk:['Review command']})
   const second=await approve({tool:'edit',detail:'title'})
   return {answer:String(first)+String(second),revision:'abcd',patch:'patch',resume:{threadId:'test'}}
  },async finishAgent(){return {branch:'dual/abcd'}}
 })
 const {id,policy}=await begin()
 assert.equal(policy,'balanced')
 const competing=new AgentStore(p,store.engine)
 assert.throws(()=>competing.acquire(store.active.get(id).job.folder),/another dashboard/)
 competing.close()
 const card=(await request({op:'poll',id})).approval
 assert.equal(card.detail,'git status')
 await assert.rejects(request({op:'decision',id,approval:card.id,allow:true,stamp:'wrong'}),/Account/)
 await request({op:'decision',id,approval:card.id,allow:true})
 await tick()
 await assert.rejects(request({op:'decision',id,approval:card.id,allow:true}),/expired/)
 const second=await request({op:'poll',id})
 await request({op:'decision',id,approval:second.approval.id,allow:false})
 await tick()
 const other=new AgentStore(p,store.engine)
 t.after(()=>other.close())
 const restored=await other.request({...params,id,op:'read'},p.status.bind(p),new AbortController().signal)
 assert.equal(restored.answer,'truefalse')
 store.db.prepare("UPDATE jobs SET state='finishing',updated=0 WHERE id=?").run(id)
 assert.equal((await request({op:'read',id})).state,'review')
 assert.equal(restored.canResume,true)
 assert.equal(restored.resume,undefined)
 assert.doesNotMatch(JSON.stringify(restored),/git status/)
 await assert.rejects(request({op:'finish',id,confirm:true,revision:'wrong',action:'branch'}),/revision/)
 assert.equal((await request({op:'finish',id,confirm:true,revision:'abcd',action:'branch'})).state,'kept')
 await assert.rejects(request({op:'finish',id,confirm:true,revision:'abcd',action:'discard'}),/revision/)
 assert.deepEqual(await request({op:'forget',id,confirm:true}),{deleted:true})
 await assert.rejects(request({op:'read',id}),/unavailable/)
 p.version=2
 assert.deepEqual(await request({op:'list',stamp:'claudedefault2'}),[])
})
test('stop and lost contact deny outstanding approvals',async t=>{
 let denied=0
 const {begin,request,store}=fixture(t,{async runAgent({approve,signal}){
   if(!await approve({tool:'edit',detail:'file'})&&signal.aborted)denied++
   throw Error('private')
 }})
 const a=await begin()
 await request({op:'stop',id:a.id})
 await tick()
 assert.equal((await request({op:'poll',id:a.id})).state,'stopped')
 const b=await begin()
 store.active.get(b.id).contact=0
 store.tick()
 await tick()
 assert.equal(denied,2)
})
test('interrupted job must recover before forgetting, no stale approvals or conversation',async t=>{
 const {begin,request,store}=fixture(t,{
   async runAgent(){return {revision:'before',patch:'partial'}},
   async recoverAgent(){return {revision:'new',patch:'recovered patch',resume:{base:'base'}}}
 })
 const {id}=await begin()
 await tick()
 const row=store.db.prepare('SELECT body FROM jobs WHERE id=?').get(id)
 const data={...JSON.parse(row.body),state:'waiting'}
 store.db.prepare("UPDATE jobs SET state='waiting',updated=0,body=? WHERE id=?").run(JSON.stringify(data),id)
 assert.equal((await request({op:'read',id})).state,'interrupted')
 await assert.rejects(request({op:'forget',id,confirm:true}),/Finish/)
 const result=await request({op:'recover',id,confirm:true})
 assert.equal(result.state,'review')
 assert.equal(result.patch,'recovered patch')
 assert.equal(result.canResume,false)
 assert.equal(result.approval,null)
})
test('direct sessions require ask, skip branch review and cannot discard real files',async t=>{
 const {request}=fixture(t,{runAgent:async job=>{assert.equal(job.direct,true);return {answer:'ok'}}})
 const spec={op:'start',direct:true,confirm:true,folder:new Fake().dir,model:'sonnet',effort:'medium',minutes:5,task:'inspect'}
 await assert.rejects(request(spec),/approval mode/)
 const {id}=await request({...spec,policy:'ask'})
 await tick()
 assert.equal((await request({op:'poll',id})).state,'kept')
 await assert.rejects(request({op:'finish',id,confirm:true,action:'discard'}),/revision/)
})
test('direct Build reopens native thread only for the same account and folder after restart',async t=>{
 const p=new Fake(),folder=new Fake().dir,calls=[]
 const engine={async runAgent(job){calls.push(job.resume?.sessionId);return {answer:'done',resume:{sessionId:'native-'+calls.length}}}}
 let store=new AgentStore(p,engine)
 t.after(()=>store.close())
 const run=async overrides=>{
   await store.request({...params,op:'start',confirm:true,task:'continue',model:'sonnet',effort:'medium',minutes:5,folder,policy:'ask',saving:true,direct:true,follow:true,...overrides},p.status.bind(p),new AbortController().signal)
   await tick()
 }
 await run()
 store.close()
 store=new AgentStore(p,engine)
 await run()
 await run({folder:new Fake().dir})
 await run({fresh:true})
 await run({follow:false})
 await run()
 assert.deepEqual(calls,[undefined,'native-1',undefined,undefined,undefined,undefined])
})

test('Start Fresh survives restart before another Build and keeps other folders and accounts intact',async t=>{
 const p=new Fake(),a=new Fake().dir,b=new Fake().dir,calls=[]
 const engine={async runAgent(job){calls.push(job.resume?.sessionId);return {answer:'done',resume:{sessionId:'id-'+calls.length}}}}
 let store=new AgentStore(p,engine)
 t.after(()=>store.close())
 const request=(folder,op='start',profileId='default',stamp=p.status('claude',profileId).stamp)=>
   store.request({provider:'claude',profileId,stamp,op,folder,confirm:true,task:'continue',model:'sonnet',effort:'medium',minutes:5,policy:'ask',saving:true,direct:true,follow:true},p.status.bind(p),new AbortController().signal)
 const run=async(folder,profile)=>{await request(folder,'start',profile);await tick()}
 const other='123456789abcdef0'
 await run(a);await run(b);await run(a,other)
 await assert.rejects(request(b,'resetBuild','default','old'),/Account changed/)
 await request(a,'resetBuild')
 store.close()
 store=new AgentStore(p,engine)
 await run(b);await run(a,other);await run(a)
 assert.deepEqual(calls.slice(3),['id-2','id-3',undefined])
})
