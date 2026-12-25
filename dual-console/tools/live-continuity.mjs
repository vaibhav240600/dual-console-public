import {tempDir} from '../test/temp-dir.mjs'
// Opt-in. Four short requests through the signed-in native providers.
import {start} from '../server.mjs'
import {Providers} from '../providers.mjs'
import {randomBytes} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

const [phase,dir,marker]=process.argv.slice(2)
if(!phase){
  const root=tempDir('dual-continuity-')
  const marker=randomBytes(6).toString('hex')
  for(const step of ['save','resume'])execFileSync(process.execPath,[fileURLToPath(import.meta.url),step,root,marker],{stdio:'inherit',windowsHide:true,timeout:120000})
}else{
  const providers=new Providers(dir)
  if(phase==='resume'){
    const call=providers.call.bind(providers)
    providers.call=async(...args)=>{
      const r=await call(...args)
      if(args[0]==='codex'&&args[2].includes('resume')&&r.code!==0)
        console.log('Codex exit',r.code,r.err.split('\n').filter(l=>/error|unexpected|invalid|failed/i.test(l)).slice(-2).map(s=>s.slice(0,200)),r.out.split('\n').filter(l=>l.includes('"type":"error"')).at(-1)?.slice(0,200))
      return r
    }
  }
  const resumed=new Set()
  const ask=providers.ask.bind(providers)
  providers.ask=async(...args)=>{
    if(args[6]?.resume)resumed.add(args[0])
    return ask(...args)
  }
  const app=await start(providers)
  const {origin,hash}=new URL(app.url)
  const post=async(endpoint,data)=>{
    const response=await fetch(origin+'/api/'+endpoint,{method:'POST',headers:{origin,authorization:'Bearer '+hash.slice(1),'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(75000)})
    const body=await response.json()
    if(!response.ok)throw Error(body.error)
    return body
  }
  try{
    const models={claude:'haiku',codex:'gpt-6-luna'},profiles={},answers={},links={}
    for(const provider in models){
      const {signed,stamp}=await post('status',{provider,id:'default'})
      assert.ok(signed,provider+' sign-in required')
      profiles[provider]={id:'default',stamp}
    }
    const history=(op,data={})=>post('history',{op,profiles,workspace:'probe',verify:true,...data})
    const chatRoot=(await history('bookmark')).id
    assert.equal(!!chatRoot,phase==='resume')
    const question=phase==='save'?'Keep this project label for later: '+marker+'. Reply only OK.':'What was the project label from my first message? Reply with the exact label only.'
    await Promise.allSettled(Object.entries(models).filter(([k])=>!process.argv.includes('--codex-only')||k==='codex').map(async([provider,model])=>{
      const r=await post('ask',{...profiles[provider],provider,model,profiles,kind:'answer',question,chatRoot,native:true,saving:true,continuity:true,follow:true,effort:provider==='claude'?'default':'low'})
      if(phase==='resume'){
        assert.ok(resumed.has(provider)&&!r.recovered,'native resume missing')
        assert.ok(r.answer.includes(marker),'label missing')
      }
      assert.ok(r.link?.ticket,'native link missing')
      answers[provider]=r.answer
      links[provider]=r.link
      console.log(phase,provider,'passed')
    })).then(results=>{for(const item of results)if(item.status==='rejected')throw item.reason})
    if(phase==='save')await history('save',{continuity:true,follow:true,record:{mode:'both',question,answers,links}})
    else await history('deleteSession',{id:chatRoot})
  }finally{app.close()}
}
