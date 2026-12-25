import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as pause} from 'node:timers/promises'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {Fake} from './fake.mjs'
import {start} from '../server.mjs'

test('agent HTTP session approves one simulated edit in a real worktree and keeps an independent branch',async t=>{
  const mock=new Fake(),folder=new Fake().dir
  const git=(...args)=>execFileSync('git',args,{cwd:folder,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim()
  git('init')
  fs.writeFileSync(path.join(folder,'note.txt'),'original')
  git('add','note.txt')
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','seed')
  const base=git('rev-parse','HEAD')
  fs.writeFileSync(path.join(folder,'note.txt'),'unsaved')
  const stub=path.join(mock.dir,'stub.cjs')
  fs.writeFileSync(stub,`require('readline').createInterface({input:process.stdin}).on('line',line=>{
    const m=JSON.parse(line)
    if(m.type==='user')console.log(JSON.stringify({type:'control_request',request_id:'one',request:{subtype:'can_use_tool',tool_name:'Write',input:{file_path:'note.txt',content:'changed'}}}))
    if(m.type==='control_response'){
      if(m.response.response.behavior==='allow')require('fs').writeFileSync('note.txt','changed')
      console.log(JSON.stringify({type:'result',result:'finished'}))
    }
  })`)
  mock.bins={claude:process.execPath}
  mock.agentPrefix={claude:[stub]}
  mock.profile=()=>({dir:mock.dir})
  const app=await start(mock)
  t.after(app.close)
  const {origin,hash}=new URL(app.url)
  const post=async(op,b={})=>{
    const r=await fetch(origin+'/api/agent',{method:'POST',headers:{origin,'Content-Type':'application/json',Authorization:'Bearer '+hash.slice(1)},
      body:JSON.stringify({op,provider:'claude',profileId:'default',stamp:'claudedefault1',...b})})
    const body=await r.json()
    assert.equal(r.status,200,body.error)
    return body
  }
  const {id}=await post('start',{folder,confirm:true,policy:'ask',model:'sonnet',effort:'medium',minutes:5,task:'Change the note'})
  async function wait(state){
    let job
    for(let i=0;i<200;i++){
      job=await post('poll',{id})
      if(job.state===state)return job
      if(job.state==='failed')break
      await pause(100)
    }
    assert.fail(job.state+' '+job.error)
  }
  const waiting=await wait('waiting')
  await post('decision',{id,allow:true,approval:waiting.approval.id})
  const reviewed=await wait('review')
  assert.match(reviewed.patch,/\+changed/)
  const kept=await post('finish',{id,action:'branch',revision:reviewed.revision,confirm:true})
  assert.equal(git('show',kept.branch+':note.txt'),'changed')
  assert.equal(git('rev-parse','HEAD'),base)
  assert.equal(fs.readFileSync(path.join(folder,'note.txt'),'utf8'),'unsaved')
})
