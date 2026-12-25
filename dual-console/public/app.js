'use strict'
const $=sel=>document.querySelector(sel)
const all=sel=>[...document.querySelectorAll(sel)]
const ids=['codex','claude']
const names={codex:'Codex',claude:'Claude'}
const field=(k,sel)=>$('#'+k+' .'+sel)
const storeTab={getItem(key){try{return sessionStorage.getItem(key)}catch{return null}},setItem(key,value){try{sessionStorage.setItem(key,value)}catch{}}}
const token=location.hash.slice(1)||storeTab.getItem('ticket')
if(location.hash){storeTab.setItem('ticket',token);if(storeTab.getItem('ticket'))history.replaceState(null,'',location.pathname)}
const models={
  codex:['gpt-6.3-astra','gpt-6.2-sol','gpt-6-luna','gpt-6.1-terra','gpt-6.2-astra','gpt-6.1-sol','gpt-6-sol','gpt-6-astra','gpt-5.6-luna'],
  claude:['sonnet','opus','haiku','fable']
}
const modelName=s=>s.replace(/^gpt-/,'GPT-').replace(/-([a-z]+)$/,(_,t)=>' '+t[0].toUpperCase()+t.slice(1)).replace(/^[a-z]/,t=>t.toUpperCase())
const profiles={codex:'default',claude:'default'},account={},papers={},timers={}
for(const k of ids)profiles[k]=storeTab.getItem('selected-'+k)||'default'
let lastLinks={},memories={codex:[],claude:[]}
let mode='both',busy=null,loading=true,turn=null,accountsBusy=false
const targets=()=>mode==='both'?ids:[mode]
const remember=()=>$('#remember').checked
const auto=()=>mode==='both'&&$('#auto').checked
const available=()=>ids.every(k=>papers[k])
function tell(message=''){
  $('#notice').textContent=message
  $('#notice').hidden=!message
}
async function api(action,b={},signal) {
  const response=await fetch('/api/'+action,{method:'POST',signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(b)})
  const r=await response.json()
  if(!response.ok) throw new Error(r.error)
  return r
}
function options(select,values,initial){
  const old=initial||select.value
  select.replaceChildren(...values.map(([value,label])=>new Option(label,value)))
  if(values.some(x=>x[0]===old))select.value=old
}
function effortOptions() {
  const luna=field('codex','model').value.includes('luna')
  const opts=[['low','Light'],['medium','Medium'],['high','High'],['xhigh','Extra High'],['max','Max']]
  if(!luna)opts.push(['ultra','Ultra'])
  options($('#effort'),opts,luna?'high':'medium')
}
const attached=[]
let fileEpoch=0,readingFiles=0
function controls(){
  if(hostPending&&!busy&&!accountsBusy&&!loading&&!settingsPanel?.open)queueMicrotask(flushHostSettings)
  const active=!!busy
  $('#answers').classList.toggle('single',mode!=='both')
  for(const k of ids)$('#'+k).hidden=!targets().includes(k)
  $('#unified').hidden=mode!=='both'
  $('#autoLabel').hidden=mode!=='both'
  $('#preview').hidden=!remember()
  $('#prompt').placeholder=mode==='both'?'What would you like Claude and Codex to work through?':'Ask '+names[mode]+' a question…'
  $('#gateway').textContent=mode==='both'?'Open in Claude Code + Codex':mode==='claude'?'Open in Claude Code':'Open in Codex'
  $('#send').hidden=active;$('#stop').hidden=!active
  $('#send').disabled=loading||accountsBusy||readingFiles>0
  $('#attach').disabled=active||loading||accountsBusy
  $('#openAudit').disabled=$('#openCode').disabled=active||loading||accountsBusy
  $('#gateway').disabled=active||accountsBusy||loading
  $('#send').firstChild.nodeValue=mode==='both'?'Let’s go ':'Ask '+names[mode]+' '
  $('#merge').disabled=active||!available()||loading||accountsBusy
  $('#reuse').disabled=active
  $('#handoff').disabled=active||!ids.some(k=>papers[k])
  $('#prompt').readOnly=active
  $('#accounts').disabled=loading||accountsBusy
  for(const el of all('[data-mode],.settings select,#editor,#remember,#auto,.retry'))el.disabled=active||loading||accountsBusy
  for(const el of all('.profile'))el.disabled=loading||accountsBusy
  for(const el of all('#profiles select,#profiles input,#profiles button:not(.close)'))el.disabled=accountsBusy
  const count=targets().length+(auto()?2:0)+(mode==='both'?Object.keys(extraSelection().models).length:0)
  $('#calls').textContent=count+(count===1?' request':' requests')+(auto()?' (more if revised)':'')
  $('#note').textContent=remember()?'Follow-up on · View context for notes and sharing.':'Fresh context · No earlier messages sent.'
  updateFeatures(active);layoutChat();efficiencyControls();layoutExtras()
  if($('#saveLocal').checked&&prefs().native)$('#privacy').textContent='Saved locally and in CLI profiles'+(prefs().memory?' · Provider memory allowed':'')+' · Manage in Settings'
  $('#saveLocal').closest('label').title=$('#privacy').textContent
  $('#compactOptions').textContent='Options'+(remember()?' · Context':'')+(auto()?' · Auto':'')
  $('#compactOptions').title=$('#privacy').textContent
  window.paintBuild?.()
}
function state(k,label,kind=''){
  clearInterval(timers[k])
  const el=field(k,'state')
  el.dataset.kind=kind
  el.textContent=label
  if(kind==='busy'){
    const start=Date.now()
    timers[k]=setInterval(()=>{el.textContent=label+' · '+Math.floor((Date.now()-start)/1000)+'s'},1000)
  }
}
function resetPane(k) {
  delete papers[k]
  state(k,'Idle')
  const box=field(k,'result')
  box.hidden=k==='unified'
  box.className='result empty'
  box.textContent=k==='unified'?'':names[k]+'’s answer will appear here.'
  field(k,'actions').hidden=k==='unified'
  field(k,'meta').textContent=''
  field(k,'copy').hidden=true
  if(k!=='unified')field(k,'retry').hidden=true
}
function stop(){
  if(!busy)return
  busy.abort();busy=null;window.finishTier?.()
  for(const k of [...ids,'unified']){
    if(field(k,'state').dataset.kind==='busy')failure(k,'Stopped.','Stopped')
  }
  controls()
}
function clearAnswers(){
  stop();turn=null
  $('#questionBar').hidden=true
  $('#questionBar details').open=false
  $('#questionBar summary').textContent='Last question'
  $('#questionText').textContent=''
  for(const k of [...ids,'unified'])resetPane(k)
  tell();controls()
}
function fresh(reloadHistory=true){
  restoreVersion++;summaryRun?.abort()
  window.finishTier?.();lastLinks={}
  clearPrivateDrafts()
  discardRecommendation();discardScope();clearChat()
  clearAnswers()
  memories={codex:[],claude:[]}
  $('#trail').replaceChildren()
  $('#remember').checked=false
  $('#auto').checked=!!prefs().auto&&!efficient()
  $('#prompt').value=''
  if(reloadHistory)loadRail()
  controls()
}
function render(box,answer) {
  box.className='result';box.hidden=false;box.replaceChildren()
  const tick=String.fromCharCode(96)
  const inline=(target,text)=>{
    for(const s of text.replace(/^#{1,5} (.+)$/gm,'**$1**').split(/(\*\*[^*\n]{1,300}\*\*|\x60[^\x60\n]{1,300}\x60)/g)){
      if(s.length>2 && (s.startsWith('**')&&s.endsWith('**')||s.startsWith(tick)&&s.endsWith(tick))){
        const n=s[0]===tick?1:2,el=document.createElement(n===1?'code':'strong')
        el.textContent=s.slice(n,-n);target.append(el)
      } else target.append(document.createTextNode(s))
    }
  }
  answer.split(tick.repeat(3)).forEach((part,i)=>{
    if(i%2){const pre=document.createElement('pre');pre.textContent=part.replace(/^[\w+-]*\n/,'');box.append(pre);return}
    // C19 (Claude): paragraphs get a small gap instead of a full blank line.
    for(const para of part.split(/\n[ \t]*\n+/)){
      if(!para.trim())continue
      const p=document.createElement('div');p.className='para'
      inline(p,para.replace(/^\n+|\n+$/g,''));box.append(p)
    }
  })
}
function failure(k,error,label='Failed'){
  state(k,label,'error')
  const box=field(k,'result')
  box.hidden=false;box.className='result error';box.textContent=error
  field(k,'actions').hidden=false
  if(k!=='unified')field(k,'retry').hidden=false
}
function pushMemory(k,list,q,a){
  const next=[...list,{q,a}].slice(-6)
  while(next.reduce((n,t)=>n+t.q.length+t.a.length,0)>24000)next.shift()
  memories[k]=next
}
async function answer(k,session,combined=false){
  const key=combined?'unified':k
  const model=field(k,'model').value
  const effortField=k==='codex'?$('#effort'):$('#claudeEffort')
  const effort=effortField.value
  const payload={provider:k,id:profiles[k],model,effort,question:turn.question,stamp:account[k].stamp}
  if(!combined&&turn.persist&&remember()&&!turn.audit){
    Object.assign(payload,{continuity:true,profiles:profileSelection(),chatRoot:sessionId,retryId:turn.saved?.id})
  }
  if(!combined&&turn.audit)payload.sourceReview=mode==='both'?k:'solo'
  if(combined) Object.assign(payload,{kind:'combine',answers:{codex:papers.codex,claude:papers.claude},extras:turn.equal?turn.extras:undefined})
  else Object.assign(payload,{kind:'answer',history:turn.history[k],extras:turn.equal?undefined:turn.extras,
    files:turn.files?.length?turn.files.map(({name,type,data,text})=>({name,type,data,text})):undefined,
    saving:turn.persist&&$('#saveLocal').checked,native:!!prefs().native,memory:!!prefs().memory,
    peerMode:turn.equal,follow:remember(),ticket:turn.resume?.[k]?.ticket})
  if(payload.continuity&&sessionId)payload.history=[]
  else if(payload.history)payload.history=payload.history.slice(-3)
  resetPane(key);state(key,combined?'Writing Dual answer':'Working','busy')
  field(key,'result').hidden=false
  field(key,'result').textContent=combined?'Comparing the two replies…':'Waiting for '+names[k]+'…'
  field(key,'actions').hidden=false
  const label=names[k]+' · '+modelName(model)+' · '+effortField.selectedOptions[0].textContent+' · '+account[k].label
  const stat=startStat(k,model)
  field(key,'meta').textContent=label
  try{
    const r=await api('ask',payload,session.signal)
    if(session!==busy)return
    if(r.recovered)tell('Recovered this chat in a new '+names[k]+' session from saved history.')
    papers[key]=r.answer
    if(!combined){
      turn.links??={}
      if(r.link)lastLinks[k]=turn.links[k]=r.link
      else delete lastLinks[k]
    }
    if(!combined && !turn.audit && remember()) pushMemory(k,turn.history[k],turn.question,r.answer)
    state(key,'Ready','done');render(field(key,'result'),r.answer)
    field(key,'copy').hidden=false
    stat.tokens=r.stats
    recordUsage(k,r.windows)
    const elapsed=((performance.now()-stat.start)/1000).toFixed(1)
    const metrics=r.stats?' · '+r.stats.input.toLocaleString()+' in / '+r.stats.output.toLocaleString()+' out':''
    field(key,'meta').textContent=label+' · '+elapsed+'s'+metrics
    field(key,'meta').title=[r.actual,r.stats?.cached!=null?r.stats.cached.toLocaleString()+' cached input tokens':''].filter(Boolean).join(' · ')
  }catch(e){
    if(session!==busy)return
    if(e.message.startsWith('Account changed')) {
      fresh(false);tell('Sign-in changed. The conversation was cleared. Checking profiles…')
      await refresh();return
    }
    failure(key,e.message==='Failed to fetch'?'Local console disconnected. Check the launcher window.':e.message)
  }
}
// C18 (Claude): one agreed answer. Drafts come from the normal pair; the server runs merge, review and settle.
async function agree(session){
  resetPane('unified');state('unified','Agreeing','busy')
  field('unified','result').hidden=false
  field('unified','result').textContent='Claude and Codex are agreeing on one answer…'
  field('unified','actions').hidden=false
  const effort=k=>(k==='codex'?$('#effort'):$('#claudeEffort')).value
  const payload={question:turn.question,turn:turnCount++,merger:$('#editor').value,
    ids:{claude:profiles.claude,codex:profiles.codex},stamps:{claude:account.claude.stamp,codex:account.codex.stamp},
    models:{claude:field('claude','model').value,codex:field('codex','model').value},efforts:{claude:effort('claude'),codex:effort('codex')},
    drafts:{claude:papers.claude,codex:papers.codex}}
  const started=performance.now()
  try{
    const r=await api('agree',payload,session.signal)
    if(session!==busy)return
    for(const step of r.steps)for(const k of step.providers)startStat(k,payload.models[k])
    papers.unified=r.answer
    turn.agreed=true;turn.confirmed=r.status==='agreed';turn.showDrafts=false
    state('unified',r.status==='agreed'?'Agreed':'Dual','done');render(field('unified','result'),r.answer)
    field('unified','copy').hidden=false
    for(const k of ids)if(r.windows?.[k])recordUsage(k,r.windows[k])
    field('unified','meta').textContent=r.badge+' · '+r.requests+' requests · '+((performance.now()-started)/1000).toFixed(1)+'s'
    field('unified','meta').title=Object.entries(r.reviews||{}).map(([k,v])=>names[k]+': '+v.verdict+(v.changes?.length?' ('+v.changes.join('; ')+')':'')).join(' · ')
  }catch(e){
    if(session!==busy)return
    if(e.message.startsWith('Account changed')){fresh(false);tell('Sign-in changed. The conversation was cleared. Checking profiles…');await refresh();return}
    failure('unified',e.message==='Failed to fetch'?'Local console disconnected. Check the launcher window.':e.message)
  }
}
let turnCount=0
async function consultExtras(current,session){
  await Promise.all(Object.entries(current.requested).map(async ([id,model])=>{
    const stat=startStat(id,model)
    try{
      const r=await api('extras',{op:'ask',id,model,question:current.question,consent:true},session.signal)
      if(session!==busy)return
      current.extras[id]={answer:r.answer,actual:r.actual}
      stat.tokens=r.stats
      delete current.extraStates[id]
    }catch(e){if(session===busy)current.extraStates[id]=e.message}
    finally{if(session===busy)layoutExtras()}
  }))
}
async function submit(action='new',confirmed=false,routeChoice=null,textOnly=false,audit=null){
  if(busy||loading||accountsBusy)return
  if(action==='new'&&readingFiles)return tell('Wait for the files to finish loading.')
  if(action==='new'&&!confirmed&&!routeChoice&&interceptCommand())return
  if(action==='new'&&!textOnly&&!confirmed&&!routeChoice&&window.buildEnabled?.())return window.runBuild()
  if(action==='new'&&!textOnly&&!confirmed&&!routeChoice&&!attached.length&&needsProject($('#prompt').value))return chooseProject()
  if(action==='new'&&efficient()&&!routeChoice&&!audit){
    if(attached.length&&!$('#prompt').value.trim())$('#prompt').value='Please review the attached files.'
    return reviewRoute()
  }
  const list=action==='new'?targets():action==='merge'?[$('#editor').value]:[action]
  const missing=list.find(k=>!account[k]?.signed)
  if(missing){tell('Check the '+names[missing]+' sign-in under Accounts, or select the other model.');return}
  if(action==='new'){
    const draft=$('#prompt').value.trim()
    if(!draft&&!attached.length){tell('Type a question first.');$('#prompt').focus();return}
    const q=draft||'Please look at the attached file'+(attached.length>1?'s':'')+'.'
    if(q.length>16000){tell('Please shorten the prompt to 16,000 characters.');return}
    const extra=!audit&&mode==='both'?extraSelection():{models:{},equal:false}
    const key=JSON.stringify([q,attached.map(f=>f.name+':'+f.size),mode,extra,list.map(k=>[field(k,'model').value,k==='codex'?$('#effort').value:$('#claudeEffort').value]),remember()?memories:null])
    if(!confirmed&&recentSend?.key===key && Date.now()-recentSend.at<120000){
      $('#repeatWhy').textContent='You just sent the same prompt with the same context and models. Sending again uses '+$('#calls').textContent+'.'
      $('#repeat').showModal();return
    }
    recentSend={key,at:Date.now()}
    preserveRound();clearAnswers()
    if(!sessionTitle)sessionTitle=q.slice(0,90)
    turn={audit,files:audit?[{type:'text',name:'tracked-source.txt',text:audit.source}]:attached.splice(0),question:q,draft,route:routeChoice,resume:!audit&&remember()?{...lastLinks}:{},links:{},extras:{},equal:extra.equal,
      requested:{...extra.models},extraStates:Object.fromEntries(Object.keys(extra.models).map(id=>[id,'Working…'])),persist:!audit&&$('#saveLocal').checked,history:!audit&&remember()?Object.fromEntries(ids.map(k=>[k,list.includes(k)?memories[k]:[]])):{codex:[],claude:[]}}
    $('#prompt').value='';$('#prompt').style.height='';drawAttachments()
    $('#questionBar').hidden=false;focusTurn()
    $('#questionText').textContent=(audit?'Source audit · '+audit.revision+' · Excerpts only · History off\n':'')+q
    $('#questionBar summary').textContent='You  ·  '+q.slice(0,300);$('#questionBar summary').dataset.short='You  ·  '+q.slice(0,300)
  } else if(!turn)return
  if(action==='merge'&&!available())return
  tell()
  resetPane('unified')
  summaryRun?.abort()
  const session=busy=new AbortController()
  controls()
  try{
    if(action!=='merge'){
      const tasks=action==='new'?consultExtras(turn,session):null
      if(!turn.equal&&tasks)await tasks
      if(busy!==session)return
      await Promise.all([tasks,...list.map(k=>answer(k,session))])
    }
    if(busy===session && available() && action==='merge')await answer($('#editor').value,session,true)
    else if(busy===session && available() && auto())await agree(session)
    if(busy===session){await storeExchange();if(busy===session && papers.unified)showPane('unified');else if(busy===session && !papers.codex && papers.claude)showPane('claude')}
  }finally{
    if(busy===session){busy=null;if(action==='new')window.finishTier?.()}
    controls()
  }
}
function showStatus(k,s){
  const previous=account[k]
  const label=$('#profile-'+k).selectedOptions[0]?.textContent||'Default'
  if(previous?.stamp && previous.stamp!==s.stamp){$('#learn').checked=false;fresh(false);clearCounters();tell('The signed-in account changed. Previous messages cleared.')}
  account[k]={...s,label}
  recordUsage(k,s.signed?s.windows:[])
  const status=s.signed?s.mask+' · '+(s.plan||'connected'):s.problem||'Sign in required'
  field(k,'profile').textContent=label+' · '+(s.signed?s.mask:'Check account')+' ▾'
  $('#identity-'+k).textContent=status
  $('#login-'+k).hidden=profiles[k]==='default'
  $('#login-'+k).textContent=s.signed?'Sign in again':'Sign in'
}
async function status(k){
  const b={provider:k,id:profiles[k]}
  try{showStatus(k,await api('status',b))}
  catch(e){showStatus(k,{problem:e.message})}
}
async function refresh(){
  if(accountsBusy)return
  accountsBusy=true;controls()
  $('#accountMessage').textContent='Checking sign-ins…'
  try{
    const list=await api('list')
    for(const k of ids) {
      if(!list[k].some(row=>row.id===profiles[k])){
        profiles[k]='default';fresh();delete account[k]
      }
      options($('#profile-'+k),list[k].map(a=>[a.id,a.label]),profiles[k])
      profiles[k]=$('#profile-'+k).value
      storeTab.setItem('selected-'+k,profiles[k])
    }
    await Promise.all(ids.map(status))
    $('#accountMessage').textContent=''
    if(!ids.every(k=>account[k]?.signed))tell('One or more providers need attention. Open Accounts to check sign-ins.')
    else tell()
  }catch(e){tell(e.message);$('#accountMessage').textContent=e.message}
  finally{loading=false;accountsBusy=false;controls();loadRail()}
}
function rows(k){
  const row=document.createElement('div');row.className='accountrow'
  const title=document.createElement('h3');title.textContent=names[k]
  const line=document.createElement('div');line.className='accountline'
  const select=document.createElement('select');select.id='profile-'+k;select.setAttribute('aria-label',names[k]+' profile')
  const login=document.createElement('button');login.className='outline';login.id='login-'+k;login.textContent='Sign in';login.hidden=true
  line.append(select,login)
  const identity=document.createElement('small');identity.id='identity-'+k
  const create=document.createElement('div');create.className='accountline'
  const input=document.createElement('input');input.placeholder='New profile label';input.setAttribute('aria-label','New '+names[k]+' profile name');input.maxLength=32
  const add=document.createElement('button');add.className='outline';add.textContent='Add profile'
  create.append(input,add);row.append(title,line,identity,create);$('#profileRows').append(row)
  select.onchange=async()=>{
    let transfer
    if(prefs().carry&&($('#prompt').value||ids.some(p=>memories[p].length))&&confirm('Carry your draft and recent follow-up messages to the newly selected account? They may be sent with your next prompt.')){
      transfer={draft:$('#prompt').value,context:memories}
    }
    $('#learn').checked=false;fresh(false);clearCounters();profiles[k]=select.value;delete account[k]
    await refresh()
    if(transfer&&account[k]?.signed){
      memories=transfer.context;$('#prompt').value=transfer.draft;$('#remember').checked=ids.some(p=>memories[p].length)
      tell('Context transferred. Review it before sending.');controls()
    }
  }
  add.onclick=async()=>{
    if(accountsBusy)return
    accountsBusy=true;controls()
    try{
      const p=await api('add',{provider:k,id:'default',label:input.value.trim()})
      $('#learn').checked=false;fresh(false);clearCounters();profiles[k]=p.id;delete account[k];input.value=''
      accountsBusy=false;await refresh()
      $('#accountMessage').textContent='Profile created. Select Sign in to connect it.'
    }catch(e){$('#accountMessage').textContent=e.message}
    finally{accountsBusy=false;controls()}
  }
  login.onclick=async()=>{
    if(accountsBusy)return
    $('#learn').checked=false;fresh(false);clearCounters();accountsBusy=true;controls()
    $('#accountMessage').textContent='Complete sign-in in the provider browser window. Waiting up to 4 minutes…'
    try{const r=await api('login',{provider:k,id:profiles[k]});showStatus(k,r)
      if(r.signed&&ids.every(k=>account[k]?.signed))tell()
      $('#accountMessage').textContent=r.signed?'Connected.':'No active sign-in. Please refresh.'
    }catch(e){$('#accountMessage').textContent=e.message}
    finally{accountsBusy=false;controls();loadRail()}
  }
}
function showAccounts(){if(busy)stop();$('#profiles').showModal()}
for(const k of ids){
  rows(k)
  options(field(k,'model'),models[k].map(x=>[x,modelName(x)]))
  field(k,'profile').onclick=showAccounts
  field(k,'retry').onclick=()=>submit(k)
}
field('codex','model').onchange=effortOptions
effortOptions()
for(const k of [...ids,'unified']){
  const btn=field(k,'copy')
  btn.onclick=async()=>{
    try{await navigator.clipboard.writeText(papers[k]);btn.textContent='Copied';setTimeout(()=>btn.textContent='Copy',1400)}
    catch{const s=window.getSelection();s.selectAllChildren(field(k,'result'));tell('Reply selected. Press Ctrl+C to copy.')}
  }
}
all('[data-mode]').forEach(el=>el.onclick=()=>{
  if(busy||mode===el.dataset.mode)return
  preserveRound();changeMode(el.dataset.mode)
  clearAnswers()
})
$('#remember').onchange=()=>{
  if(!remember()){
    summaryRun?.abort()
    if(sessionId)archiveApi('bookmark',{workspace:workspaceKey(),id:null}).catch(()=>{})
    sessionId=undefined
    lastLinks={};memories={codex:[],claude:[]};$('#trail').replaceChildren()
    if(turn)turn.history={codex:[],claude:[]}
  }else if(turn){
    for(const k of ids)if(!turn?.audit&&papers[k])pushMemory(k,[],turn.question,papers[k])
  }
  controls()
}
$('#preview').onclick=()=>{
  $('#trail').textContent=(efficient()?ids:targets()).map(k=>names[k]+'\n'+(memories[k].map(t=>'You\n'+t.q+'\n\n'+names[k]+'\n'+t.a).join('\n\n')||'No previous messages.')).join('\n\n')
  $('#context').showModal()
  loadNotes()
}
$('#accounts').onclick=showAccounts
$('#reuse').onclick=()=>{
  if(!turn||busy)return
  $('#prompt').value=turn.draft||turn.question;$('#prompt').focus()
}
$('#handoff').onclick=async()=>{
  if(!turn||busy)return
  const parts=['Question\n'+turn.question]
  for(const k of [...ids,'unified'])if(papers[k])parts.push((names[k]||'Dual answer')+'\n'+papers[k])
  try{
    await navigator.clipboard.writeText(parts.join('\n\n'))
    $('#handoff').textContent='Copied'
    setTimeout(()=>$('#handoff').textContent='Copy exchange',1500)
  }catch{tell('Clipboard unavailable. Use the Copy button on a reply instead.')}
}
$('#refresh').onclick=refresh
all('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close())
$('#reset').onclick=()=>{window.freshBuild?.();archiveApi('bookmark',{workspace:workspaceKey(),id:null}).catch(()=>{});fresh();$('#remember').checked=!!prefs().follow;$('#auto').checked=!!prefs().auto&&!efficient();changeMode(prefs().mode||'both');controls();$('#prompt').focus()}
$('#compactOptions').onclick=()=>{
  const button=$('#compactOptions')
  button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')!=='true'))
}
$('#auto').onchange=controls
$('#stop').onclick=stop
$('#send').onclick=()=>submit()
$('#merge').onclick=()=>submit('merge')
// C20 (Claude): an expanded question shows its text once.
$('#questionBar details').addEventListener('toggle',e=>{const s=$('#questionBar summary');if(!s.dataset.short)return;s.textContent=e.target.open?'You':s.dataset.short})
$('#howTheyGot').onclick=()=>{if(!turn)return;turn.showDrafts=!turn.showDrafts;controls();if(turn.showDrafts){showPane('codex');$('#answers').scrollIntoView({behavior:'smooth',block:'nearest'})}else showPane('unified')}
$('#prompt').onkeydown=e=>{if(e.isComposing||e.defaultPrevented)return;if((e.ctrlKey||e.metaKey||(!e.shiftKey&&prefs().sendKey==='enter'))&&e.key==='Enter'){e.preventDefault();if(e.shiftKey&&mode==='both'&&!busy&&!efficient()){$('#auto').checked=true;controls()}submit()}}
let gatewayOrigin='',gatewayRequest
function clearPrivateDrafts(){
  fileEpoch++;readingFiles=0;attached.length=0;drawAttachments()
  $('#prompt').style.height=''
  window.resetBuild?.();window.resetSourceReview?.();if($('#chooseProject').open)$('#chooseProject').close()
  window.resetTeam?.();window.resetWorkbench?.();window.resetAgents?.();window.resetPair?.()
  clearTimeout(gatewayRequest);gatewayRequest=null
  for(const box of all('#localChat,#panelImport'))if(box.open)box.close()
  $('#privateDraft').value='';$('#privateAnswer').replaceChildren()
  for(const text of all('#panelImport textarea'))text.value=''
}
$('#gateway').onclick=()=>{
  if(!gatewayOrigin||gatewayRequest||busy)return
  if(readingFiles||attached.length)return tell('Official panel links support text only. Send files here or remove them first.')
  const text=$('#prompt').value
  if(!text.trim()||text.length>15000){tell('Enter a draft of up to 15,000 characters to open in the official panels.');return}
  const targets=mode==='both'?['claude','codex']:[mode]
  const where=targets.map(k=>k==='claude'?'Claude Code':'Codex').join(' and ')
  if(!confirm('Open this draft in '+where+'? The draft goes in a VS Code link. Review it in each panel before sending. Their own accounts and permissions apply.'))return
  tell('Opening '+where+'…')
  gatewayRequest=setTimeout(()=>{gatewayRequest=null;tell('No reply from VS Code. Check the panels before trying again.')},10000)
  window.parent.postMessage({type:'dual-console/gateway',targets,text},gatewayOrigin)
}
window.addEventListener('pagehide',fresh)
window.addEventListener('message',event=>{
  if(window.parent===window || event.source!==window.parent || !/^vscode-webview:\/\/[a-z0-9-]+$/i.test(event.origin))return
  const data=event.data
  if(data?.type==='dual-console/hello'){
    gatewayOrigin=event.origin
    $('#editorTools').hidden=false
    $('#gateway').hidden=false
    event.source.postMessage({type:'dual-console/ready'},event.origin)
    return
  }
  if(data?.type==='dual-console/workspace'&&gatewayOrigin===event.origin){
    window.receiveWorkspace?.(data)
    return
  }
  if(data?.type==='dual-console/workbench-result'&&gatewayOrigin===event.origin){
    window.workbenchResult?.(data.result)
    return
  }
  if(data?.type==='dual-console/settings'&&gatewayOrigin===event.origin){
    Promise.resolve(pendingPrefs).then(()=>receiveHostSettings(data))
    return
  }
  if(data?.type==='dual-console/gateway-result'&&gatewayRequest&&gatewayOrigin===event.origin){
    clearTimeout(gatewayRequest);gatewayRequest=null
    const status={opened:'opened',busy:'try again shortly',missing:'extension missing',failed:'could not open'}
    const report=ids.filter(k=>Object.hasOwn(status,data.results?.[k])).map(k=>names[k]+' '+status[data.results[k]])
    tell(report.join(' · ')+'. Review each panel before sending. Use /panels to bring replies back.')
    return
  }
  if(data?.type==='dual-console/command'){
    const id=data.command
    if(!['new','settings','history','usage','dual','claude','codex','export','help','palette','accounts'].includes(id))return
    const reply=ok=>event.source.postMessage({type:'dual-console/command-result',command:id,ok:!!ok},event.origin)
    Promise.resolve(pendingPrefs).then(()=>{
      const wasOpen=$('#commandConfirm').open
      const command=runCommand(id)
      // A discard dialog is an accepted command. Do not time out while the user decides.
      if(!wasOpen&&$('#commandConfirm').open)return true
      return command
    }).then(reply,()=>reply(false))
    return
  }
  if(data?.type==='dual-console/theme'){
    if(['light','dark','high-contrast-light','high-contrast'].includes(data.kind))activeTheme=data.kind.includes('light')?'light':'dark'
    if(!manualTheme && ['light','dark','high-contrast-light','high-contrast'].includes(data.kind))setTheme(!data.kind.includes('light'),false)
    return
  }
  if(data?.type!=='dual-console/prefill'||typeof data.text!=='string'||!data.text.trim())return
  if(busy){tell('Finish this request before inserting a selection.');return}
  const draft=[$('#prompt').value,data.text].filter(Boolean).join('\n\n')
  if(draft.length>16000){tell('That selection is too long for this draft. Select less text.');return}
  $('#prompt').value=draft;$('#prompt').focus();$('#prompt').dispatchEvent(new Event('input'))
  event.source.postMessage({type:'dual-console/prefilled'},event.origin)
})
window.addEventListener('pageshow',e=>{if(e.persisted){fresh();refresh()}})
Object.assign(names,window.extraNames||{agy:'Antigravity',copilot:'GitHub Copilot',deepseek:'DeepSeek'})
initChat()
initFeatures()
initEfficiency()
initCommands()
fresh()
pendingPrefs=initSettings().then(refresh).then(()=>{if(window.parent===window)restoreLast()})

// C19 (Claude): attachments by paste, drop or picker; textarea grows with its content.
const TEXT_EXT=/\.(txt|md|markdown|json|csv|tsv|log|xml|ya?ml|ini|toml|[cm]?js|tsx?|jsx|py|java|c|h|cpp|cs|go|rs|rb|php|sh|ps1|bat|sql|html?|css|srt|vtt)$/i
const IMAGE_MIME=['image/png','image/jpeg','image/webp','image/gif']
function drawAttachments(){
  const box=$('#attachments');box.replaceChildren();box.hidden=!attached.length
  attached.forEach((f,i)=>{
    const chip=node('span','chip')
    chip.append(node('span','chipName',(f.type==='text'?'📄 ':'🖼 ')+f.name+' · '+(f.size<1024?f.size+' B':Math.round(f.size/1024)+' KB')))
    const x=node('button','plain','×');x.title='Remove '+f.name;x.setAttribute('aria-label','Remove '+f.name)
    x.onclick=()=>{attached.splice(i,1);drawAttachments()};chip.append(x);box.append(chip)
  })
}
async function addFiles(list){
  if(busy||accountsBusy||loading)return tell('Wait until the chat is ready to attach files.')
  const epoch=fileEpoch
  readingFiles++;controls()
  try{
  for(const file of [...list]){
    if(epoch!==fileEpoch)return
    let next
    if(attached.length>=4){tell('Attach up to 4 files.');break}
    const name=(file.name||'pasted image.png').slice(0,120)
    if(IMAGE_MIME.includes(file.type)){
      if(file.size>5*1024*1024){tell(name+' is larger than 5 MB.');continue}
      const data=await new Promise((ok,bad)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]);r.onerror=r.onabort=bad;r.readAsDataURL(file)})
      next={name,type:file.type,size:file.size,data}
    } else if(TEXT_EXT.test(name)||file.type.startsWith('text/')){
      if(file.size>200000){tell(name+' is too large (200 KB at most).');continue}
      next={name,type:'text',size:file.size,text:await file.text()}
    } else tell(name+' is not a supported file. Use images (PNG, JPEG, WebP, GIF) or text and code files.')
    if(epoch!==fileEpoch)return
    if(!next)continue
    if(attached.length>=4){tell('Attach up to 4 files.');break}
    if([...attached,next].reduce((n,f)=>n+(f.text?.length||0),0)>200000){
      tell('Attached text exceeds 200,000 characters. Remove a file or shorten the text.');continue
    }
    attached.push(next)
  }
  }catch{if(epoch===fileEpoch)tell('Could not read the file. Try selecting it again.')}
  finally{if(epoch===fileEpoch){readingFiles--;drawAttachments();controls()}}
}
$('#attach').onclick=()=>$('#attachInput').click()
$('#attachInput').onchange=e=>{addFiles(e.target.files);e.target.value=''}
$('#prompt').addEventListener('paste',e=>{const files=[...(e.clipboardData?.files||[])];if(files.length&&!busy){e.preventDefault();addFiles(files)}})
const composeBox=$('#prompt').closest('.compose')
composeBox.addEventListener('dragover',e=>{if(e.dataTransfer?.types?.includes('Files')){e.preventDefault();composeBox.classList.add('dropping')}})
composeBox.addEventListener('dragleave',()=>composeBox.classList.remove('dropping'))
composeBox.addEventListener('drop',e=>{composeBox.classList.remove('dropping');if(e.dataTransfer?.files?.length){e.preventDefault();addFiles(e.dataTransfer.files)}})
const growPrompt=()=>{const t=$('#prompt');t.style.height='auto';t.style.height=Math.min(t.scrollHeight+2,window.innerWidth<700?150:220)+'px'}
$('#prompt').addEventListener('input',growPrompt)
