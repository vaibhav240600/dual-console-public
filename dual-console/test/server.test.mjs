import {tempDir} from './temp-dir.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {start,makePrompt} from '../server.mjs'
import {envFor,argumentsFor,parseReply,Providers,run} from '../providers.mjs'
import {Fake} from './fake.mjs'

async function fixture(t) {
  const mock=new Fake()
  const app=await start(mock)
  t.after(app.close)
  const {origin,hash}=new URL(app.url)
  const post=async (endpoint,data,extra={},signal)=>{
    const res=await fetch(origin+'/api/'+endpoint,{method:'POST',headers:{origin,'Content-Type':'application/json',authorization:'Bearer '+hash.slice(1),...extra},body:JSON.stringify(data),signal})
    return [res.status,await res.json()]
  }
  return {mock,origin,post}
}
const basic={provider:'codex',id:'default',stamp:'codexdefault1',model:'gpt-6.3-astra',effort:'medium',question:'Hello',kind:'answer'}
test('loopback API denies missing launch keys, cross-site origins, other hosts and non-JSON',async t=>{
  const {origin,post}=await fixture(t)
  for (const override of [{authorization:''},{origin:'https://other.test'},{'Content-Type':'text/plain'}])assert.equal((await post('ask',basic,override))[0],403)
  const req=(await import('node:http')).get
  const status=await new Promise((resolve,reject)=>req(origin,{headers:{host:'unrelated.invalid'}},r=>{r.resume();resolve(r.statusCode)}).on('error',reject))
  assert.equal(status,403)
  const page=await fetch(origin)
  assert.match(page.headers.get('content-security-policy'),/default-src 'none'/)
  assert.equal((await fetch(origin+'/providers.mjs')).status,404)
})
test('both answer separately and one editor receives only the two answers and question',async t=>{
  const {post,mock}=await fixture(t)
  const [a,b]=await Promise.all([post('ask',{...basic,history:[{q:'old',a:'secret'}]}),post('ask',{...basic,provider:'claude',model:'sonnet',stamp:'claudedefault1'})])
  assert.equal(a[0],200);assert.equal(b[0],200)
  assert.deepEqual(mock.calls.find(r=>r.k==='claude').data.previous,[])
  const answers={codex:a[1].answer,claude:b[1].answer}
  const combined=await post('ask',{...basic,kind:'combine',answers})
  assert.equal(combined[0],200)
  assert.deepEqual(mock.calls[2].data,{question:'Hello',...answers})
  assert.equal((await post('ask',{...basic,kind:'combine',answers:{codex:'a'}}))[0],400)
})
test('profile change before or during a call fails closed, no stale answers',async t=>{
  const {post,mock}=await fixture(t)
  assert.equal((await post('ask',{...basic,id:'123456789abcdef0'}))[0],400)
  assert.equal(mock.calls.length,0)
  const [code,res]=await post('ask',{...basic,question:'change'})
  assert.equal(code,400);assert.match(res.error,/Account changed/);assert.equal(res.answer,undefined)
})
test('one job per profile, cancel a waiting job and retry',async t=>{
  const {post,mock}=await fixture(t)
  const controller=new AbortController()
  const first=post('ask',{...basic,question:'slow'},{},controller.signal).catch(e=>e)
  for(let i=0;i<40&&!mock.calls.length;i++)await delay(10)
  assert.match((await post('ask',basic))[1].error,/busy/)
  controller.abort();await first;await delay(80)
  assert.equal((await post('ask',basic))[0],200)
})
test('reject arbitrary model and profile arguments and overly long contexts',async t=>{
  const {post,mock}=await fixture(t)
  for(const k of [{provider:'x'},{id:'../escape'},{model:'--help'},{effort:'"/bad'},{history:Array(4).fill({q:'a',a:'b'})},{question:' '.repeat(4)}])
    assert.equal((await post('ask',{...basic,...k}))[0],400)
  assert.equal(mock.calls.length,0)
  assert.throws(()=>makePrompt({...basic,history:[{q:'1',a:'a'.repeat(24000)}]}))
})
test('isolated profile directories, no inherited endpoint, credential or code overrides',()=>{
  const tmp=tempDir('dual-account-test-')
  const p=new Providers(tmp)
  const c=p.add('claude','Studio'),d=p.add('codex','Studio')
  assert.notEqual(c.id,d.id);assert.equal(p.list('claude').length,2)
  assert.throws(()=>p.add('claude','../bad'))
  assert.throws(()=>p.add('claude','STUDIO'))
  for(const [k,id] of [['codex',d.id],['claude',c.id]]){
    const dir=p.profile(k,id).dir
    const poison={OPENAI_API_KEY:'secret',ANTHROPIC_BASE_URL:'secret',CODEX_HOME:'secret',CLAUDE_CODE_OAUTH_TOKEN:'secret',NODE_OPTIONS:'secret'}
    const env=envFor(k,dir,poison)
    assert(!Object.values(env).includes('secret'))
    assert.equal(env[k==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR'],dir)
    assert(dir.startsWith(tmp))
  }
})
test('CLI responses contain only the final message and never return raw diagnostics',()=>{
  const lines=[{type:'item.completed',item:{type:'agent_message',text:'progress'}},{type:'item.completed',item:{type:'agent_message',text:'final'}}]
  assert.equal(parseReply('codex',{code:0,out:lines.map(x=>JSON.stringify(x)).join('\n')}).answer,'final')
  assert.equal(parseReply('claude',{code:0,out:'{"result":"ok","subtype":"success"}'}).answer,'ok')
  assert.throws(()=>parseReply('claude',{code:1,out:'{"is_error":true,"result":"secret"}',err:'secret'}),e=>!e.message.includes('secret'))
  assert(argumentsFor('codex','gpt-6.3-astra','medium').includes('--ephemeral'))
  assert(argumentsFor('claude','sonnet').includes('--no-session-persistence'))
})
test('process runner passes Unicode over stdin, limits floods and times out',async()=>{
  const echo=await run(process.execPath,['-e','process.stdin.pipe(process.stdout)'],{input:'हवा & <tag> 😀'})
  assert.equal(echo.out,'हवा & <tag> 😀')
  await assert.rejects(run(process.execPath,['-e','setTimeout(()=>{},10000)'],{ms:250}),/Timed out/)
  await assert.rejects(run(process.execPath,['-e','process.stdout.write("x".repeat(4100000))'],{ms:4000}),/exceeded/)
})

test('embed flag allows only VS Code ancestors and keeps API authorization',async t=>{
  for(const embed of [false,true]){
    const app=await start(new Fake(),0,{embed});t.after(app.close)
    const page=await fetch(app.url)
    const csp=page.headers.get('content-security-policy')
    assert.equal(page.headers.get('x-frame-options'),embed?null:'DENY')
    assert(csp.includes(embed?'frame-ancestors vscode-webview: vscode-file:':"frame-ancestors 'none'"))
    const blocked=await fetch(new URL('/api/list',app.url),{method:'POST'})
    assert.equal(blocked.status,403)
  }
})
test('history API enforces profile boundaries and fresh login checks',async t=>{
  const {post,mock}=await fixture(t)
  const profiles={}
  for(const k of ['codex','claude']){
    const [_,s]=await post('status',{provider:k,id:'default'})
    profiles[k]={id:'default',stamp:s.stamp}
  }
  const record={mode:'both',question:'private example',answers:{codex:'A',claude:'B'},meta:{},history:{}}
  const [ok,saved]=await post('history',{op:'save',profiles,record})
  assert.equal(ok,200)
  assert.equal((await post('history',{op:'list',profiles,search:'example'}))[1].length,1)
  const other={...profiles,codex:{id:'123456789abcdef0',stamp:'codex123456789abcdef01'}}
  assert.equal((await post('history',{op:'get',profiles:other,id:saved.id}))[0],400)
  assert.equal((await post('history',{op:'list',profiles:other,verify:true}))[1].length,0)
  const [code,r]=await post('history',{op:'get',profiles,id:saved.id})
  assert.equal(code,200);assert.equal(r.answers.claude,'B')
  mock.version++
  const [stale,res]=await post('history',{op:'get',profiles,id:saved.id})
  assert.equal(stale,400);assert.equal(res.question,undefined)
})
test('both CLIs accept only provider-specific model and effort choices',async t=>{
  const {post}=await fixture(t)
  const claude={...basic,provider:'claude',model:'fable',stamp:'claudedefault1'}
  assert.equal((await post('ask',{...claude,effort:'ultra'}))[0],400)
  assert.equal((await post('ask',{...claude,effort:'high'}))[0],200)
  assert.deepEqual(argumentsFor('claude','sonnet','medium').slice(1,5),['--model','sonnet','--effort','medium'])
  assert(!argumentsFor('claude','haiku','default').includes('--effort'))
  const r=parseReply('codex',{code:0,out:'{"type":"item.completed","item":{"type":"agent_message","text":"yes"}}\n{"type":"turn.completed","usage":{"input_tokens":20,"output_tokens":5,"cached_input_tokens":8}}'})
  assert.deepEqual(r.stats,{input:20,output:5,cached:8})
})
