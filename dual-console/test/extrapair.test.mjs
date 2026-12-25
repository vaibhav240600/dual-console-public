import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rmSync} from 'node:fs'
import {start} from '../server.mjs'
import {defaults} from '../providers.mjs'
import {Fake} from './fake.mjs'

const question='Draft a video outline'
const models={agy:['example-pro'],copilot:[],deepseek:['deepseek-flash'],local:['example:7b']}
const parsePrompt=text=>JSON.parse(text.split('\n').at(-1))

async function fixture(t) {
  const mock=new Fake()
  const calls=[],probes=[],failures=new Set()
  const status=Object.fromEntries(Object.entries(models).map(([id,choices])=>
    [id,{ready:true,installed:true,detail:'Ready',models:choices}]))
  const extraAdapter=id=>({
    status(){
      probes.push(id)
      return status[id]
    },
    async ask(model,input){
      calls.push({id,model,input})
      if(failures.has(id))throw new Error('diagnostic details')
      return {answer:id+' draft',actual:model==='default'?undefined:model,stats:{input:10,output:2}}
    }
  })
  const app=await start(mock,0,{extraAdapter})
  t.after(()=>{app.close();rmSync(mock.dir,{recursive:true,force:true})})
  const {origin,hash}=new URL(app.url)
  async function post(endpoint,data,expected=200){
    const res=await fetch(origin+'/api/'+endpoint,{method:'POST',body:JSON.stringify(data),
      headers:{origin,authorization:'Bearer '+hash.slice(1),'Content-Type':'application/json'}})
    const body=await res.json()
    assert.equal(res.status,expected,endpoint+' '+(body.error||'unexpected response'))
    return body
  }
  function extra(id,overrides={},expected=200){
    return post('extras',{op:'ask',id,model:models[id]?.[0]||'default',question,consent:true,...overrides},expected)
  }
  function ask(provider,overrides={},expected=200){
    return post('ask',{kind:'answer',question,provider,id:'default',stamp:mock.status(provider,'default').stamp,
      model:defaults[provider][0],effort:'medium',...overrides},expected)
  }
  return {mock,extra,ask,post,calls,probes,status,failures}
}

test('contributor-first notes go to both primary assistants without leaking histories to contributors',async t=>{
  const {extra,ask,calls,mock}=await fixture(t)
  const history=[{q:'Earlier question',a:'Earlier answer'}]
  const agy=await extra('agy',{history,extras:{deepseek:{answer:'Earlier draft'}}})
  assert.deepEqual(parsePrompt(calls[0].input),{question,previous:[]})
  assert.deepEqual(agy,{answer:'agy draft',actual:'example-pro',stats:{input:10,output:2}})
  const extras={agy}
  const [codex,claude]=await Promise.all([ask('codex',{extras,history}),ask('claude',{extras})])
  for(const {data,k} of mock.calls){
    assert.deepEqual(data,{question,suggestions:{Antigravity:agy.answer},
      previous:k==='codex'?[{user:'Earlier question',assistant:'Earlier answer'}]:[]})
  }
  const answers={codex:codex.answer,claude:claude.answer}
  await ask('claude',{kind:'combine',answers})
  assert.deepEqual(mock.calls.at(-1).data,{question,...answers})
  assert.equal(calls.length,1)
})

test('independent peer replies are included only in the requested synthesis',async t=>{
  const {extra,ask,calls,mock}=await fixture(t)
  const [codex,claude,deepseek,copilot,local]=await Promise.all([
    ask('codex',{peerMode:true}),ask('claude',{peerMode:true}),extra('deepseek'),extra('copilot'),extra('local')])
  for(const call of mock.calls)assert.deepEqual(call.data,{question,previous:[]})
  for(const call of calls)assert.deepEqual(parsePrompt(call.input),{question,previous:[]})
  const answers={codex:codex.answer,claude:claude.answer}
  await ask('codex',{kind:'combine',answers,extras:{deepseek,copilot,local}})
  assert.deepEqual(mock.calls.at(-1).data,{question,...answers,peers:{
    DeepSeek:deepseek.answer,'GitHub Copilot':copilot.answer,'Local AI':local.answer}})
  assert.equal(calls.length,3)
  assert.equal(mock.calls.length,3)
})

test('local-only requests send plain text to the selected local model with no remote calls',async t=>{
  const {extra,calls,probes,mock}=await fixture(t)
  const prompt='First line\nSecond line in हिन्दी'
  const reply=await extra('local',{solo:true,question:prompt,history:[{q:'Earlier',a:'Private'}]})
  assert.equal(reply.answer,'local draft')
  assert.deepEqual(probes,['local'])
  assert.deepEqual(calls,[{id:'local',model:'example:7b',input:prompt}])
  assert.equal(mock.calls.length,0)
})

test('only explicit consent permits a request and malformed suggestions fail before dispatch',async t=>{
  const {post,extra,ask,calls,mock,probes}=await fixture(t)
  for(const id of Object.keys(models)){
    for(const consent of [undefined,false,'true',1])await extra(id,{consent},400)
  }
  await extra('unknown',{},400)
  await extra('agy',{model:'--help'},400)
  await extra('local',{question:' '},400)
  await post('extras',{op:'key',id:'agy',key:''},400)
  assert.equal(probes.length,0)
  assert.equal(calls.length,0)
  for(const extras of [[],{unknown:{answer:'draft'}},{agy:{answer:''}},{deepseek:{answer:'a'.repeat(32001)}}]){
    await ask('codex',{extras},400)
  }
  assert.equal(mock.calls.length,0)
})

test('only ready CLI providers with no listed models accept a default fallback',async t=>{
  const {extra,post,status,calls}=await fixture(t)
  assert.deepEqual(await post('extras',{op:'status',id:'agy'}),status.agy)
  assert.equal(calls.length,0)
  await extra('agy',{model:'default'},400)
  await extra('agy',{model:'not-available'},400)
  for(const id of ['deepseek','local']){
    status[id].models=[]
    await extra(id,{model:'default'},400)
  }
  status.copilot.ready=false
  await extra('copilot',{},400)
  assert.equal(calls.length,0)
  status.copilot.ready=true
  status.agy.models=[]
  for(const id of ['agy','copilot']){
    assert.equal((await extra(id,{model:'default'})).actual,'default')
    assert.equal(calls.at(-1).model,'default')
  }
})

test('failure details stay private and a failed extra can be retried without interrupting the main pair',async t=>{
  const {extra,ask,failures}=await fixture(t)
  failures.add('copilot')
  const failed=await extra('copilot',{},400)
  assert.doesNotMatch(failed.error,/diagnostic details/)
  assert.match(failed.error,/Copilot/)
  assert.ok((await ask('codex')).answer)
  failures.clear()
  assert.equal((await extra('copilot')).answer,'copilot draft')
})
