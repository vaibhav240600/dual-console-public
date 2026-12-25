'use strict'
let activeTheme='dark',pendingPrefs,settingsPanel,settingsPage,settingsDraft
const defaultSections={general:'General',models:'Models',providers:'Providers',privacy:'History & memory',accounts:'Accounts',usage:'Usage & ratings',data:'Local data',about:'About'}
const prefApi=(op,fields={})=>api('settings',{op,...fields})
const prefs=()=>window.consolePrefs||{}
async function exportCurrentChat(){
  if(sessionId&&$('#saveLocal').checked){
    const data=await archiveApi('conversation',{id:sessionId})
    if(data.length){exportRecord(data);return true}
  }
  if(!turn||!Object.keys(papers).length){tell('Open a chat with an answer to export it.');return false}
  exportRecord([{title:sessionTitle||'Dual Console',question:turn.question,answers:papers,extras:turn.extras}])
  return true
}
const hostKeys={
  mode:['both','codex','claude'],theme:['system','dark','light'],motion:[true,false],
  sendKey:['ctrl','enter'],lean:['quality','balanced','saver'],editor:['codex','claude'],reactive:[true,false]
}
let hostRev=-1,hostValues={},browserPrefs={},hostPending=false
function splitHostValues(values){
  const valid={},rejected=[]
  for(const [k,v] of Object.entries(values)){
    if(Object.hasOwn(hostKeys,k)&&hostKeys[k].includes(v))valid[k]=v
    else rejected.push(k)
  }
  return {valid,rejected}
}
function flushHostSettings(){
  if(!hostPending||busy||accountsBusy||loading||settingsPanel?.open)return
  hostPending=false
  applyPreferences({...browserPrefs,...hostValues},prefs())
}
function receiveHostSettings(data){
  const {rev,values}=data
  if(!Number.isSafeInteger(rev)||rev<=hostRev||!values||typeof values!=='object'||Array.isArray(values))return
  hostRev=rev
  const {valid,rejected}=splitHostValues(values)
  // The host sends all explicit overrides. Removing a setting restores the browser default.
  hostValues=valid
  hostPending=true
  flushHostSettings()
  window.parent.postMessage({type:'dual-console/settings-applied',rev,accepted:Object.keys(valid),rejected},gatewayOrigin)
}
function applyPreferences(next,previous={}){
  window.consolePrefs=next
  const change=k=>previous[k]!==next[k]
  if(change('theme')){
    manualTheme=next.theme!=='system'
    setTheme(manualTheme?next.theme==='dark':activeTheme==='dark',false)
  }
  if(change('motion')&&($('#motion').getAttribute('aria-pressed')==='true')!==(next.motion&&!matchMedia('(prefers-reduced-motion: reduce)').matches))$('#motion').click()
  document.documentElement.dataset.reactive=next.reactive?'on':'off'
  if(change('mode')&&!turn)changeMode(next.mode)
  for(const k of ids){
    if(!change(k+'Model')&&!change(k+'Effort'))continue
    field(k,'model').value=next[k+'Model']
    if(k==='codex')effortOptions();else claudeOptions()
    const select=$(k==='codex'?'#effort':'#claudeEffort')
    if([...select.options].some(o=>o.value===next[k+'Effort']))select.value=next[k+'Effort']
  }
  if(change('editor'))$('#editor').value=next.editor
  if(change('efficiency'))$('#efficient').checked=next.efficiency
  if(change('auto')||efficient())$('#auto').checked=next.auto&&!efficient()
  if(change('save')){
    const saved=storeTab.getItem('saveHistory')
    const on=previous.save===undefined&&saved!=null?saved!=='off':next.save
    if(on!==$('#saveLocal').checked){$('#saveLocal').checked=on;$('#saveLocal').onchange()}
  }
  if(change('follow')&&$('#remember').checked!==next.follow){
    $('#remember').checked=next.follow;$('#remember').onchange()
  }
  if(change('memory')||change('native'))lastLinks={}
  controls();ledger()
}
function settingsLine(parent,key,label,values,hint){
  const line=node('label','prefLine')
  const text=node('span','',label)
  if(hint)text.append(node('small','',hint))
  let control
  if(values){
    control=node('select','')
    options(control,values.map(v=>Array.isArray(v)?v:[String(v),String(v)]),String(settingsDraft[key]))
    control.onchange=()=>{
      settingsDraft[key]=typeof settingsDraft[key]==='number'?Number(control.value):control.value
      if(['claudeModel','codexModel','profile'].includes(key))drawSettings()
    }
  }else{
    control=node('input','')
    control.type='checkbox';control.checked=settingsDraft[key]
    control.onchange=()=>{
      settingsDraft[key]=control.checked
      if(key==='save'||key==='native'){
        if(!control.checked)settingsDraft.memory=false
        drawSettings()
      }
      if(key==='efficiency'){if(control.checked)settingsDraft.auto=false;drawSettings()}
    }
  }
  control.id='pref-'+key
  control.setAttribute('aria-label',label)
  line.append(text,control);parent.append(line)
  return control
}
function toolsInto(box){
  box.textContent='Checking local tools…'
  prefApi('tools').then(s=>{
    const report=['Dual Console '+s.version]
    for(const k of ids)report.push(names[k]+'  ·  '+(s[k]?.version||'Unavailable'))
    report.push('Data folder  ·  '+s.dir)
    if(s.folder)report.push('Chat folder  ·  '+s.folder)
    box.textContent=report.join('\n')
  }).catch(e=>{box.textContent=e.message})
}
// C16 (Claude): team profile and local model power. The flow mirrors TOY_STORY in router.mjs.
const toyStoryFlow=['You set the task and your expectations','Claude designs the system; Codex recommends and takes the backend',
  'Antigravity breaks the agreed work into jobs for the workers','Choose Copilot or a local model and approve the handoff',
  'Request a review from both leads when needed','You approve the final result before anything changes']
const toyStoryRoles=[['Claude','System design and frontend; reviews everything below'],['Codex','Backend and recommendations to Claude; reviews everything below'],
  ['Antigravity','Manager: breaks work down, research, test lists, docs; directs the workers'],
  ['GitHub Copilot','Worker: small focused code edits, git and pull request wording, quick reviews'],
  ['Local model','Worker on this PC: private notes, summaries, sorting, first drafts']]
function drawProfileAndLocal(box,line,note){
  box.append(node('h4','','Team profile'))
  line('profile','Profile',[['default','Dual (default)'],['toy-story','My Toy Story']],'Coding sessions use Claude and Codex by default. My Toy Story adds delegation in Coding session for helpers enabled here. Normal chats use your selected providers.')
  if(settingsDraft.profile==='toy-story'){
    const flow=node('ol','prefFlow')
    for(const step of toyStoryFlow)flow.append(node('li','',step))
    box.append(flow)
    const roles=node('ul','prefRoles')
    for(const [who,role] of toyStoryRoles){const li=node('li','');li.append(node('strong','',who+' · '),document.createTextNode(role));roles.append(li)}
    box.append(roles)
    note('Helpers still need to be switched on above. You approve each step. Both leads can review the proposals on request. Antigravity sends prompts to Google, Copilot to GitHub, and the local model stays on this PC.')
  }
  box.append(node('h4','','Local models'))
  const status=node('p','prefNote','Checking Ollama…')
  const row=node('div','prefActions')
  const toggle=node('button','outline prefAction','…'),startup=node('button','outline prefAction','…')
  toggle.type=startup.type='button';toggle.disabled=startup.disabled=true
  row.append(toggle,startup);box.append(status,row)
  let current=null
  const show=s=>{
    if(!s.running)window.clearLocalHelper?.()
    current=s;toggle.disabled=startup.disabled=false
    if(!s.installed){status.textContent='Ollama is not installed. Install it from ollama.com to use local models.';toggle.hidden=startup.hidden=true;return}
    status.textContent=s.running?'Running on this PC'+(s.models.length?' · '+s.models.map(m=>m.name).join(', ')+' loaded · about '+(s.memoryMB/1024).toFixed(1)+' GB in use':' · no model loaded yet'):'Off · uses no memory until you turn it on'
    toggle.textContent=s.running?'Turn local models off':'Turn local models on'
    startup.textContent=s.startsWithWindows?'Stop starting with Windows':'Start with Windows'
  }
  const act=async(btn,fields,busy)=>{
    if(fields.op==='off'&&!confirm('Stop Ollama for this Windows account? This can interrupt other local sessions.'))return
    toggle.disabled=startup.disabled=true;const label=btn.textContent;btn.textContent=busy
    try{show(await api('local-power',fields))}catch(e){status.textContent=e.message;btn.textContent=label}
    finally{toggle.disabled=startup.disabled=false}
  }
  toggle.onclick=()=>act(toggle,{op:current?.running?'off':'on'},current?.running?'Turning off…':'Starting… (up to 20 s)')
  startup.onclick=()=>act(startup,{op:'startup',enabled:!current?.startsWithWindows},'Saving…')
  api('local-power',{op:'status'}).then(show,e=>{status.textContent=e.message})
  line('localThink','Think deeper (local models)',null,'Off: quick answers in seconds. On: the model reasons first, which can take minutes on this PC.')
}
function drawSettings(){
  const box=$('#prefBody')
  box.replaceChildren()
  const line=(...args)=>settingsLine(box,...args)
  const note=t=>box.append(node('p','prefNote',t))
  const button=(label,handler,id)=>{
    const btn=node('button','outline prefAction',label)
    btn.type='button'
    if(id)btn.id=id
    btn.onclick=async()=>{
      btn.disabled=true
      try{await handler(btn)}catch(e){$('#prefStatus').textContent=e.message}
      finally{btn.disabled=false}
    }
    box.append(btn);return btn
  }
  const launch=selector=>{settingsPanel.close();$(selector).click()}
  const d=settingsDraft
  for(const tab of all('[data-settings-page]'))tab.setAttribute('aria-pressed',String(tab.dataset.settingsPage===settingsPage))
  $('#prefStatus').textContent=''
  box.append(node('h3','',defaultSections[settingsPage]))
  if(settingsPage==='general'){
    line('mode','New chat mode',[['both','Dual Mode'],['codex','Codex'],['claude','Claude']])
    line('theme','Appearance',[['system','Follow VS Code'],['dark','Dark'],['light','Light']])
    line('motion','Live background',null,'Runs in dark mode and respects reduced motion.')
    line('reactive','Respond to typing',null,'Speed rises gently while you type. The animation reads no text.')
    line('sendKey','Send with',[['ctrl','Ctrl + Enter'],['enter','Enter']],'Shift + Enter always inserts a line break.')
  }else if(settingsPage==='models'){
    for(const k of ids){
      line(k+'Model',names[k]+' model',models[k].map(v=>[v,modelName(v)]))
      const list=k==='codex'?['low','medium','high','xhigh','max',...(d.codexModel.includes('luna')?[]:['ultra'])]:['default',...(d.claudeModel==='haiku'?[]:['low','medium','high','xhigh','max'])]
      if(!list.includes(d[k+'Effort']))d[k+'Effort']=list[0]
      line(k+'Effort',names[k]+' effort',list.map(v=>[v,v==='default'?'Auto':v==='xhigh'?'Extra high':v[0].toUpperCase()+v.slice(1)]))
    }
    line('efficiency','Efficiency by default',null,'Review a local recommendation before sending.')
    line('lean','Efficiency preference',[['quality','Quality first'],['balanced','Balanced'],['saver','Saver']],'Quality first favors a stronger answer when the choice is close.')
    line('editor','Dual answer editor',[['codex','Codex'],['claude','Claude']])
    line('auto','Agreed answer',null,'Dual mode gives one answer that Claude and Codex write and check together (about 2 extra requests). Disabled with Efficiency.').disabled=d.efficiency
    line('recheck','Recheck revisions',[['0','Off'],['1','1 round'],['2','2 rounds']],'After a revision, ask the reviewer again before calling it agreed (2 more requests per round).')
  }else if(settingsPage==='providers'){
    mountExtras(box)
    drawProfileAndLocal(box,line,note)
  }else if(settingsPage==='privacy'){
    line('follow','Follow-up by default',null,'Continue saved chats on restart. View context controls reply sharing and pinned requirements. Longer chats can use an extra summary request.')
    line('save','Save history by default',null,'Plaintext on this PC, grouped by the selected accounts.')
    line('native','Keep chats in Codex and Claude Code',null,'Saves new replies in each local CLI profile when Save history is on. Logins sharing a profile can see the same native files.').disabled=!d.save
    line('memory','Allow provider memory',null,'Lets a supported CLI use or create longer-term memories, even beyond this chat. Provider settings and permissions still apply.').disabled=!d.save||!d.native
    line('retention','Keep inactive chats',[['0','Indefinitely'],...['7','30','90','365'].map(v=>[v,v+' days'])],'Older unpinned chats are removed when you list history. Native copies are separate.')
    box.append(node('h4','','Protected project folders'))
    note('Terminal & Git and new agent sessions skip these folders. Changes apply immediately. Existing terminals and active sessions keep their current permissions.')
    const list=node('div','prefNote')
    const renderFolders=({folders})=>{
      list.replaceChildren()
      for(const folder of folders){
        const row=node('div','prefActions'),remove=node('button','outline','Remove')
        remove.type='button'
        remove.onclick=async()=>{
          if(!confirm('Remove protection for '+folder+'?'))return
          try{renderFolders(await api('workbench',{op:'unprotect',folder,confirm:true}))}
          catch(e){$('#prefStatus').textContent=e.message}
        }
        row.append(node('span','',folder),remove);list.append(row)
      }
    }
    list.style.overflowWrap='anywhere'
    box.append(list)
    api('workbench',{op:'protected'}).then(renderFolders,e=>{list.textContent=e.message})
    button('Protect a folder…',async()=>{
      const {folder}=await api('workbench',{op:'browse'})
      if(folder&&confirm('Protect '+folder+' from new workspace sessions?'))renderFolders(await api('workbench',{op:'protect',folder,confirm:true}))
    })
    if(turn?.links&&Object.keys(turn.links).length){
      box.append(node('h4','','Continue in a terminal'))
      note('Use the same CLI profile in the chat folder shown in About. Native sessions can include earlier context and contributor suggestions.')
      for(const k of ids){
        const id=turn.links[k]?.id
        if(!id||!/^[a-f0-9-]{36}$/i.test(id))continue
        const variable=k==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR'
        const custom=/^[a-f0-9]{16}$/.test(profiles[k])
        const command=k==='codex'?'codex resume '+id:'claude --resume '+id
        const cmd=['Push-Location "$env:LOCALAPPDATA\\DualConsole\\chats"',
          '$previous=$env:'+variable,
          'try {',
          custom?'  $env:'+variable+'="$env:LOCALAPPDATA\\DualConsole\\profiles\\'+k+'\\'+profiles[k]+'"':'  $env:'+variable+'=$null',
          '  '+command,'} finally {','  $env:'+variable+'=$previous','  Pop-Location','}'].join('\n')
        box.append(node('code','prefCode',cmd))
        button('Copy '+names[k]+' command',async b=>{await navigator.clipboard.writeText(cmd);b.textContent='Copied'})
      }
    }
    button('Manage history',()=>launch('#historyBtn'))
  }else if(settingsPage==='accounts'){
    for(const k of ids)note(names[k]+'  ·  '+(account[k]?.label||'Default')+'  ·  '+(account[k]?.mask||'Sign in required'))
    line('carry','Offer context transfer on switch',null,'Asks before carrying a draft and recent messages to a different account. Native sessions and ratings stay separate.')
    button('Manage profiles & sign in',()=>launch('#accounts'))
    button('Refresh sign-ins',async()=>{await refresh();drawSettings()})
  }else if(settingsPage==='usage'){
    line('threshold','Warn at usage',[60,70,80,90,95,100].map(v=>[String(v),v+'%']),'Highlights reported limits on the usage bars.')
    button('View usage',()=>launch('#usage'))
    button('Local ratings & learning',()=>launch('#ratingsBtn'))
    note('Learning uses explicit ratings. It pauses when Save history is off.')
  }else if(settingsPage==='data'){
    note('These actions apply to this pair of accounts. Native copies, credentials and files you exported are managed separately.')
    button('Open data folder',()=>prefApi('folder'))
    button('Export chats, settings & feedback',async()=>{
      const data=await prefApi('export',{profiles:ratedScope()})
      const link=node('a','');link.download='dual-console-export.json'
      link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1500)
    })
    button('Delete local chats & ratings',async()=>{
      if(!confirm('Delete saved dashboard chats, ratings and coding feedback for the selected accounts? This cannot be undone.'))return
      await prefApi('clear',{profiles:ratedScope(),confirm:'delete this pair'})
      fresh();settingsPanel.close();tell('Local chats and ratings for these accounts were deleted.')
    },'deletePair')
  }else{
    note('Dual Console runs locally. Provider requests go online only when you use the connected tools.')
    const report=node('div','prefCode')
    box.append(report);toolsInto(report)
    button('Check tools',()=>toolsInto(report))
  }
  box.scrollTop=0
}
function openSettings(section='general'){
  if(busy||accountsBusy||loading){tell('Wait for the current action to finish or stop it first.');return false}
  settingsPage=Object.hasOwn(defaultSections,section)?section:'general'
  settingsDraft={...prefs()}
  drawSettings()
  if(!settingsPanel.open)settingsPanel.showModal()
  return true
}
async function initSettings(){
  settingsPanel=node('dialog','')
  settingsPanel.id='preferences';settingsPanel.setAttribute('aria-label','Settings')
  settingsPanel.innerHTML='<div class="dialoghead"><h2>Settings</h2><button class="plain" id="closePrefs" aria-label="Close settings">×</button></div><div class="prefGrid"><nav id="prefTabs" aria-label="Settings pages"></nav><section id="prefBody"></section></div><div class="dialogfoot"><small id="prefStatus" role="status"></small><button id="cancelPrefs" class="outline">Cancel</button><button id="savePrefs" class="primary">Save settings</button></div>'
  document.body.append(settingsPanel)
  for(const [id,label] of Object.entries(defaultSections)){
    const tab=node('button','',label);tab.dataset.settingsPage=id
    tab.onclick=()=>{settingsPage=id;drawSettings()}
    $('#prefTabs').append(tab)
  }
  $('#closePrefs').onclick=$('#cancelPrefs').onclick=()=>settingsPanel.close()
  settingsPanel.onclose=()=>{if(!settingsPanel.open){$('#prefBody').replaceChildren();settingsDraft=null;flushHostSettings()}}
  $('#savePrefs').onclick=async()=>{
    const btn=$('#savePrefs')
    if(settingsDraft.retention&&settingsDraft.retention!==prefs().retention&&!confirm('Apply this retention period? Older unpinned chats will be deleted when history loads.'))return
    btn.disabled=true
    try{
      const changes=Object.fromEntries(Object.entries(settingsDraft).filter(([key,v])=>v!==prefs()[key]))
      const sync=hostRev>=0?splitHostValues(changes).valid:{}
      for(const key of Object.keys(sync))delete changes[key]
      browserPrefs=await prefApi('save',{changes})
      if(Object.keys(sync).length){
        Object.assign(hostValues,sync)
        window.parent.postMessage({type:'dual-console/settings-changed',values:sync},gatewayOrigin)
      }
      applyPreferences({...browserPrefs,...hostValues},prefs());settingsPanel.close();loadRail()
    }catch(e){$('#prefStatus').textContent=e.message}
    finally{btn.disabled=false}
  }
  try{browserPrefs=await prefApi('get');applyPreferences({...browserPrefs,...hostValues})}
  catch(e){tell(e.message)}
}
