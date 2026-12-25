import {test} from 'node:test'
import assert from 'node:assert/strict'
import {start} from '../server.mjs'
import {argumentsFor,parseReply} from '../providers.mjs'
import {Fake} from './fake.mjs'
import {claudeLimit} from '../usage.mjs'

async function setup(t){
  const mock=new Fake()
  const app=await start(mock);t.after(app.close)
  const {origin,hash}=new URL(app.url)
  const profiles={}
  const post=async (data,endpoint='efficiency')=>{
    const res=await fetch(origin+'/api/'+endpoint,{method:'POST',headers:{authorization:'Bearer '+hash.slice(1),origin,'Content-Type':'application/json'},body:JSON.stringify({profiles,...data})})
    return {status:res.status,body:await res.json()}
  }
  async function select(id='default'){
    for(const provider of ['codex','claude']){
      const {body}=await post({provider,id},'status')
      profiles[provider]={id,stamp:body.stamp}
    }
  }
  await select()
  return {mock,post,select}
}
const task={op:'plan',workspace:'everyday',prompt:'Give me a synonym for the word happy.'}
test('local plan, feedback, account boundaries and clear do not send provider prompts',async t=>{
  const {post,select,mock}=await setup(t)
  const {status,body}=await post(task)
  assert.equal(status,200)
  assert.ok(['claude','codex'].includes(body.mode))
  assert.ok(['quick','balanced','deep'].includes(body.tier))
  assert.ok(Array.isArray(body.questions)&&body.questions.length<=2)
  assert.ok(!JSON.stringify(body).includes(task.prompt))
  const rate={op:'rate',category:body.category,tier:body.tier,outcome:'positive'}
  assert.equal((await post(rate)).status,400)
  assert.equal((await post({...rate,learn:true})).status,200)
  const stats=async()=>(await post({op:'stats'})).body
  assert.equal((await stats())[0].positive,1)
  await select('123456789abcdef0')
  assert.deepEqual(await stats(),[])
  await select()
  assert.equal((await stats())[0].positive,1)
  assert.equal((await post({op:'reset'})).status,200)
  assert.deepEqual(await stats(),[])
  assert.equal(mock.calls.length,0)
})
test('bad inputs, expired sign-ins and nonstandard feedback are rejected',async t=>{
  const {post,mock}=await setup(t)
  for(const data of [{...task,prompt:' '},{...task,prompt:'x'.repeat(16001)},{...task,minTier:'invented'},{op:'rate',learn:true,category:'raw user text',tier:'quick',outcome:'positive'},{op:'reset',profiles:{}}]){
    assert.equal((await post(data)).status,400)
  }
  mock.version++
  assert.equal((await post({op:'stats'})).status,400)
  assert.equal(mock.calls.length,0)
})
test('Claude stream only exposes final answer and recognized utilization, no private metadata',()=>{
  const info={rateLimitType:'seven_day',utilization:.726,resetsAt:2000000000}
  const args=argumentsFor('claude','sonnet','medium')
  assert.ok(args.includes('stream-json')&&args.includes('--verbose'))
  const out=[{type:'system',session_id:'private'},{type:'rate_limit_event',rate_limit_info:info},{type:'assistant',message:'intermediate'},{type:'result',subtype:'success',result:'OK',usage:{input_tokens:12,output_tokens:2},modelUsage:{sonnet:{}}}].map(x=>JSON.stringify(x)).join('\n')
  const result=parseReply('claude',{out,code:0,err:''})
  assert.deepEqual(result.windows,[{minutes:10080,used:72.6,reset:2000000000}])
  assert.equal(result.answer,'OK')
  assert.equal(result.stats.input,12)
  assert.doesNotMatch(JSON.stringify(result),/private|intermediate/)
  assert.equal(claudeLimit({...info,utilization:75}),null)
  assert.equal(claudeLimit({...info,rateLimitType:'seven_day_opus'}),null)
  assert.equal(claudeLimit({...info,rateLimitType:'five_hour',utilization:0}).used,0)
})
