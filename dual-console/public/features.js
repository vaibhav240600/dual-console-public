'use strict'
let sequence=0, recentSend=null, lastLimitCheck=0
let logRows=[], claudeWindows=[], usageWindows=[], pendingDelete=null, searchTimer
function changeMode(choice){
  mode=choice
  all('[data-mode]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.mode===choice)))
}
function claudeOptions(){
  const choices=[['default','Auto'],['low','Low'],['medium','Medium'],['high','High'],['xhigh','Extra High'],['max','Max']]
  const haiku=field('claude','model').value==='haiku'
  options($('#claudeEffort'),haiku?choices.slice(0,1):choices,haiku?'default':'medium')
}
function preset(which){
  const quick=which==='quick',deep=which==='deep'
  preserveRound()
  changeMode(quick?'codex':'both')
  field('codex','model').value=quick?'gpt-6-luna':'gpt-6.3-astra'
  effortOptions()
  $('#effort').value=deep||quick?'high':'medium'
  field('claude','model').value=deep?'opus':'sonnet'
  claudeOptions()
  $('#claudeEffort').value=deep?'high':'medium'
  $('#auto').checked=false
  clearAnswers()
  $('#prompt').focus()
}
let manualTheme=false
function setTheme(dark,manual=true){
  document.documentElement.dataset.theme=dark?'dark':'light'
  $('#theme').textContent=dark?'☀':'☾'
  $('#theme').setAttribute('aria-pressed',String(dark))
  $('#theme').title=dark?'Switch to light':'Switch to dark'
  $('#theme').setAttribute('aria-label',$('#theme').title)
  if(!manual)return
  manualTheme=true
  try{localStorage.setItem('theme',dark?'dark':'light')}catch{}
}
function usageUpdate(windows){
  usageWindows=windows||[];lastLimitCheck=Date.now()
  $('#quota').textContent='Usage'
  ledger();if($('#meter').open)drawUsage()
}
function drawUsage(){
  const holder=$('#windows')
  holder.replaceChildren()
  for(const k of ids){
    const windows=meterRows(k)
    const requestCount=logRows.filter(item=>item.provider===k).length
    holder.append(node('h3','',names[k]+' · '+requestCount+' sent in this tab'))
    for(const row of windows){
    const label=document.createElement('p'),bar=document.createElement('progress')
    const name=row.minutes===300?'5 hours':'Weekly'
    if(row.used===null){holder.append(node('p','',name+' · No reading'),node('div','missingMeter'));continue}
    label.textContent=name+' · '+row.used+'% used'+readingTime(row)+(row.reset?' · Resets '+new Date(1000*row.reset).toLocaleString([], {weekday:'short',hour:'numeric',minute:'2-digit'}):'')
    bar.value=row.used;bar.max=100;bar.setAttribute('aria-label',names[k]+' '+name+' used')
    bar.classList.toggle('over',row.used>=(window.consolePrefs?.threshold??80))
    holder.append(label,bar)
  }
  }
  $('#updated').textContent=lastLimitCheck?'Codex checked at '+new Date(lastLimitCheck).toLocaleTimeString():''
  const rows=$('#usageRows')
  rows.replaceChildren()
  const buckets=new Map()
  for(const item of logRows) {
    if(!buckets.has(item.model))buckets.set(item.model,{requests:0,input:0,output:0,reported:0})
    const stat=buckets.get(item.model);stat.requests++
    if(item.tokens){stat.input+=item.tokens.input;stat.output+=item.tokens.output;stat.reported++}
  }
  for(const [key,b] of buckets){
    const el=document.createElement('p')
    el.textContent=key+' · '+b.requests+' sent'+(b.reported?' · '+b.input.toLocaleString()+' in / '+b.output.toLocaleString()+' out':'')
    rows.append(el)
  }
  if(!logRows.length)rows.textContent='No requests yet.'
}
function startStat(k,model){
  const item={provider:k,model:names[k]+' · '+modelName(model),start:performance.now()}
  logRows.push(item);ledger();$('#counter').textContent=logRows.length+' sent'
  return item
}
function updateFeatures(active){
  for(const node of all('[data-preset],#saveLocal,#historyBtn,#recheck,.reuseAnswer'))node.disabled=active||loading||accountsBusy
  $('#privacy').textContent=$('#saveLocal').checked?'Saving on this PC · History is separate for each pair of accounts.':'History off · New replies stay in this tab. Provider retention still applies.'
  for(const k of [...ids,'unified'])field(k,'reuseAnswer').hidden=!papers[k]
}
function discardScope(){
  sequence++;pendingDelete=null;recentSend=null
  $('#savedChats').replaceChildren()
  $('#archiveLabel').textContent='';$('#archiveNote').textContent=''
  $('#find').value='';$('#repeat').close()
  $('#confirmDelete').close();$('#archive').close()
  clearTimeout(searchTimer)
}
function clearCounters(){
  resetExtras()
  logRows=[];claudeWindows=[];$('#counter').textContent='0 sent';usageUpdate([]);drawUsage()
}
let summaryRun,restoreVersion=0
const workspaceKey=()=>window.workspaceIdentity?.()||''
const profileSelection=()=>Object.fromEntries(ids.map(k=>[k,{id:profiles[k],stamp:account[k]?.stamp}]))
async function restoreLast(){
  const version=++restoreVersion,workspace=workspaceKey()
  if(!prefs().follow||!$('#saveLocal').checked||busy||turn||loading||accountsBusy||!ids.some(k=>account[k]?.signed))return
  try{
    const {id}=await archiveApi('bookmark',{workspace})
    if(!id)return
    const rows=await archiveApi('conversation',{id})
    if(version===restoreVersion&&!busy&&!turn&&!accountsBusy&&!$('#prompt').value&&workspace===workspaceKey()&&rows.length){
      openChat(rows);tell('Continued your saved chat. Start fresh to clear context.')
    }
  }catch{}
}
function summarizeChat(id,shared){
  summaryRun?.abort()
  const controller=summaryRun=new AbortController()
  for(const provider of shared?[$('#editor').value]:ids.filter(k=>account[k]?.signed&&papers[k])){
  const model=field(provider,'model').value
  api('history',{op:'summarize',id,profiles:profileSelection(),provider,model},controller.signal).then(r=>{
    if(r.used&&!controller.signal.aborted){startStat(provider,model).tokens=r.stats;if(r.windows)recordUsage(provider,r.windows)}
  }).catch(()=>{})
  }
}
function archiveApi(op,fields={}){
  const selection=Object.fromEntries(ids.map(k=>[k,{id:profiles[k],stamp:account[k]?.stamp}]))
  return api('history',{op,profiles:selection,...fields})
}
async function storeExchange(){
  const current=turn
  if(!current||!current.persist||!$('#saveLocal').checked||!ids.some(k=>papers[k]))return
  const meta=Object.fromEntries(Object.keys(papers).map(k=>[k,field(k,'meta').textContent]))
  const record={sessionId,links:current.links,extras:current.extras,equal:current.equal,question:current.question,answers:{...papers},meta,mode,...current.saved}
  try{
    const saved=await archiveApi('save',{record,continuity:true,follow:remember(),workspace:workspaceKey()})
    if(turn===current){current.saved={id:saved.id,updated:saved.updated};sessionId=saved.sessionId;loadRail();if(remember())summarizeChat(sessionId,saved.sharePeer)}
  }catch(e){if(turn===current)tell('Your answer is still here. History could not be saved. '+e.message)}
}
function exportRecord(records){
  if(!records.length)return
  const data=records[0],blocks=['# '+data.title]
  for(const r of records){
    blocks.push('## Question\n\n'+r.question)
    for(const [id,extra] of Object.entries(r.extras||{}))blocks.push('## '+names[id]+'\n\n'+extra.answer)
    for(const k of [...ids,'unified'])if(r.answers[k])blocks.push('## '+(names[k]||'Dual answer')+'\n\n'+(r.meta[k]||'')+'\n\n'+r.answers[k])
  }
  const url=URL.createObjectURL(new Blob([blocks.join('\n\n')],{type:'text/markdown;charset=utf-8'}))
  const link=document.createElement('a');link.href=url;link.download='dual-console-'+new Date(data.updated||Date.now()).toISOString().slice(0,10)+'-'+(data.id||'active').slice(0,6)+'.md'
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000)
}
function openRecord(r){
  fresh();changeMode(r.mode);lastLinks={...r.links}
  turn={question:r.question,links:r.links,extras:r.extras,equal:r.equal,history:r.history,saved:{id:r.id,updated:r.updated},persist:false}
  $('#questionBar').hidden=false;$('#questionText').textContent=r.question
  $('#questionBar summary').textContent='Saved  ·  '+r.title
  $('#remember').checked=true
  for(const k of [...ids,'unified']){
    if(!r.answers[k])continue
    papers[k]=r.answers[k]
    if(k!=='unified')pushMemory(k,r.history[k],r.question,r.answers[k])
    state(k,'Saved','done');render(field(k,'result'),r.answers[k])
    field(k,'meta').textContent=r.meta[k]||''
    field(k,'actions').hidden=false;field(k,'copy').hidden=false
  }
  controls();$('#prompt').focus()
}
function askDelete(id){
  pendingDelete=id||'all'
  $('#deleteInfo').textContent=id?'Remove this entire saved chat from this pair of accounts?':'Permanently remove all saved exchanges for this pair of accounts, including pinned entries?'
  $('#confirmDelete').showModal()
}
async function displayHistory(verify=false){
  const tag=++sequence
  $('#archiveNote').textContent='Loading…';$('#clearAll').disabled=true
  const list=$('#savedChats')
  list.replaceChildren()
  try{
    const results=await archiveApi('sessions',{search:$('#find').value,verify})
    if(tag!==sequence||!$('#archive').open)return
    $('#archiveNote').textContent=results.length?'':'No saved exchanges found.'
    $('#clearAll').disabled=!results.length
    for(const r of results){
      const row=document.createElement('div');row.className='entry'
      function action(text,fn){
        const el=document.createElement('button')
        el.textContent=text
        el.onclick=async()=>{
          el.disabled=true
          try{await fn()}catch(e){$('#archiveNote').textContent=e.message}
          finally{el.disabled=false}
        }
        row.append(el)
      }
      action((r.pinned?'★  ':'')+r.title,async()=>{
        const data=await archiveApi('conversation',{id:r.id})
        if(tag===sequence&&$('#archive').open)openChat(data)
      })
      const when=document.createElement('small');when.textContent=new Date(r.updated).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
      when.textContent+=' · '+r.count+(r.count===1?' turn':' turns')
      row.append(when)
      action(r.pinned?'Unpin':'Pin',async()=>{await archiveApi('pin',{id:r.id,pinned:!r.pinned});await displayHistory()})
      action('Export',async()=>{const data=await archiveApi('conversation',{id:r.id});if(tag===sequence&&$('#archive').open)exportRecord(data)})
      action('Delete',()=>askDelete(r.id))
      list.append(row)
    }
  }catch(e){if(tag===sequence)$('#archiveNote').textContent=e.message}
}
function initFeatures(){
  let preference
  try{preference=localStorage.getItem('theme')}catch{}
  setTheme(preference!=='light',!!preference)
  $('#theme').onclick=()=>setTheme(document.documentElement.dataset.theme!=='dark')
  all('[data-preset]').forEach(el=>el.onclick=()=>preset(el.dataset.preset))
  field('claude','model').onchange=claudeOptions;claudeOptions()
  for(const k of [...ids,'unified']){
    const button=document.createElement('button')
    button.className='plain reuseAnswer';button.textContent='Use as draft'
    button.onclick=()=>{
      const draft=[$('#prompt').value,papers[k]].filter(Boolean).join('\n\n')
      if(draft.length>16000){tell('The draft would exceed 16,000 characters. Copy just the relevant passage.');return}
      $('#prompt').value=draft;$('#prompt').focus()
      tell('Draft added. Review before sending. It will go to the selected providers.')
    }
    field(k,'actions').insertBefore(button,field(k,'copy'))
  }
  $('#usage').onclick=()=>{drawUsage();$('#meter').showModal()}
  $('#recheck').onclick=async()=>{await refresh();drawUsage()}
  $('#historyBtn').onclick=()=>{
    $('#archiveLabel').textContent=ids.map(k=>names[k]+' · '+(account[k]?.label||'Default')).join(' / ')+' · Stored locally as plaintext. Open a question to resume with context on.'
    $('#archive').showModal();displayHistory(true)
  }
  $('#archive').addEventListener('close',()=>{sequence++;clearTimeout(searchTimer);$('#savedChats').replaceChildren()})
  $('#find').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>displayHistory(),220)}
  $('#clearAll').onclick=()=>askDelete()
  $('#deleteNow').onclick=async()=>{
    const id=pendingDelete
    if(!id)return
    $('#deleteNow').disabled=true
    try{
      await archiveApi(id==='all'?'clear':'deleteSession',{id})
      if(id==='all'||sessionId===id){if(turn)turn.persist=false;sessionId=undefined}
      pendingDelete=null;$('#confirmDelete').close();await displayHistory()
    }catch(e){$('#deleteInfo').textContent=e.message}
    finally{$('#deleteNow').disabled=false}
  }
  $('#saveLocal').checked=storeTab.getItem('saveHistory')!=='off'
  $('#saveLocal').onchange=()=>{
    summaryRun?.abort()
    if(!$('#saveLocal').checked)archiveApi('bookmark',{workspace:workspaceKey(),id:null}).catch(()=>{})
    sessionId=undefined
    lastLinks={};const on=$('#saveLocal').checked
    storeTab.setItem('saveHistory',on?'on':'off')
    if(!on&&turn)turn.persist=false
    if(on){memories={codex:[],claude:[]};$('#remember').checked=false;$('#trail').replaceChildren();tell('History on for new prompts. Prior private context cleared.')}
    controls()
  }
  $('#again').onclick=()=>{$('#repeat').close();submit('new',true,efficient()?decision:null)}
  window.addEventListener('keydown',e=>{
    if(e.defaultPrevented||document.querySelector('dialog[open]'))return
    if(e.key==='Escape'&&busy)stop()
    if(e.altKey&&['1','2','3'].includes(e.key)){
      e.preventDefault();all('[data-mode]')[Number(e.key)-1].click()
    }
    if(e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==='h'){e.preventDefault();$('#historyBtn').click()}
  })
}
async function loadNotes(){
  const id=sessionId
  $('#chatNotes').hidden=true
  if(!id)return
  try{
    const r=await archiveApi('context',{id})
    if(sessionId!==id)return
    $('#chatNotes').hidden=false;$('#pinnedText').value=r.notes;$('#shareReplies').checked=r.sharePeer
    $('#summaryText').textContent=r.summary;$('#notesStatus').textContent=''
    for(const clean of [false,true])$(clean?'#cleanNative':'#saveNotes').onclick=async()=>{
      if(id!==sessionId)return
      const notes=$('#pinnedText').value,sharePeer=$('#shareReplies').checked
      if(notes.length>4000){$('#notesStatus').textContent='Shorten notes to 4,000 characters or fewer.';return}
      try{
        await archiveApi('notes',{id,notes,sharePeer,clean})
        if(id!==sessionId)return
        lastLinks={};$('#notesStatus').textContent='Saved.'
        if(clean||!sharePeer)$('#summaryText').textContent=''
      }catch(e){$('#notesStatus').textContent=e.message}
    }
  }catch(e){tell(e.message)}
}
