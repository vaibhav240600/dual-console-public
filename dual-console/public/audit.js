'use strict'
;(()=>{
 const dialog=document.querySelector('#sourceReview')
 const el=id=>dialog.querySelector('#audit'+id)
 let run=null,snapshot=null
 const status=message=>el('Status').textContent=message
 function reset(){
   run?.abort();run=null;snapshot=null
   el('Sources').replaceChildren();el('Send').disabled=true;el('Scan').disabled=false
   status('')
 }
 function close(){
   reset()
   if(dialog.open)dialog.close()
   el('Folder').value='';el('Query').value=''
 }
 for(const id of ['pairFolder','agentFolder']){
   const input=document.getElementById(id),box=input.closest('dialog')
   const browse=node('button','outline','Browse for repository…')
   input.closest('label').after(browse)
   browse.onclick=async()=>{
     if(input.disabled)return
     const request=new AbortController(),before=input.value
     const cancel=()=>request.abort()
     box.addEventListener('close',cancel,{once:true})
     browse.disabled=true
     try{
       const r=await api('workbench',{op:'browse'},request.signal)
       if(!request.signal.aborted&&box.open&&!input.disabled&&input.value===before&&r.folder)input.value=r.folder
     }catch(e){if(!request.signal.aborted)tell(e.message)}
     finally{browse.disabled=false;box.removeEventListener('close',cancel)}
   }
 }
 window.resetSourceReview=close
 window.openAudit=()=>{
   if(busy||loading||accountsBusy)return false
   reset()
   el('Query').value=$('#prompt').value
   el('Folder').value=$('#projectFolder').value
   el('Send').textContent='Send selected excerpts to '+targets().map(k=>names[k]).join(' + ')
   el('Cost').textContent=(mode==='both'?(auto()?'4 or more requests':'2 requests'):'1 request')+' · New context · No helpers or dashboard history. Provider retention applies.'
   dialog.showModal()
   if(!el('Folder').value)el('Folder').focus()
   return true
 }
 window.needsProject=text=>/\b(audit|inspect|review|scan|debug|fix|change|edit|modify|refactor|implement|check|analy[sz]e|update|explore)\b/i.test(text)&&/\b(repo(?:sitory)?|codebase|front[- ]?end|back[- ]?end|workspace|source code|project files|my code|my project|this project|my app|this app|git diff|pull request)\b|\b[\w-]+\.(js|tsx?|py|jsx|mjs|cs|rs|cpp|java)\b/i.test(text)
 window.chooseProject=()=>$('#chooseProject').showModal()
 function code(){
   if(attached.length||readingFiles)return tell('Remove chat attachments before starting a project agent.')
   mode==='both'?openPair():openAgents()
 }
 $('#openAudit').onclick=()=>openAudit()
 $('#openCode').onclick=code
 $('#chooseAudit').onclick=()=>{$('#chooseProject').close();openAudit()}
 $('#chooseCode').onclick=()=>{$('#chooseProject').close();code()}
 $('#chooseText').onclick=()=>{$('#chooseProject').close();submit('new',false,null,true)}
 el('Close').onclick=close
 dialog.oncancel=e=>{e.preventDefault();close()}
 el('Folder').oninput=el('Query').oninput=reset
 el('Browse').onclick=async()=>{
   reset()
   const request=run=new AbortController()
   try{
     const r=await api('workbench',{op:'browse'},request.signal)
     if(run===request&&r.folder)el('Folder').value=r.folder
   }catch(e){if(run===request)status(e.message)}
 }
 el('Scan').onclick=async()=>{
   reset()
   const folder=el('Folder').value.trim().replace(/^"([^"]+)"$/g,'$1'),query=el('Query').value.trim()
   if(!folder||!query)return status('Choose a folder and enter your question.')
   const request=run=new AbortController()
   el('Scan').disabled=true;status('Reading tracked source locally…')
   try{
     const result=await api('source-audit',{folder,query},request.signal)
     if(run!==request)return
     snapshot={query,...result}
     status(result.revision+' · '+result.scanned+' of '+result.candidates+' candidate files scanned · '+result.excerpts.length+' excerpts. Check for sensitive information before sending.')
     for(const row of result.excerpts){
       const wrap=document.createElement('div'),input=document.createElement('input'),details=document.createElement('details')
       input.type='checkbox';input.checked=true;input.setAttribute('aria-label','Include '+row.path)
       details.append(node('summary','',row.path),node('pre','',row.text))
       wrap.append(input,details);el('Sources').append(wrap)
     }
     el('Send').disabled=false
   }catch(e){if(run===request)status(e.message)}
   finally{if(run===request)el('Scan').disabled=false}
 }
 el('Send').onclick=()=>{
   if(!snapshot||busy||loading||accountsBusy)return
   const selected=[...el('Sources').querySelectorAll('input')].flatMap((input,i)=>input.checked?[snapshot.excerpts[i]]:[])
   if(!selected.length)return status('Select at least one source excerpt.')
   if(attached.length)return status('Remove chat attachments before sending a separate project audit.')
   const missing=targets().find(k=>!account[k]?.signed)
   if(missing)return status('Sign in to '+names[missing]+' first.')
   const {query,revision}=snapshot
   const source=selected.map(row=>row.path+'\n'+row.text).join('\n\n')
   close()
   $('#prompt').value=query
   submit('new',true,null,true,{revision,source})
 }
})()

;(()=>{
 const log=$('#buildLog'),folder=$('#projectFolder'),button=$('#connectFolder')
 const resets=new Map()
 let keepSelection=false
 const resetKey=(spec,path)=>JSON.stringify([spec.provider,spec.profileId,spec.stamp,path.toLowerCase()])
 window.freshBuild=()=>{
   const path=folder.value.trim()
   keepSelection=true
   clear()
   if(!path)return
   for(const provider of ids){
     if(!account[provider]?.signed)continue
     const spec={provider,profileId:profiles[provider],stamp:account[provider].stamp}
     const key=resetKey(spec,path)
     const prior=resets.get(key)
     const pending=Promise.resolve(prior).then(()=>api('agent',{...spec,op:'resetBuild',folder:path})).then(()=>{
       if(resets.get(key)===pending)resets.delete(key)
       return true
     }).catch(()=>{
       if(resets.get(key)===pending&&account[provider]?.stamp===spec.stamp)
         tell('Could not save the fresh start for '+names[provider]+'. The next Build here will start clean. Retry Start Fresh before restarting.')
       return false
     })
     resets.set(key,pending)
   }
 }
 let enabled=false,manual=false,host='',epoch=0,connecting=false,context=[]
 const select=value=>{enabled=value;controls()}
 window.workspaceIdentity=()=>host
 window.buildEnabled=()=>enabled
 window.paintBuild=()=>{
   const path=folder.value.trim()
   button.textContent=connecting?'Connecting…':path?path.split(/[\\/]/).pop():'Connect folder'
   button.title=path||'Choose a trusted local folder'
   $('#detachFolder').hidden=!path
   for(const id of ['connectFolder','detachFolder','buildMode','plainChat'])$('#'+id).disabled=!!busy||connecting||loading||accountsBusy
   $('#plainChat').setAttribute('aria-pressed',String(!enabled))
   $('#buildMode').setAttribute('aria-pressed',String(enabled))
   $('#buildHint').hidden=!enabled
   if(enabled){
     $('#buildHint').textContent=(path||'New folder in Documents\\Dual Console Projects')+' · Direct edits · Review requests · Saved locally'
     $('#send').disabled||=connecting||!!attached.length
     $('#send').firstChild.nodeValue='Build '
     $('#prompt').placeholder='Describe the task for '+targets().map(k=>names[k]).join(' → ')
     $('#calls').textContent=mode==='both'?'Claude → Codex':names[mode]
     $('#note').textContent='Edits stay in the selected folder, including after Stop.'
     $('#attach').disabled=true
   }
 }
 const clear=()=>{context=[];log.replaceChildren();log.hidden=true}
 function apply(path,activate=true){
   if(path!==folder.value)clear()
   folder.value=path
   folder.dispatchEvent(new Event('input'))
   select(activate&&!!path)
 }
 async function connect(path,browse=false,activate=true){
   const tag=++epoch
   connecting=true;controls()
   try{
     if(browse)path=(await api('workbench',{op:'browse'})).folder
     if(!path||tag!==epoch)return
     const result=await api('workbench',{op:'connect',folder:path})
     if(tag===epoch){
       if(browse)manual=true
       apply(result.folder,activate)
     }
   }catch(e){if(tag===epoch){apply('');tell(e.message)}}
   finally{if(tag===epoch){connecting=false;controls()}}
 }
 window.receiveWorkspace=data=>{
   const path=data.trusted===true&&typeof data.folder==='string'?data.folder:''
   if(host===path){if(!path&&!manual)Promise.resolve(pendingPrefs).then(restoreLast);return}
   const priorHost=host
   host=path
   if(manual)return
   if(priorHost!==path&&(turn||sessionId||busy)){
     fresh(false)
     $('#remember').checked=!!prefs().follow
   }
   ++epoch;connecting=false;apply('')
   if(path)connect(path).then(()=>Promise.resolve(pendingPrefs).then(restoreLast))
 }
 window.resetBuild=()=>{
   const pinned=keepSelection&&(manual||(!host&&folder.value.trim()))
   const target=pinned?folder.value.trim():host
   keepSelection=false
   ++epoch;connecting=false;clear();manual=!!pinned;enabled=false
   const tag=epoch
   if(target)queueMicrotask(()=>{if(tag===epoch)connect(target,false,false)})
 }
 $('#chooseBuild').onclick=()=>{$('#chooseProject').close();select(true);$('#prompt').focus()}
 $('#plainChat').onclick=()=>select(false)
 $('#buildMode').onclick=()=>select(true)
 button.onclick=()=>connect('',true)
 $('#detachFolder').onclick=()=>{manual=true;apply('')}
 $('#workbench').addEventListener('close',()=>{
   if(folder.value.trim()&&folder.value.trim()!==host){manual=true;clear();connect(folder.value.trim())}
   else controls()
 })
 const active=j=>['running','waiting','stopping'].includes(j.state)
 window.runBuild=async()=>{
   const task=$('#prompt').value.trim()
   if(!task||task.length>12000||attached.length||connecting)return tell('Enter a task of up to 12,000 characters without chat attachments.')
   const providers=mode==='both'?['claude','codex']:[mode]
   const jobs=providers.map(k=>({provider:k,profileId:profiles[k],stamp:account[k]?.stamp,model:field(k,'model').value,effort:$(k==='codex'?'#effort':'#claudeEffort').value}))
   if(providers.some(k=>!account[k]?.signed))return tell('Check the selected accounts before starting Build.')
   const session=busy=new AbortController(),signal=session.signal
   const current=()=>busy===session&&!signal.aborted
   controls();tell()
   let path=folder.value.trim()
   try{
     if(!path){
       const created=await api('workbench',{op:'new-project'},signal)
       if(!current())return
       path=created.folder;apply(path)
     }
     const round=node('section','buildRound')
     round.append(node('strong','',task))
     log.hidden=false;log.append(round)
     $('#prompt').value=''
     for(const spec of jobs){
       if(!current())return
       const k=spec.provider,title=node('h3','',names[k]),progress=node('pre',''),card=node('section','buildCard'),answer=node('pre','')
       round.append(title,progress,card,answer)
       title.scrollIntoView({block:'nearest'})
       progress.textContent='Starting…'
       const call=(op,more={})=>api('agent',{...spec,op,...more})
       let job,decision=null
       const cancel=()=>{
         card.replaceChildren();progress.textContent='Stop requested. Review any changes in the folder.'
         if(job?.id)call('stop',{id:job.id}).catch(()=>{})
       }
       signal.addEventListener('abort',cancel,{once:true})
       try{
         const prev=context.find(x=>x.k===k&&x.path===path&&x.stamp===spec.stamp)
         const prefix=remember()&&!$('#saveLocal').checked&&prev?'Previous task and summary for context only:\n'+prev.text.slice(-3000)+'\nCurrent request:\n':''
         const role=jobs.length===1?'':k==='claude'?'Take the first pass. Complete the task, focusing on frontend where applicable.\n':'Inspect the current folder after Claude. Verify the work, complete remaining tasks including backend, and give the final summary. Respect read-only requests.\n'
         const key=resetKey(spec,path),pending=resets.get(key)
         const fresh=pending?!(await pending):false
         if(!current())return
         job=await call('start',{folder:path,task:(prefix+role+task).length<=12000?prefix+role+task:task,minutes:30,policy:'ask',confirm:true,direct:true,follow:remember(),saving:$('#saveLocal').checked,fresh})
         if(resets.get(key)===pending)resets.delete(key)
         if(!current()){cancel();return}
         while(active(job)){
           progress.textContent=job.events.slice(-6).map(e=>e.text).join('\n')||job.state
           const a=job.approval
           if(a&&a.id!==card.dataset.id){
             card.dataset.id=a.id;decision=null
             card.replaceChildren(node('strong','',a.tool+' · '+a.cwd),node('p','',a.risk.join(' · ').replaceAll('project copy','selected folder')),node('pre','',a.detail))
             for(const allow of [false,true]){
               const b=node('button',allow?'primary':'outline',allow?'Approve once':'Deny')
               b.onclick=()=>{decision={approval:a.id,allow};for(const btn of card.querySelectorAll('button'))btn.disabled=true}
               card.append(b)
             }
             card.scrollIntoView({block:'nearest'})
           }else if(!a)card.replaceChildren()
           await new Promise(resolve=>setTimeout(resolve,a?350:850))
           if(!current())return
           if(decision){
             const item=decision;decision=null
             job=await call('decision',{id:job.id,...item})
             const record=node('details','')
             record.append(node('summary','',(item.allow?'Approved · ':'Denied · ')+a.tool),node('pre','',a.detail))
             card.before(record);card.replaceChildren()
           }else job=await call('poll',{id:job.id})
           if(!current())return
         }
         card.replaceChildren()
         progress.textContent=job.error|| (job.state==='kept'?'Finished · '+path:job.state)
         answer.textContent=job.answer||''
         if(job.state!=='kept')break
         context=context.filter(x=>x.k!==k)
         context.push({k,path,stamp:spec.stamp,text:task+'\n'+job.answer})
       }catch(e){if(job&&active(job))cancel();throw e}
       finally{signal.removeEventListener('abort',cancel)}
     }
   }catch(e){if(current()){tell(e.message);$('#prompt').value=task}}
   finally{if(current()){busy=null;controls()}}
 }
 controls()
})()
