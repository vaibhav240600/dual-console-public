import test from 'node:test'
import assert from 'node:assert/strict'
import {createDeepseek} from '../deepseek.mjs'

const key='sk-test-only-not-a-real-key'
const model='deepseek-flash'
const prompt='Suggest a short video title.'
const reply={
  model,choices:[{message:{content:'  Short answer  ',reasoning_content:'private thoughts'},finish_reason:'stop'}],
  usage:{prompt_tokens:24,completion_tokens:12,prompt_cache_hit_tokens:16}
}
const unavailable=async()=>{throw Error('No provider calls expected')}
const fake=async action=>action==='get'?key:'present'

test('setup checks only key presence, and only explicit empty input clears the saved key',async()=>{
  const actions=[]
  const vault=async(action,input)=>{
    actions.push(action)
    if(action==='status')return actions.includes('set')?'present':'missing'
    if(action==='set'&&input===key)return 'saved'
    if(action==='clear'&&input==='')return 'cleared'
    throw Error()
  }
  const {deepseekStatus,setDeepseekKey}=createDeepseek(vault,unavailable)
  assert.equal((await deepseekStatus()).ready,false)
  for(const bad of [null,undefined,' ','not-a-key',key+'\r\nMore: header',key+' '.repeat(512)]){
    await assert.rejects(setDeepseekKey(bad),/valid DeepSeek API key/)
  }
  await setDeepseekKey(key)
  const state=await deepseekStatus()
  assert.ok(state.ready&&state.installed)
  assert.deepEqual(state.models,[model,'deepseek-v4-pro'])
  assert.ok(!JSON.stringify(state).includes(key))
  await setDeepseekKey('')
  assert.deepEqual(actions,['status','set','status','clear'])
})

test('unavailable or unexpected credential responses never reach status or error messages',async()=>{
  for(const vault of [async()=>key,async()=>{throw Error(key)}]){
    const adapter=createDeepseek(vault,unavailable)
    const status=await adapter.deepseekStatus()
    assert.ok(!status.installed&&!status.ready&&!JSON.stringify(status).includes(key))
    await assert.rejects(adapter.setDeepseekKey(key),error=>!error.message.includes(key))
  }
})

test('one fixed host, one user prompt, no redirects, no raw reasoning or arbitrary usage fields',async()=>{
  for(const selected of [model,'deepseek-v4-pro']){
    let requests=0
    const request=async(url,options)=>{
      requests++
      assert.equal(url,'https://api.deepseek.com/chat/completions')
      assert.equal(options.method,'POST')
      assert.equal(options.redirect,'error')
      assert.equal(options.headers.Authorization,'Bearer '+key)
      assert.deepEqual(JSON.parse(options.body),{model:selected,messages:[{role:'user',content:prompt}],stream:false})
      assert.equal(options.signal.aborted,false)
      return Response.json({...reply,model:selected})
    }
    const actual=await createDeepseek(fake,request).askDeepseek(selected,prompt)
    assert.deepEqual(actual,{answer:'Short answer',actual:selected,stats:{input:24,output:12,cached:16}})
    assert.equal(requests,1)
  }
})

test('invalid input and pre-cancellation never reach credentials, missing keys never send',async()=>{
  let reads=0,posts=0
  const adapter=createDeepseek(async()=>{reads++;return 'missing'},async()=>{posts++})
  await assert.rejects(adapter.askDeepseek('https://untrusted.example',prompt),/model/)
  await assert.rejects(adapter.askDeepseek(model,''),/prompt/)
  await assert.rejects(adapter.askDeepseek(model,prompt,AbortSignal.abort()),/cancelled/)
  assert.equal(reads,0)
  await assert.rejects(adapter.askDeepseek(model,prompt),/Add a DeepSeek API key/)
  assert.equal(posts,0)
})

test('abort during the key read prevents sending, abort during fetch cancels the request',async()=>{
  const first=new AbortController()
  let posts=0
  const read=async()=>{first.abort();return key}
  await assert.rejects(createDeepseek(read,async()=>{posts++}).askDeepseek(model,prompt,first.signal),/cancelled/)
  assert.equal(posts,0)
  const second=new AbortController()
  let aborted=false
  const request=async(url,{signal})=>{
    second.abort()
    aborted=signal.aborted
    return Response.json(reply)
  }
  await assert.rejects(createDeepseek(fake,request).askDeepseek(model,prompt,second.signal),/cancelled/)
  assert.equal(aborted,true)
})

test('no retries or leaked credentials on HTTP, transport, malformed or incomplete replies',async()=>{
  for(const result of [
    ...[401,402,429,500].map(status=>new Response(key,{status})),
    new Response('invalid '+key),new Response('x'.repeat(2*1024*1024+1)),
    Response.json({choices:[{finish_reason:'length',message:{content:'cut short'}}]}),
    Response.json({choices:[{finish_reason:'stop',message:{reasoning_content:'private thoughts'}}]}),
    Response.json({choices:[{finish_reason:'stop',message:{content:'echo '+key}}]}),
    new Error(key)
  ]){
    let calls=0
    const request=async()=>{calls++;if(result instanceof Error)throw result;return result}
    await assert.rejects(createDeepseek(fake,request).askDeepseek(model,prompt),error=>
      !error.message.includes(key)&&!error.message.includes('private thoughts'))
    assert.equal(calls,1)
  }
})

test('unrecognized model metadata and invalid token counts are discarded',async()=>{
  const request=async()=>Response.json({...reply,model:key,usage:{...reply.usage,prompt_cache_hit_tokens:999}})
  assert.deepEqual(await createDeepseek(fake,request).askDeepseek(model,prompt),
    {answer:'Short answer',actual:model,stats:null})
})
