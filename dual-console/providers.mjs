import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {createHmac, createHash, randomBytes, randomUUID} from 'node:crypto'
import {codexLimits, tokenStats, claudeLimits} from './usage.mjs'
export const IMAGE_TYPES={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'}

export const ids = ['codex','claude']
export const defaults = {
  codex: ['gpt-6.3-astra','gpt-6.2-sol','gpt-6-luna','gpt-6.1-terra','gpt-6.2-astra','gpt-6.1-sol','gpt-6-sol','gpt-6-astra','gpt-5.6-luna'],
  claude: ['sonnet','opus','haiku','fable']
}
export class Notice extends Error {}
export function check(ok,msg) { if (!ok) throw new Notice(msg) }
export function validate(provider,id) {
  check(ids.includes(provider),'Unknown provider.')
  check(typeof id==='string' && /^(default|[a-f0-9]{16})$/.test(id),'Invalid profile.')
}
const home=os.homedir()
export const root=path.join(process.env.LOCALAPPDATA || path.join(home,'.local','share'),'DualConsole')
const salt=randomBytes(32)
const fingerprint=(...items)=>createHmac('sha256',salt).update(JSON.stringify(items)).digest('hex')
function entries(dir) { try { return fs.readdirSync(dir,{withFileTypes:true}) } catch { return [] } }
function locate(provider) {
  const extensions=path.join(home,'.vscode','extensions')
  const prefix=provider==='codex'?'openai.chatgpt-':'anthropic.claude-code-'
  const suffix=provider==='codex'?'bin/windows-x86_64/codex.exe':'resources/native-binary/claude.exe'
  const candidates=entries(extensions).filter(d=>d.isDirectory()&&d.name.startsWith(prefix))
    .map(d=>d.name).sort((a,b)=>b.localeCompare(a,'en',{numeric:true})).map(n=>path.join(extensions,n,suffix))
  candidates.push(path.join(home,'.local','bin',provider+'.exe'))
  return candidates.find(f=>fs.existsSync(f))
}
export function envFor(provider,dir,source=process.env) {
  const env={}
  for(const k of ['SystemRoot','WINDIR','ComSpec','Path','PATHEXT','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','ProgramFiles','ProgramFiles(x86)','ProgramData','CommonProgramFiles','USERNAME','USERDOMAIN','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','LANG','SystemDrive','HOMEDRIVE','HOMEPATH']) {
    if (source[k]) env[k]=source[k]
  }
  env.HOME=home
  if(provider==='codex') env.CODEX_HOME=dir
  else {
    if(path.resolve(dir)!==path.join(home,'.claude')) env.CLAUDE_CONFIG_DIR=dir
    env.CLAUDE_CODE_DISABLE_AUTO_MEMORY='1'
    env.DISABLE_AUTOUPDATER='1'
  }
  return env
}
function stop(p) {
  if (!p.pid || p.exitCode!==null || p.signalCode) return
  if(process.platform==='win32') {
    const killer=spawn(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'})
    killer.on('error',()=>p.kill())
    killer.on('close',()=>{if(p.exitCode===null) p.kill()})
  } else p.kill()
}
export function run(exe,args,{env,cwd,signal,input='',ms=180000,rpc=false}={}) {
  return new Promise((resolve,reject)=>{
    check(!signal?.aborted,'Stopped.')
    const child=spawn(exe,args,{env,cwd,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']})
    let out='',err='',fatal,done=false,budgetTimer
    const fail=msg=>{ if (done||fatal) return; fatal=new Notice(msg);stop(child) }
    const timer=setTimeout(()=>fail('Timed out. Check the connection or try a shorter question.'),ms)
    const abort=()=>fail('Stopped.')
    signal?.addEventListener('abort',abort,{once:true})
    child.stdin.on('error',()=>{})
    const send=x=>child.stdin.write(JSON.stringify(x)+'\n')
    child.stdout.setEncoding('utf8').on('data',text=>{
      if(fatal) return
      out+=text
      if(out.length>4_000_000) return fail('Provider output exceeded the limit.')
      if(rpc) {
        let i
        while((i=out.indexOf('\n'))>=0) {
          const line=out.slice(0,i);out=out.slice(i+1)
          let msg; try{msg=JSON.parse(line)}catch{continue}
          if(msg.id===1) {
            if(msg.error) return fail('Could not initialize Codex.')
            send({method:'initialized'})
            send({id:2,method:'account/read',params:{refreshToken:false}})
          }
          if(msg.id===2){
            if(msg.error) return fail('Could not check Codex sign-in.')
            rpc.account=msg.result?.account||null
            if(rpc.includeUsage && rpc.account?.email){
              send({id:3,method:'account/rateLimits/read',params:{}})
              budgetTimer=setTimeout(()=>child.stdin.end(),5000)
            } else child.stdin.end()
          }
          if(msg.id===3){
            clearTimeout(budgetTimer)
            if(!msg.error)rpc.limits=codexLimits(msg.result)
            if(!child.stdin.writableEnded) child.stdin.end()
          }
        }
      }
    })
    child.stderr.setEncoding('utf8').on('data',text=>{err=(err+text).slice(-4096)})
    child.on('error',()=>{fatal=new Notice('Could not launch the local CLI. Check your installation.')})
    child.once('close',code=>{
      done=true;clearTimeout(timer);clearTimeout(budgetTimer);signal?.removeEventListener('abort',abort)
      if(fatal) reject(fatal)
      else resolve({code,out,err})
    })
    if(rpc) send({id:1,method:'initialize',params:{clientInfo:{name:'dual_console',version:'1.0.0',title:'Dual Console'}}})
    else child.stdin.end(input)
  })
}
function providerError(text) {
  if(/no conversation found with session id|(?:session|thread|conversation) (?:not found|does not exist|has expired)|no rollout found for thread id/i.test(text))return 'Session not found.'
  if(/usage limit|hit your limit|rate.limit|quota|credit balance|out of credits|insufficient credits|weekly limit/i.test(text)) return 'Usage limit reached. Check your provider allowance.'
  if(/unauthori[zs]ed|not logged|sign in|log in|login required|authentication|invalid api key|token.*expired/i.test(text)) return 'Sign-in required. Check this profile in Accounts.'
  if(/model.*(not|unavailable|invalid|support)|does not support|invalid value.*effort/i.test(text)) return 'This model or effort is unavailable on your account. Choose another.'
  if(/network|connect|fetch failed|transport|timed out/i.test(text)) return 'Connection failed. Check your network and try again.'
  return 'The provider could not finish. Check sign-in, CLI version and model availability.'
}
const flags=['shell_tool','unified_exec','apps','memories','multi_agent','multi_agent_v2','plugins','hooks','browser_use','computer_use','image_generation']
const limits=flags.flatMap(f=>['-c','features.'+f+'=false'])
const base=['-c','project_doc_max_bytes=0','-c','web_search="disabled"',...limits]
const nativeInstruction='Answer directly in text for Dual Console. Give concise supporting reasons or caveats where useful. Do not reveal private reasoning, call tools, access files or take actions.'
const isSessionId=id=>typeof id==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)

export function argumentsFor(provider,model,effort,{persist=false,resume,memory=false,imagePaths=[],images=false}={}) {
  check(typeof persist==='boolean' && typeof memory==='boolean','Invalid session options.')
  check(resume==null || (persist && isSessionId(resume)),'Invalid native session. Start a new chat.')
  if(provider==='claude'){
    const session=persist
      ?[...(resume?['--resume',resume]:['--session-id',randomUUID()]),'--append-system-prompt',nativeInstruction,'--system-prompt-snapshot','off']
      :['--no-session-persistence']
    return ['-p','--model',model,...(effort==='default'?[]:['--effort',effort]),...session,'--safe-mode','--strict-mcp-config','--tools','','--disable-slash-commands','--permission-mode','dontAsk',...(images?['--input-format','stream-json']:[]),'--output-format','stream-json','--verbose']
  }
  const allowMemory=persist && memory
  const config=base.map(token=>allowMemory && token==='features.memories=false'?'features.memories=true':token)
  // Keep the text of a native chat on stdin. Policy is supplied separately.
  if(persist)config.push('-c','developer_instructions='+JSON.stringify(nativeInstruction),
    '-c','mcp_servers={}','-c','features.view_image=false','-c','features.external_agent_memory_import=false',
    '-c','memories.generate_memories='+allowMemory,'-c','memories.use_memories='+allowMemory)
  // --sandbox belongs to "exec", not its "resume" subcommand.
  // Resume inherits the original thread's subagent policy. The CLI rejects the fresh-run flag.
  return ['exec','--ignore-user-config',...(persist?(resume?[]:['--no-subagents']):['--ephemeral']),'--skip-git-repo-check','--sandbox','read-only',
    '--json','--model',model,...config,'-c','approval_policy="never"','-c','model_reasoning_effort="'+effort+'"','-c','service_tier="default"',
    ...(resume?['resume',resume]:[]),...imagePaths.flatMap(p=>['-i',p]),'-']
}
export function parseReply(provider,{code,out,err},{persist=false,expectedId}={}) {
  const limitsByWindow=new Map()
  let answer='',failure='',actual='',stats=null,nativeId
  if(provider==='claude') {
    let r
    for(const line of out.split('\n')){
      let event
      try{event=JSON.parse(line)}catch{continue}
      if(event?.type==='result'||(!event?.type&&event?.subtype))r=event
      if(event?.type==='rate_limit_event'){
        for(const row of claudeLimits(event.rate_limit_info??event.rateLimitInfo))limitsByWindow.set(row.minutes,row)
      }
    }
    if(!r || r.is_error || r.subtype!=='success') failure=r?.result||out
    else {answer=r.result;actual=Object.keys(r.modelUsage||{})[0]||'';stats=tokenStats(provider,r);nativeId=r.session_id}
  } else {
    for(const line of out.split('\n')){
      let e;try{e=JSON.parse(line)}catch{continue}
      if(e?.type==='thread.started')nativeId=e.thread_id
      if(e.type==='item.completed' && e.item?.type==='agent_message')answer=e.item.text
      if(e.type==='turn.failed')failure=e.error?.message||'failed'
      if(e.type==='turn.completed'&&e.usage){actual=e.model||'';stats=tokenStats(provider,e.usage)}
    }
  }
  if(code!==0 || failure || typeof answer!=='string' || !answer.trim())throw new Notice(providerError(failure+' '+err+' '+(provider==='codex'?out.slice(-1500):'')))
  check(answer.length<=64000,'Reply too long. Request a shorter answer.')
  if(persist)check(isSessionId(nativeId) && (!expectedId || nativeId.toLowerCase()===expectedId.toLowerCase()),
    'Could not verify the native session. Check provider history before trying again.')
  return {answer:answer.trim(),actual:/^[a-z0-9._-]{1,90}$/i.test(actual)?actual:'',stats,...(limitsByWindow.size?{windows:[...limitsByWindow.values()]}:{}),...(persist?{nativeId}:{})}
}
export class Providers {
  constructor(dir=root){
    this.dir=dir
    this.work=path.join(dir,'empty')
    this.chatFolder=path.resolve(dir,'chats')
    fs.mkdirSync(this.work,{recursive:true})
    this.bins=Object.fromEntries(ids.map(k=>[k,locate(k)]))
  }
  profile(provider,id) {
    validate(provider,id)
    if(id==='default') return {id,label:'Default',dir:path.join(home,provider==='codex'?'.codex':'.claude')}
    const dir=path.join(this.dir,'profiles',provider,id)
    check(fs.existsSync(path.join(dir,'name.txt')) && !fs.lstatSync(dir).isSymbolicLink(),'Unknown account profile.')
    return {id,label:fs.readFileSync(path.join(dir,'name.txt'),'utf8').slice(0,32),dir}
  }
  list(provider) {
    validate(provider,'default')
    const names=entries(path.join(this.dir,'profiles',provider)).filter(e=>e.isDirectory()&&/^[a-f0-9]{16}$/.test(e.name)&&fs.existsSync(path.join(e.parentPath,e.name,'name.txt'))).map(x=>x.name)
    return ['default',...names].map(id=>{const p=this.profile(provider,id);return {id,label:p.label}})
  }
  add(provider,label){
    validate(provider,'default')
    check(typeof label==='string' && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,31}$/u.test(label),'Use a short name with letters, spaces or numbers.')
    check(!this.list(provider).some(a=>a.label.toLowerCase()===label.toLowerCase()),'Choose a different account label.')
    const id=randomBytes(8).toString('hex'),dir=path.join(this.dir,'profiles',provider,id)
    fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(dir,'name.txt'),label,{flag:'wx'})
    return {id,label}
  }
  call(provider,id,args,{memory=false,...opts}={}) {
    const p=this.profile(provider,id)
    if(!this.bins[provider] || !fs.existsSync(this.bins[provider]))this.bins[provider]=locate(provider)
    const exe=this.bins[provider]
    check(exe,'Install the '+(provider==='codex'?'Codex':'Claude Code')+' VS Code extension first.')
    const env=envFor(provider,p.dir)
    // Respect provider defaults and managed policies. Never grant file tools for memory.
    if(provider==='claude' && memory)delete env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
    return run(exe,args,{env,cwd:this.work,...opts})
  }
  async status(provider,id,signal,includeUsage=false) {
    const {dir}=this.profile(provider,id)
    let email,plan,org,windows
    if(provider==='codex') {
      const rpc={includeUsage}
      const result=await this.call(provider,id,['app-server',...base,'-c','mcp_servers={}'],{rpc,signal,ms:20000})
      check(rpc.account!==undefined,providerError(result.err))
      email=rpc.account?.email;plan=rpc.account?.planType;org=rpc.account?.accountId
      windows=rpc.limits
    } else {
      const r=await this.call(provider,id,['auth','status','--json'],{signal,ms:20000})
      let a;try{a=JSON.parse(r.out)}catch{throw new Notice('Claude could not check your sign-in.')}
      if(a.loggedIn && a.authMethod==='claude.ai') {
        if(a.configDirectory)check(path.resolve(a.configDirectory).toLowerCase()===path.resolve(dir).toLowerCase(),'Claude selected an unexpected profile directory.')
        email=a.email;plan=a.subscriptionType;org=a.orgId
      }
    }
    const models=defaults[provider]
    if(!email) return {signed:false,models}
    const mask=email.split('@')[0].slice(0,2)+'•••@'+(email.split('@')[1]||'account')
    const status={signed:true,mask,plan,stamp:fingerprint(provider,id,email,org,plan),models,windows}
    // Stable storage partition, never serialized into the browser status payload.
    const scope=createHash('sha256').update(JSON.stringify([provider,id,email,org])).digest('hex')
    return Object.defineProperty(status,'partition',{value:scope})
  }
  async login(provider,id,signal) {
    check(id!=='default','Manage your default sign-in in the provider extension.')
    const args=provider==='codex'?['login']:['auth','login','--claudeai']
    const result=await this.call(provider,id,args,{signal,ms:240000})
    check(result.code===0, 'Sign-in did not finish. Retry and complete the browser authorization.')
    return this.status(provider,id,signal)
  }
  async nativeStatus(signal) {
    const tools=await Promise.all(ids.map(async provider=>{
      let version=''
      try{
        const result=await this.call(provider,'default',['--version'],{signal,ms:8000})
        if(result.code===0)version=result.out.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/)?.[0]||''
      }catch{}
      return [provider,{installed:!!this.bins[provider],version}]
    }))
    return {...Object.fromEntries(tools),folder:this.chatFolder}
  }
  async ask(provider,id,model,effort,prompt,signal,options={}) {
    // C19 (Claude): pasted images. Claude gets them inline over stream-json; Codex gets temporary files via -i.
    const images=Array.isArray(options.images)?options.images:[]
    const temp=[]
    try{
      if(images.length&&provider==='codex'){
        const folder=path.join(this.dir,'uploads');fs.mkdirSync(folder,{recursive:true})
        for(const img of images){const file=path.join(folder,randomUUID()+'.'+IMAGE_TYPES[img.type]);fs.writeFileSync(file,Buffer.from(img.data,'base64'),{flag:'wx'});temp.push(file)}
      }
      if(images.length&&provider==='claude')prompt=JSON.stringify({type:'user',message:{role:'user',content:[
        ...images.map(img=>({type:'image',source:{type:'base64',media_type:img.type,data:img.data}})),{type:'text',text:prompt}]}})+'\n'
      return await this.#ask(provider,id,model,effort,prompt,signal,{...options,imagePaths:temp,images:images.length>0})
    }finally{for(const f of temp)try{fs.unlinkSync(f)}catch{}}
  }
  async #ask(provider,id,model,effort,prompt,signal,options={}) {
    const args=argumentsFor(provider,model,effort,options)
    const persist=options.persist===true
    if(persist){
      fs.mkdirSync(this.chatFolder,{recursive:true})
      check(!fs.lstatSync(this.chatFolder).isSymbolicLink(),'Use a regular folder for native chats.')
    }
    const r=await this.call(provider,id,args,{input:prompt,signal,ms:900000,
      ...(persist?{cwd:this.chatFolder,memory:options.memory===true}:{})})
    const expectedId=options.resume || (persist && provider==='claude'?args[args.indexOf('--session-id')+1]:undefined)
    return parseReply(provider,r,{persist,expectedId})
  }
}
