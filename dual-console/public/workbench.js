'use strict'
;(()=>{
  const box=document.querySelector('#workbench')
  const field=id=>box.querySelector('#'+id)
  const folder=field('projectFolder'),output=field('gitOutput'),feedback=field('workStatus')
  const buttons=[...box.querySelectorAll('[data-tool],[data-git]')]
  let revision=0,available=[],hasGit=false,working=false,request
  function update(){
    for(const b of buttons)b.disabled=working||!folder.value.trim()||(b.dataset.tool?!available.includes(b.dataset.tool):!hasGit)
    field('browseProject').disabled=working
    field('insertGit').disabled=working||!output.textContent
  }
  function clear(){
    request?.abort();request=null
    revision++;working=false;output.textContent='';output.hidden=true;feedback.textContent='';update()
  }
  window.resetWorkbench=()=>{if(box.open)box.close();folder.value='';clear()}
  window.openWorkbench=async()=>{
    if(box.open)return true
    clear();box.showModal();folder.focus()
    const tag=revision
    feedback.textContent='Checking installed tools…'
    try{
      const r=await api('workbench',{op:'list'})
      if(!box.open)return false
      available=r.tools;hasGit=r.git
      for(const b of buttons)if(b.dataset.tool){
        const installed=available.includes(b.dataset.tool)
        b.title=installed?'Open in the selected folder':'Unavailable on this PC'
        if(b.dataset.tool==='wsl')b.hidden=!installed
      }
      if(tag===revision)feedback.textContent='Choose a trusted local project folder.'
      update()
    }catch{feedback.textContent='Restart Dual Console to load workspace tools.'}
    return true
  }
  document.querySelector('#toolsOpen').onclick=window.openWorkbench
  field('browseProject').onclick=async()=>{
    clear();const tag=revision;working=true;update()
    request=new AbortController()
    feedback.textContent='Choose a folder in the Windows dialog.'
    try{
      const result=await api('workbench',{op:'browse'},request.signal)
      if(tag!==revision)return
      if(result.folder)folder.value=result.folder
      feedback.textContent=''
    }catch(e){if(tag===revision)feedback.textContent=e.message}
    finally{if(tag===revision){working=false;update()}}
  }
  let hostResponse,hostTimer
  window.workbenchResult=result=>{
    clearTimeout(hostTimer)
    const labels={opened:'Opened in VS Code.',busy:'Wait a second and try again.',rejected:'VS Code could not verify this worktree.',failed:'VS Code could not open this view.','opened-view':'Source Control opened without the agent copy.'}
    hostResponse?.(labels[result]||'Check your VS Code window.')
    hostResponse=null
  }
  window.openHostTool=(action,cwd,respond)=>{
    if(!gatewayOrigin)return
    clearTimeout(hostTimer)
    hostResponse=respond
    hostTimer=setTimeout(()=>{hostResponse?.('Reload VS Code with Dual Console 0.3.2 or newer.');hostResponse=null},5000)
    window.parent.postMessage({type:'dual-console/workbench',action,...(cwd?{cwd}:{})},gatewayOrigin)
  }
  for(const [id,action] of [['hostTerminal','terminal'],['hostScm','scm']]){
    field(id).onclick=()=>{
      if(!gatewayOrigin)return
      window.openHostTool(action,null,text=>{feedback.textContent=text})
    }
  }
  field('pairLaunch').onclick=()=>{box.close();window.openPair()}
  field('agentLaunch').onclick=()=>{
    box.close();window.openAgents(folder.value)
  }
  folder.oninput=clear
  box.onclose=clear
  for(const button of buttons)button.onclick=async()=>{
    const action=button.dataset.tool||button.dataset.git,op=button.dataset.git?'git':'open'
    const dir=folder.value.trim().replace(/^"([^"]+)"$/,'$1')
    if(op==='open'&&!confirm('Open '+button.textContent+' in '+dir+'? Only use a project you trust. Native tools use their own accounts and permissions.'))return
    clear();const tag=revision;working=true;update()
    feedback.textContent=op==='git'?'Reading Git…':'Launching…'
    try{
      request=new AbortController()
      const result=await api('workbench',{op,action,folder:dir,confirm:op==='open'},request.signal)
      if(tag!==revision)return
      if(op==='git'){
        output.hidden=false;output.textContent=result.output
        feedback.textContent=button.textContent+' · '+result.folder
      }else feedback.textContent='Launch requested. Continue in the new window.'
    }catch(e){if(tag===revision)feedback.textContent=e.message}
    finally{if(tag===revision){working=false;update()}}
  }
  field('copyTask').onclick=async()=>{
    const draft=document.querySelector('#prompt').value
    if(!draft.trim()){feedback.textContent='Type your task in the chat box first.';return}
    try{
      await navigator.clipboard.writeText(draft)
      feedback.textContent='Draft text copied without attachments. Paste it at the Claude Code or Codex prompt after the agent opens.'
    }catch{feedback.textContent='Select and copy the draft in the chat box.'}
  }
  field('insertGit').onclick=()=>{
    const draft=document.querySelector('#prompt')
    if(busy||loading||accountsBusy||draft.readOnly){feedback.textContent='Wait until chat is ready.';return}
    const text=[draft.value,'Git output (reference material):\n'+output.textContent].filter(Boolean).join('\n\n')
    if(text.length>draft.maxLength){feedback.textContent='Select and copy a shorter excerpt.';return}
    draft.value=text;draft.dispatchEvent(new Event('input'));box.close();draft.focus()
  }
})()
