'use strict'
// Recommendations stay local until the user confirms a particular set of models.
const choices={
  quick:{codex:['gpt-6-luna','high'],claude:['haiku','default']},
  balanced:{codex:['gpt-6.3-astra','medium'],claude:['sonnet','medium']},
  deep:{codex:['gpt-6.3-astra','high'],claude:['opus','high']}
}
const efficient=()=>$('#efficient').checked
const learning=()=>$('#learn').checked&&$('#saveLocal').checked
const providerList=choice=>choice==='both'?ids:[choice]
const ratedScope=()=>Object.fromEntries(ids.map(k=>[k,{id:profiles[k],stamp:account[k]?.stamp}]))
const routing=(op,fields={})=>api('efficiency',{op,profiles:ratedScope(),learn:learning(),...fields})
let reviewing,decision,ratingsSeq=0,feedbackPending=false
function discardRecommendation(){
  reviewing=null;decision=null;ratingsSeq++
  for(const key of ['routeReview','ratings'])$('#'+key).close()
  for(const key of ['routeQuestions','routeStatus','routeModels','ratingStats','routeTrail div'])$('#'+key).replaceChildren()
}
function manualChoice(){
  $('#efficient').checked=false
  decision=null
  controls()
}
function efficiencyControls(){
  const off=busy||accountsBusy||loading
  $('#efficient').disabled=!!off
  $('#ratingsBtn').hidden=!efficient()
  $('#ratingsBtn').disabled=!!off
  $('#autoLabel').hidden=efficient()||mode!=='both'
  if(efficient()){
    $('#send').firstChild.nodeValue='Review '
    $('#calls').textContent='Local check · 0 requests'
    $('#prompt').placeholder='Describe your task to get a model recommendation…'
  }
  const r=turn?.route
  const feedback=!!r&&efficient()&&!off
  $('#feedback').hidden=!feedback
  if(!feedback)return
  const canRate=learning()&&ids.some(k=>papers[k])&&!r.rated&&r.learn
  $('#ratingText').textContent=r.rated?'Rating saved on this PC':canRate?'Did this answer your question?':'Efficiency · '+r.tier
  for(const b of all('[data-rating]')){b.hidden=!canRate;b.disabled=feedbackPending}
  $('#stronger').hidden=r.tier==='deep'
}
function selectedRoute(){
  return {category:reviewing.plan.category,mode:$('#routeProvider').value,tier:$('#routeTier').value,learn:learning()}
}
function paintRoute(){
  const r=selectedRoute(),providers=providerList(r.mode)
  const models=providers.map(k=>{
    const [model,effort]=choices[r.tier][k]
    return names[k]+' · '+modelName(model)+' · '+(effort==='default'?'Auto':effort[0].toUpperCase()+effort.slice(1))
  })
  if(r.mode==='both')for(const [key,model] of Object.entries(extraSelection().models))models.push(names[key]+' · '+model)
  $('#routeModels').textContent=models.join('\n')+'\n'+models.length+(models.length===1?' request':' requests')+' · No automatic merge'
  $('#routeSend').textContent=r.mode==='both'?'Let’s go':'Ask '+names[r.mode]
  $('#routeTrail').hidden=!remember()
  $('#routeTrail div').textContent=providers.map(k=>names[k]+'\n'+(memories[k].map(t=>'You\n'+t.q+'\n\n'+names[k]+'\n'+t.a).join('\n\n')||'No previous messages.')).join('\n\n')
}
async function reviewRoute(minTier){
  const prompt=$('#prompt').value.trim()
  if(!prompt){tell('Enter your question first.');$('#prompt').focus();return}
  if(busy||accountsBusy||loading||$('#routeReview').open)return
  const state=reviewing={prompt}
  $('#routeOptions').hidden=true
  $('#routeQuestions').replaceChildren()
  $('#routeStatus').textContent='Checking locally. No request has been sent to either provider.'
  $('#routeReview').showModal()
  try{
    const plan=await routing('plan',{prompt,minTier,lean:prefs().lean})
    if(reviewing!==state||!$('#routeReview').open)return
    state.plan=plan
    const optionsList=ids.filter(k=>account[k]?.signed).map(k=>[k,names[k]])
    if(optionsList.length===2)optionsList.unshift(['both','Dual Mode'])
    options($('#routeProvider'),optionsList,plan.mode)
    $('#routeTier').value=plan.tier
    $('#routeStatus').textContent=plan.reason
    for(const q of plan.questions){
      const label=node('label','',q)
      const input=document.createElement('input')
      input.placeholder='Optional · leave blank to skip';input.maxLength=500;input.autocomplete='off'
      label.append(input);$('#routeQuestions').append(label)
    }
    $('#routeTrail').open=false
    paintRoute()
    $('#routeOptions').hidden=false
  }catch(e){if(reviewing===state)$('#routeStatus').textContent=e.message}
}
function applyRoute(send){
  if(!reviewing?.plan||busy||loading||accountsBusy)return
  if($('#prompt').value.trim()!==reviewing.prompt){
    $('#routeReview').close();tell('Your draft changed. Review it again before sending.');return
  }
  const r=selectedRoute()
  const extra=all('#routeQuestions input').map((input,i)=>input.value.trim()?reviewing.plan.questions[i]+' '+input.value.trim():'').filter(Boolean)
  const q=[reviewing.prompt,...extra].join('\n\n')
  if(q.length>16000){
    $('#routeStatus').textContent='Please shorten your answers to fit the message limit.';return
  }
  $('#routeReview').close()
  $('#prompt').value=q
  if(!send){preserveRound();clearAnswers()}
  changeMode(r.mode)
  for(const k of providerList(r.mode)){
    const [model,effort]=choices[r.tier][k]
    field(k,'model').value=model
    if(k==='codex')effortOptions();else claudeOptions()
    $(k==='codex'?'#effort':'#claudeEffort').value=effort
  }
  $('#auto').checked=false
  if(!send){manualChoice();$('#prompt').focus();return}
  decision=r
  controls()
  submit('new',false,r)
}
async function loadRatings(){
  const seq=++ratingsSeq
  $('#ratingStats').textContent='Reading local counts…'
  $('#exportRatings').disabled=$('#resetRatings').disabled=true
  $('#resetRatings').textContent='Delete ratings'
  $('#ratingsInfo').textContent=$('#saveLocal').checked?'Only explicit ratings count. Provider models stay unchanged.':'Learning is paused while Save history is off.'
  $('#learn').disabled=!$('#saveLocal').checked
  try{
    const rows=await routing('stats')
    if(seq!==ratingsSeq)return
    $('#ratingStats').textContent=rows.map(r=>r.category+' · '+r.tier+'    '+r.positive+' helpful, '+r.negative+' unhelpful').join('\n')||'No ratings yet for these accounts.'
    $('#exportRatings').disabled=$('#resetRatings').disabled=!rows.length
    $('#exportRatings').onclick=()=>{
      const link=document.createElement('a')
      link.download='dual-console-ratings.json'
      link.href=URL.createObjectURL(new Blob([JSON.stringify(rows,null,2)],{type:'application/json'}))
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1500)
    }
  }catch(e){if(seq===ratingsSeq)$('#ratingStats').textContent=e.message}
}
function initEfficiency(){
  $('#efficient').onchange=()=>{decision=null;$('#auto').checked=false;controls()}
  $('#routeReview').addEventListener('close',()=>{
    if(!$('#routeReview').open){reviewing=null;$('#routeQuestions').replaceChildren();$('#routeTrail div').replaceChildren()}
  })
  $('#ratings').addEventListener('close',()=>{ratingsSeq++;$('#exportRatings').onclick=null;$('#ratingStats').replaceChildren()})
  $('#routeTier').onchange=$('#routeProvider').onchange=paintRoute
  $('#routeManual').onclick=()=>applyRoute(false)
  $('#routeSend').onclick=()=>applyRoute(true)
  $('#ratingsBtn').onclick=()=>{$('#ratings').showModal();loadRatings()}
  $('#learn').onchange=efficiencyControls
  $('#resetRatings').onclick=async()=>{
    const btn=$('#resetRatings')
    if(btn.textContent!=='Confirm deletion'){btn.textContent='Confirm deletion';return}
    btn.disabled=true
    const seq=ratingsSeq
    try{await routing('reset');if(seq===ratingsSeq)await loadRatings()}
    catch(e){if(seq===ratingsSeq){$('#ratingStats').textContent=e.message;btn.disabled=false}}
  }
  for(const b of all('[data-rating]'))b.onclick=async()=>{
    const r=turn?.route
    if(!r?.learn||!learning()||r.rated||feedbackPending)return
    feedbackPending=true;efficiencyControls()
    try{
      await routing('rate',{category:r.category,tier:r.tier,outcome:b.dataset.rating})
      r.rated=true
    }catch(e){if(turn?.route===r)tell(e.message)}
    finally{feedbackPending=false;efficiencyControls()}
  }
  $('#stronger').onclick=()=>{
    if(!turn?.route||busy)return
    if($('#prompt').value.trim()){tell('Clear or send your current draft first.');return}
    $('#reuse').click()
    reviewRoute(turn.route.tier==='quick'?'balanced':'deep')
  }
  for(const n of all('[data-mode],[data-preset],.settings select'))n.addEventListener(n.tagName==='SELECT'?'change':'click',manualChoice)
}
