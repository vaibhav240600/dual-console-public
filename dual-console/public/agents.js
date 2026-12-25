'use strict'
;(()=>{
  const box=document.createElement('dialog')
  box.id='agents';box.setAttribute('aria-labelledby','agentHeading')
  box.innerHTML=`<div class="dialoghead"><h2 id="agentHeading">Agent session</h2><button id="agentClose" class="plain" aria-label="Close">×</button></div>
  <div class="aRow">
  <label>Agent<select id="agentProvider"><option value="claude">Claude Code</option><option value="codex">Codex</option></select></label>
  <label>Session<select id="agentList"><option value="">New session</option></select></label>
  <label>Minutes<select id="agentMinutes"><option>5</option><option selected>15</option><option>30</option><option>60</option></select></label></div>
  <label>Approvals<select id="agentPolicy"><option value="balanced">Balanced</option><option value="ask">Ask every time</option></select></label>
  <p id="agentModel"></p>
  <label>Trusted local Git repository<input id="agentFolder" placeholder="Paste your repository path" autocomplete="off"></label>
  <label>Task<textarea id="agentTask" rows="3" maxlength="12000" placeholder="Describe the change and how to check it."></textarea></label>
  <p id="agentIntro">Works from the committed version in a separate Git worktree. The selected provider may read project content. Shell commands can affect your PC beyond the worktree. Balanced allows ordinary edits in the copy. Ask every time also prompts for those edits. Both ask for commands and protected changes. Session details and patches are saved locally.</p>
  <div class="aRow"><button class="primary" id="agentRun">Start session</button><button class="outline" id="agentStop" hidden>Stop</button>
  <output id="agentStatus" role="status"></output></div>
  <section id="agentApproval" hidden><h3 id="agentTool"></h3><p id="agentCwd"></p><strong id="agentRisk"></strong><pre id="agentDetail"></pre>
    <div class="aRow"><button class="outline" id="agentDeny">Deny</button><button class="primary" id="agentAllow">Approve once</button></div></section>
  <pre hidden id="agentEvents"></pre>
  <section id="agentResult" hidden><p id="agentRevision"></p><pre id="agentAnswer"></pre>
    <div class="aRow" id="agentEditor" hidden><button class="outline" id="agentTerminal">Worktree terminal</button><button class="outline" id="agentScm">Worktree Source Control</button></div>
    <details><summary>Review changes</summary><pre id="agentPatch"></pre></details>
    <div class="aRow"><button class="primary" id="agentRecover">Recover for review</button><button class="outline" id="agentForget">Delete local record</button><button class="outline" id="agentExport">Export patch</button><button class="outline" id="agentDiscard">Discard</button><button class="primary" id="agentBranch">Keep local branch</button></div>
  </section>`
  document.body.append(box)
  const el=id=>box.querySelector('#agent'+id)
  let job=null,timer,epoch=0,locked=false,identity
  const running=()=>['running','waiting','stopping'].includes(job?.state)
  const status=text=>el('Status').textContent=text
  function selectIdentity(){
    const k=el('Provider').value
    return {provider:k,profileId:profiles[k],stamp:account[k]?.stamp}
  }
  const model=k=>({model:field(k,'model').value,effort:document.querySelector(k==='codex'?'#effort':'#claudeEffort').value})
  function paint(){
    const active=running(),review=job?.state==='review',card=job?.approval
    el('Run').hidden=!!job&&(!review||!job.canResume)
    el('Intro').hidden=active||!!job
    el('Run').textContent=review?'Continue session':'Start session'
    el('Stop').hidden=!active
    el('Provider').disabled=el('List').disabled=active||locked
    el('Folder').disabled=el('Minutes').disabled=!!job||locked
    el('Task').disabled=active||locked||!!job&&!review
    el('Approval').hidden=!card
    if(card&&el('Approval').dataset.id!==card.id){
      el('Approval').dataset.id=card.id
      el('Tool').textContent=names[job.provider]+' requests '+card.tool
      el('Cwd').textContent=card.cwd||job.folder
      el('Risk').textContent=card.risk.join(' · ')||'Check the whole request before approving.'
      el('Detail').textContent=card.detail
      el('Approval').scrollIntoView({block:'nearest'})
    }
    for(const key of ['Allow','Deny','Run','Discard','Branch'])el(key).disabled=locked
    const events=job?.events?.length?job.events.map(e=>e.type+' · '+e.text):job?.activity?.map(e=>e.kind)||[]
    const stream=el('Events')
    stream.hidden=!events.length
    if(stream.textContent!==events.join('\n')){
      const follow=stream.scrollHeight-stream.clientHeight-stream.scrollTop<24
      stream.textContent=events.join('\n')
      if(follow)stream.scrollTop=stream.scrollHeight
    }
    el('Result').hidden=!job||active
    el('Answer').textContent=job?.answer||''
    el('Patch').textContent=job?.patch||'No patch available.'
    el('Editor').hidden=!gatewayOrigin||!job?.worktree||!review
    el('Revision').textContent=job?.branch||job?.revision||''
    el('Discard').hidden=el('Branch').hidden=!review
    el('Export').hidden=!job?.patch
    el('Recover').hidden=job?.state!=='interrupted'||locked
    el('Forget').hidden=!job||active||review||locked||job.state==='interrupted'
    el('Policy').disabled=!!job||locked
    if(job)el('Policy').value=job.policy
    const m=job||model(el('Provider').value)
    el('Model').textContent=m.model+' · '+m.effort+' · Commands require approval'
  }
  function schedule(){
    clearTimeout(timer)
    if(running()&&box.open)timer=setTimeout(()=>send('poll'),1300)
  }
  async function send(op,params={}){
    if(locked&&op==='poll'){schedule();return}
    const tag=++epoch,openedAs=identity
    clearTimeout(timer)
    locked=op!=='poll'
    paint()
    try{
      const res=await api('agent',{...identity,op,id:job?.id,...params})
      if(tag!==epoch||!box.open){
        if(op==='start'||op==='continue')api('agent',{...openedAs,id:res.id,op:'stop'}).catch(()=>{})
        return
      }
      if(op==='forget'){
        el('Folder').value='';el('Task').value='';return load()
      }
      if(op==='list'){
        options(el('List'),[['','New session'],...res.map(row=>[row.id,row.state+' · '+new Date(row.updated).toLocaleString()])],'')
        status('Ready')
      }else{
        job=res
        if(['read','start','continue'].includes(op)){
          el('Folder').value=res.folder;el('Minutes').value=res.minutes
          el('Task').value=res.task
          if(![...el('List').options].some(o=>o.value===res.id))el('List').add(new Option('Current session',res.id))
          el('List').value=res.id
        }
        status(res.error||res.state+(running()?' · '+Math.max(0,Math.ceil((res.deadline-Date.now())/60000))+' min left':''))
      }
    }catch(e){if(tag===epoch)status(e.message)}
    finally{if(tag===epoch){locked=false;paint();schedule()}}
  }
  function load(){
    job=null;identity=selectIdentity();paint()
    options(el('List'),[['','New session']],'')
    if(!identity.stamp){status('Check your sign-in first.');return}
    status('Loading sessions…');return send('list')
  }
  el('Provider').onchange=()=>{el('Task').value='';load()}
  el('List').onchange=()=>{
    const id=el('List').value
    job=null;el('Task').value='';el('Folder').value=''
    if(id)send('read',{id});else{paint();status('Ready')}
  }
  el('Run').onclick=()=>{
    const task=el('Task').value.trim(),folder=el('Folder').value.trim().replace(/^"([^"]+)"$/,'$1')
    if(!folder||!task)return status('Enter a Git repository and a task.')
    if(!identity?.stamp)return status('Check the selected account sign-in.')
    if(!confirm('Send this task to '+names[identity.provider]+' and allow access to project content in '+folder+'? This uses your provider allowance.'))return
    send(job?'continue':'start',{task,folder,policy:el('Policy').value,minutes:Number(el('Minutes').value),...model(identity.provider),confirm:true,revision:job?.revision})
  }
  el('Terminal').onclick=()=>window.openHostTool('terminal',job.worktree,status)
  el('Scm').onclick=()=>window.openHostTool('scm',job.worktree,status)
  el('Stop').onclick=()=>send('stop')
  for(const key of ['Allow','Deny'])el(key).onclick=()=>{
    if(job?.approval&&!locked)send('decision',{approval:job.approval.id,allow:key==='Allow'})
  }
  for(const action of ['branch','discard'])el(action==='branch'?'Branch':'Discard').onclick=()=>{
    if(!confirm((action==='branch'?'Keep this revision on a separate local branch?':'Delete the agent worktree and its branch?')+' '+job.revision))return
    send('finish',{revision:job.revision,confirm:true,action})
  }
  el('Recover').onclick=()=>{
    if(confirm('Save changes left in this interrupted worktree as a local revision for review?'))send('recover',{confirm:true})
  }
  el('Forget').onclick=()=>{
    if(confirm('Delete this local session record and saved patch? Git branches and provider-native history will remain.'))send('forget',{confirm:true})
  }
  el('Export').onclick=()=>{
    const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([job.patch],{type:'text/plain'}))
    link.download='dual-'+job.id+'.patch';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),10000)
  }
  window.resetAgents=()=>{
    if(running())api('agent',{...identity,id:job.id,op:'stop'}).catch(()=>{})
    epoch++;clearTimeout(timer);job=null;locked=false
    if(box.open)box.close()
    for(const key of ['Folder','Task'])el(key).value=''
    for(const key of ['Tool','Cwd','Risk','Detail','Answer','Patch','Revision','Events','Status','List'])el(key).textContent=''
  }
  el('Close').onclick=()=>{
    if(running()&&!confirm('Stop this agent and close the session?'))return
    window.resetAgents()
  }
  box.oncancel=e=>{e.preventDefault();el('Close').click()}
  window.openAgents=(folder='')=>{
    if(busy||loading||accountsBusy)return false
    el('Folder').value=folder||document.querySelector('#projectFolder').value
    el('Minutes').value='15';el('Policy').value='balanced'
    el('Provider').value=mode==='codex'||!account.claude?.signed?'codex':'claude'
    el('Task').value=document.querySelector('#prompt').value
    box.showModal();load()
    return true
  }
})()
