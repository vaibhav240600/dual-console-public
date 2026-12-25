
'use strict'
let sessionId, railVersion=0, sessionTitle='', shown='codex'
const panes=['claude','unified','codex']
function node(tag,cls,txt){
  const n=document.createElement(tag);n.className=cls
  if(txt)n.textContent=txt
  return n
}
function pastRecord(r){
  if(!Object.keys(r.answers).length)return
  const part=node('section','oldRound')
  part.append(node('div','pastQuestion',r.question))
  const stack=node('div','oldPair')
  for(const k of panes)if(r.answers[k]){
    const card=node('div','oldAnswer '+k),text=node('div','result')
    const head=node('div','oldHead')
    const copy=node('button','plain','Copy')
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(r.answers[k]);copy.textContent='Copied';setTimeout(()=>copy.textContent='Copy',1200)}catch{tell('Select the answer and press Ctrl+C.')}}
    head.append(node('strong','',names[k]||'Dual answer'),copy)
    render(text,r.answers[k])
    card.append(head,text)
    if(r.meta?.[k])card.append(node('small','meta',r.meta[k]))
    stack.append(card)
  }
  for(const [id,extra] of Object.entries(r.extras||{})){
    const panel=node('details','oldAnswer')
    panel.append(node('summary','',names[id]+' · '+extra.actual))
    const body=node('div','result')
    render(body,extra.answer);panel.append(body);stack.append(panel)
  }
  part.append(stack);$('#pastTurns').append(part)
}
function preserveRound(){
  if(!turn)return
  const meta=Object.fromEntries(Object.keys(papers).map(k=>[k,field(k,'meta').textContent]))
  pastRecord({question:turn.question,answers:{...papers},meta,extras:turn.extras})
}
function clearChat(){
  sessionId=undefined;sessionTitle='';railVersion++;$('#recents').replaceChildren()
  $('#pastTurns').replaceChildren()
  $('#thread').scrollTop=0
  for(const b of all('#recents button'))b.classList.remove('current')
}
function showPane(k){
  shown=k
  $('#thread').dataset.focus=k
  for(const b of all('[data-response]'))b.setAttribute('aria-pressed',String(b.dataset.response===k))
}
// C18 (Claude): after an agreed answer, one output; the drafts fold away behind "How they got there".
function draftsView(){
  const agreed=!!turn?.agreed, open=agreed&&!!turn.showDrafts
  const answers=$('#answers'), unified=$('#unified')
  if(agreed&&unified.nextElementSibling!==answers)unified.after(answers)
  if(!agreed&&answers.nextElementSibling!==unified)unified.before(answers)
  answers.hidden=agreed&&!open
  const btn=$('#howTheyGot')
  btn.hidden=!agreed
  btn.textContent=open?'Hide how they got there':'How they got there'
  btn.setAttribute('aria-expanded',String(open))
  $('#unified h2').textContent=agreed&&turn.confirmed?'Agreed answer':'Dual answer'
  $('#unified .share').hidden=agreed
  $('#unified .head .right').hidden=agreed
}
function layoutChat(){
  const active=!!turn||!!$('#pastTurns').childElementCount
  $('#emptyChat h2').textContent=mode==='both'?'What’s on your mind?':'Ask '+names[mode]
  $('#emptyChat p').textContent=mode==='both'?'Ask once. Claude and Codex agree on one Dual answer.':'One model, one request. Choose Dual Mode for a second opinion.'
  $('#emptyChat').hidden=active
  $('#thread').classList.toggle('answered',!!turn)
  $('#paneSwitch').hidden=mode!=='both'||!turn||(!!turn?.agreed&&!turn.showDrafts)
  draftsView()
  $('h1').textContent=sessionTitle||'New chat'
  $('h1').title=$('h1').textContent
  $('#rail').querySelectorAll('button').forEach(b=>{b.disabled=!!busy||accountsBusy||loading})
  $('#newChat').disabled=false
  for(const n of all('.getStarted'))n.disabled=!!busy
}
function focusTurn(){
  const thread=$('#thread')
  showPane(mode==='codex'?'codex':'claude')
  requestAnimationFrame(()=>{
    if(!turn)return
    const pos=$('#questionBar').getBoundingClientRect().top-thread.getBoundingClientRect().top+thread.scrollTop
    thread.scrollTop=Math.max(0,pos-10)
  })
}
function freshClaudeLimits(){
  return claudeWindows.filter(w=>(!w.reset||w.reset*1000>Date.now())&&w.at+3600000>Date.now())
}
function recordUsage(k,windows){
  if(k==='codex')return usageUpdate(windows)
  claudeWindows=(windows||[]).map(row=>({...row,at:row.at||Date.now()}))
  ledger()
  if($('#meter').open)drawUsage()
}
function meterRows(k){
  const rows=k==='codex'?usageWindows.filter(w=>!w.reset||w.reset*1000>Date.now()):freshClaudeLimits()
  return [300,10080].map(minutes=>rows.find(w=>w.minutes===minutes)||{minutes,used:null})
}
function readingTime(row){
  return row.at?' · As of '+new Date(row.at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):''
}
setInterval(()=>{
  if(!document.hidden){ledger();if($('#meter').open)drawUsage()}
},30000)
function ledger(){
  const slot=$('#miniLimit');slot.replaceChildren()
  for(const k of ['claude','codex']){
    const rows=logRows.filter(item=>item.provider===k)
    const line=node('button','usageLine')
    const icon=field(k,'mark svg').cloneNode(true)
    icon.setAttribute('aria-hidden','true')
    line.append(icon,node('span','',names[k]),node('small','',rows.length+' sent'))
    line.onclick=()=>$('#usage').click()
    const tokens=rows.reduce((n,row)=>n+(row.tokens?.input||0)+(row.tokens?.output||0),0)
    line.title=tokens?tokens.toLocaleString()+' tokens reported in this tab':'Open usage details'
    slot.append(line)
    const windows=meterRows(k)
    for(const row of windows){
      const p=node('div','miniRow')
      const name=row.minutes===300?'5 hours':'Weekly'
      const label=names[k]+' '+name
      p.append(node('span','',name),node('b','',row.used===null?'No reading':Math.round(1000-row.used*10)/10+'% left'))
      p.title=label+readingTime(row)
      if(row.used===null){slot.append(p,node('div','missingMeter'));continue}
      const bar=node('progress','');bar.max=100;bar.value=100-row.used;bar.setAttribute('aria-label',label+' remaining allowance')
      bar.title=p.title
      bar.classList.toggle('over',row.used>=(window.consolePrefs?.threshold??80));slot.append(p,bar)
    }
    if(k==='claude'){
      const stamps=freshClaudeLimits().map(row=>row.at)
      slot.append(node('small','meterTime',stamps.length?'Last reply '+new Date(Math.max(...stamps)).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'Updates on Claude replies'))
    }
  }
}
function openChat(data){
  if(!data.length){tell('This chat is no longer available.');return}
  const last=data.at(-1)
  openRecord(last)
  sessionId=data[0].id;sessionTitle=data[0].title
  if($('#saveLocal').checked)archiveApi('bookmark',{workspace:workspaceKey(),id:sessionId}).catch(()=>{})
  for(const r of data.slice(0,-1))pastRecord(r)
  for(const k of ids)if(!last.answers[k])memories[k]=[]
  layoutChat();focusTurn();loadRail()
}
async function loadRail(){
  const tag=++railVersion
  const list=$('#recents')
  list.replaceChildren()
  if(accountsBusy||loading||!ids.some(k=>account[k]?.signed))return
  try{
    const history=await archiveApi('sessions')
    if(railVersion!==tag)return
    if(!history.length)list.append(node('p','noHistory','Saved chats appear here.'))
    let prev=''
    const day=new Date().toDateString()
    for(const item of history.slice(0,45)){
      const group=item.pinned?'Pinned':new Date(item.updated).toDateString()===day?'Today':'Earlier'
      if(group!==prev)list.append(node('div','railGroup',group))
      prev=group
      const b=node('button',sessionId===item.id?'current':'')
      b.title=item.title;b.disabled=!!busy
      const icon=$('#searchChats svg').cloneNode(false)
      icon.setAttribute('aria-hidden','true')
      const shape=document.createElementNS('http://www.w3.org/2000/svg','path')
      shape.setAttribute('d','M5 3h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2Z')
      icon.append(shape)
      b.append(icon,node('span','',item.title),node('small','',String(item.count)))
      b.onclick=async()=>{
        if(busy||accountsBusy)return
        b.disabled=true
        try{
          const data=await archiveApi('conversation',{id:item.id})
          if(tag===railVersion&&!busy&&!accountsBusy)openChat(data)
        }catch(e){tell(e.message)}
        finally{b.disabled=false}
      }
      list.append(b)
    }
  }catch{if(tag===railVersion)list.append(node('p','noHistory','Open History to refresh.'))}
}
function initChat(){
  const dock=$('#composeSlot')
  dock.append($('#notice'),$('.compose'),$('.subline'))
  const switcher=node('div','');switcher.id='paneSwitch';switcher.hidden=true
  for(const k of panes){
    const b=node('button','',names[k]||'Dual')
    b.dataset.response=k;b.onclick=()=>showPane(k)
    switcher.append(b)
  }
  $('#answers').before(switcher)
  $('#newChat').onclick=()=>$('#reset').click()
  $('#searchChats').onclick=()=>$('#historyBtn').click()
  $('#archive').addEventListener('close',loadRail)
  const responsive=matchMedia('(max-width: 960px)')
  function placeUsage(){
    $(responsive.matches?'.toolstrip':'#budgetSlot').append($('#usage'))
  }
  responsive.addEventListener('change',placeUsage);placeUsage()
  all('[data-idea]').forEach(b=>b.onclick=()=>{
    const key=b.dataset.idea
    if(!$('#prompt').value)$('#prompt').value={plan:'Help me make a practical plan for ',brainstorm:'Give me a few original ideas for ',weigh:'Compare these options and show the trade-offs: '}[key]
    $('#prompt').focus()
  })
  for(const k of panes){
    const icon=field(k,'mark svg').cloneNode(true)
    icon.setAttribute('aria-hidden','true')
    $('[data-response='+k+']').prepend(icon)
  }
  showPane('codex')
}
