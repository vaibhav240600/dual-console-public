import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {prepareQueue,allowedFile} from '../session.mjs'
import {Fake} from './fake.mjs'
import {start} from '../server.mjs'
const ui={name:'main.css',author:'claude',before:'h1 {}\r\n',after:'h1 { color: blue }\n'}
const backend={name:'message.mjs',author:'codex',before:'export const value=1',after:'export const value=2'}
const prepare=(items,mode='split')=>prepareQueue({items,mode})
test('reject blank originals and flag pasted commentary',()=>{
  assert.throws(()=>prepare([{...ui,before:'  '}]),/non-empty/)
  assert.match(prepare([{...ui,after:'Here is the CSS'}]).changes[0].validation,/introductory/)
})
test('queue handles Windows line endings and missing final newlines, binds the review to exact bytes',()=>{
  const q=prepare([ui,backend])
  assert.match(q.output,/\+h1 \{ color: blue \}\r\n/)
  assert.match(q.output,/No newline at end of file/)
  assert.equal(prepare([ui,backend]).revision,q.revision)
  assert.notEqual(prepare([{...ui,after:'h1 {color: navy}'},backend]).revision,q.revision)
})
test('race only accepts one winner, split rejects path collisions and duplicate authors',()=>{
  assert.throws(()=>prepare([ui,backend],'race'))
  assert.equal(prepare([ui],'race').changes.length,1)
  assert.throws(()=>prepare([ui,{...backend,name:'MAIN.css'}]),/same file/)
  assert.throws(()=>prepare([ui,ui]),/one patch/)
  assert.throws(()=>prepare([{...backend,after:backend.before}]),/No change/)
})
test('only small text sources, no commands, repository paths, unsafe configuration or unresolved conflicts',()=>{
  for(const file of ['.env','settings.json','package.json','AGENTS.md','CLAUDE.md','dir/file.js','../thing.js','NUL.js','api.ps1','credentials.json','tasks.json'])assert.equal(allowedFile(file),false,file)
  for(const after of ['\0','<<<<<<< HEAD\n','x'.repeat(24001),''])assert.throws(()=>prepare([{...ui,after}]))
  assert.throws(()=>prepare([{...backend,after:'export const x = () => {'}]),/Syntax/)
  assert.throws(()=>prepare([{...ui,name:'theme.json',after:'{'}]),/Syntax/)
  assert.equal(prepare([{...backend,after:'throw Error("must never run")'}]).changes[0].validation,'JavaScript parsed')
})
test('patch applies to exact copies without touching the source repository',t=>{
  const fake=new Fake()
  t.after(()=>fs.rmSync(fake.dir,{recursive:true,force:true}))
  for(const f of [ui,backend])fs.writeFileSync(path.join(fake.dir,f.name),f.before)
  const patch=prepare([ui,backend]).output
  const result=spawnSync('git',['-c','core.hooksPath=','-c','core.fsmonitor=false','apply','--check','--whitespace=nowarn','-'],{cwd:fake.dir,input:patch,encoding:'utf8',windowsHide:true})
  assert.equal(result.status,0,result.stderr)
  for(const f of [ui,backend])assert.equal(fs.readFileSync(path.join(fake.dir,f.name),'utf8'),f.before)
})
test('session API enforces history preference, rejects text, records aggregate outcomes and supports scoped deletion',async t=>{
  const fake=new Fake(),app=await start(fake)
  t.after(()=>{app.close();fs.rmSync(fake.dir,{recursive:true,force:true})})
  const {origin,hash}=new URL(app.url)
  const profiles=Object.fromEntries(['codex','claude'].map(k=>[k,{id:'default',stamp:k+'default1'}]))
  const post=async(route,body,status=200)=>{
    const r=await fetch(origin+'/api/'+route,{method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer '+hash.slice(1)},body:JSON.stringify(body)})
    const result=await r.json()
    assert.equal(r.status,status,JSON.stringify(result))
    return result
  }
  const data={op:'record',profiles,saving:true,learn:true,category:'code',event:{category:'code',assignment:'default-roles',recommended:'default-roles',mode:'split',checks:'pass',requests:3,rounds:0,minutes:1,credits:null,expMet:1,expPartial:1,expTotal:2,rating:'positive'}}
  await post('split',{...data,saving:false},400)
  await post('split',{...data,learn:false},400)
  await post('split',{...data,event:{...data.event,text:'private'}},400)
  for(let i=0;i<3;i++)await post('split',data)
  const shown=await post('settings',{op:'export',profiles})
  assert.equal(shown.splits[0].expMetRate,.75)
  assert.equal((await post('split',{...data,op:'suggest'})).samples,3)
  await post('split',{...data,op:'clear'},400)
  await post('split',{...data,op:'clear',confirm:'delete split feedback'})
  assert.deepEqual((await post('settings',{op:'export',profiles})).splits,[])
  assert.equal(fake.calls.length,0)
})
