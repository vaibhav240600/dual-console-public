import {integrateJobs} from './workspace-pair.mjs'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import {check,Notice,defaults,validate} from './providers.mjs'
import {projectFolder,checkProject} from './workbench.mjs'

const uid=()=>randomBytes(16).toString('hex')
const trim=(s,n=6000)=>typeof s==='string'?s.slice(0,n):''
const safeMessage=e=>e instanceof Notice?e.message:'Agent stopped. Check the project, tool installation and account in Terminal & Git.'
const lease=45000
export class AgentStore{
  constructor(providers,engine){
    this.providers=providers
    this.engine=engine
    this.active=new Map()
    this.db=new DatabaseSync(path.join(providers.dir,'agents.sqlite'))
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS build_heads(scope TEXT,provider TEXT,folder TEXT,job TEXT,PRIMARY KEY(scope,provider,folder));
      CREATE TABLE IF NOT EXISTS owners(project TEXT PRIMARY KEY,pid INTEGER,owner TEXT);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,scope TEXT,updated INTEGER,state TEXT,body TEXT);
      CREATE TABLE IF NOT EXISTS activity(seq INTEGER PRIMARY KEY,job TEXT,at INTEGER,kind TEXT);
      CREATE INDEX IF NOT EXISTS events_job ON activity(job,seq);`)
    this.owner=uid()
    this.holds=new Map()
    this.timer=setInterval(()=>this.tick(),2000)
    this.timer.unref()
  }
  acquire(folder){
    let root=folder
    while(!fs.existsSync(path.join(root,'.git'))&&path.dirname(root)!==root)root=path.dirname(root)
    if(path.dirname(root)===root)root=folder
    checkProject(this.providers.dir,root)
    const key=root.toLowerCase()
    this.db.exec('BEGIN IMMEDIATE')
    try{
      for(const prev of this.db.prepare('SELECT * FROM owners').all()){
        const overlaps=prev.project===key||prev.project.startsWith(key+path.sep)||key.startsWith(prev.project+path.sep)
        if(!overlaps||prev.owner===this.owner)continue
        let alive=true
        try{process.kill(prev.pid,0)}catch(e){alive=e.code!=='ESRCH'}
        check(!alive,'Project active in another dashboard. Finish that session first.')
      }
      this.db.prepare('INSERT OR REPLACE INTO owners VALUES(?,?,?)').run(key,process.pid,this.owner)
      this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
    this.holds.set(key,(this.holds.get(key)||0)+1)
    return ()=>{
      const remaining=this.holds.get(key)-1
      if(remaining)this.holds.set(key,remaining)
      else{
        this.holds.delete(key)
        this.db.prepare('DELETE FROM owners WHERE project=? AND owner=?').run(key,this.owner)
      }
      if(this.closed&&!this.holds.size)this.db.close()
    }
  }
  read(scope,id){
    const row=this.db.prepare('SELECT * FROM jobs WHERE id=? AND scope=?').get(id,scope)
    check(row,'Session unavailable for this account.')
    const job=JSON.parse(row.body)
    if(row.state==='finishing'){
      check(Date.now()-row.updated>120000&&!this.active.has(id),'Finalizing this session.')
      const release=this.acquire(job.folder)
      try{
        const restored=this.db.prepare("UPDATE jobs SET state=?,updated=? WHERE id=? AND state='finishing' AND updated=?").run(job.state,Date.now(),id,row.updated)
        check(restored.changes===1,'Refresh this session.')
      }finally{release()}
    }
    if(!this.active.has(id)&&['running','waiting','stopping'].includes(job.state)){
      check(Date.now()-row.updated>lease+10000,'Session active in another dashboard.')
      job.state=job.direct?'stopped':'interrupted'
      const updated=this.db.prepare("UPDATE jobs SET state=?,body=? WHERE id=? AND state=? AND updated=?").run(job.state,JSON.stringify(job),id,row.state,row.updated)
      check(updated.changes===1,'Refresh this session.')
    }
    return job
  }
  save(job){
    if(this.closed)return
    this.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,state=excluded.state,body=excluded.body')
      .run(job.id,job.scope,Date.now(),job.state,JSON.stringify(job))
  }
  log(job,kind){
    if(!this.closed)this.db.prepare('INSERT INTO activity(job,at,kind) VALUES(?,?,?)').run(job.id,Date.now(),kind)
  }
  view(job){
    const live=this.active.get(job.id)
    const {scope,resume,profileId,...publicJob}=job
    return {...publicJob,worktree:job.state==='review'?resume?.worktree:undefined,canResume:!job.direct&&!!(resume?.sessionId||resume?.threadId),events:live?.events||[],approval:live?.queue[0]?.card||null,
      activity:this.db.prepare('SELECT at,kind FROM activity WHERE job=? ORDER BY seq DESC LIMIT 30').all(job.id).reverse()}
  }
  tick(){
    const now=Date.now()
    for(const r of this.active.values()){
      if(now>r.job.deadline||now-r.contact>lease){this.stop(r);continue}
      if(r.queue[0]?.card.expires<=now)this.resolve(r,false)
      try{this.db.prepare('UPDATE jobs SET updated=? WHERE id=?').run(now,r.job.id)}catch{this.stop(r)}
    }
  }
  resolve(r,ok){
    const item=r.queue.shift()
    if(!item)return
    item.resolve(ok)
    r.job.state=r.queue.length?'waiting':'running'
    this.log(r.job,ok?'Approved once':'Denied')
    this.save(r.job)
  }
  stop(r){
    if(!r||r.controller.signal.aborted)return
    r.controller.abort()
    for(const item of r.queue.splice(0))item.resolve(false)
    r.job.state='stopping'
    this.save(r.job)
  }
  start(job,auth){
    check(!this.closed&&!this.active.has(job.id),'Session already active.')
    check(![...this.active.values()].some(run=>run.job.scope===job.scope&&run.job.folder.toLowerCase()===job.folder.toLowerCase()),'This agent is already active in this project.')
    for(const {job:other} of this.active.values()){
      if(!other.direct&&!job.direct)continue
      const a=other.folder.toLowerCase()+path.sep,b=job.folder.toLowerCase()+path.sep
      check(!a.startsWith(b)&&!b.startsWith(a),'Finish the active agent in this folder first.')
    }
    const release=this.acquire(job.folder)
    job.state='running'
    job.deadline=Date.now()+job.minutes*60000
    job.error=''
    try{this.save(job);this.log(job,'Started')}catch(e){release();throw e}
    const controller=new AbortController(),signal=controller.signal
    const r={job,auth,controller,contact:Date.now(),events:[],queue:[]}
    this.active.set(job.id,r)
    const emit=event=>{
      if(signal.aborted||this.active.get(job.id)!==r)return
      r.events.push({at:Date.now(),type:trim(event?.type,40),text:trim(event?.text)})
      if(r.events.length>60)r.events.shift()
    }
    const approve=async request=>{
      if(signal.aborted||r.queue.length>=8||this.active.get(job.id)!==r)return false
      const detail=typeof request.detail==='string'?request.detail:JSON.stringify(request.detail)
      if(!detail||detail.length>150000||request.risk?.includes('too large to show in full')||request.risk?.includes('file changes without details')){const reason='Denied incomplete or oversized request. Ask for smaller changes with full details.';emit({type:'status',text:reason});this.log(job,reason);return false}
      const card={id:uid(),kind:trim(request.kind,50),risk:Array.isArray(request.risk)?request.risk.map(s=>trim(s,500)):[],cwd:trim(request.cwd,2000),tool:trim(request.tool,100),detail,expires:Math.min(job.deadline,Date.now()+120000)}
      job.state='waiting';this.save(job);this.log(job,'Approval requested')
      return new Promise(resolve=>r.queue.push({card,resolve}))
    }
    const run=async()=>{
      try{
        const result=await this.engine.runAgent({...job,dir:this.providers.dir,providers:this.providers,signal,emit,approve})
        job.revision=result.revision||null
        job.resume=result.resume||null
        job.base=result.resume?.base||null
        job.answer=trim(result.answer,64000)
        job.patch=typeof result.patch==='string'?result.patch:''
        if(job.direct&&job.follow&&!signal.aborted)this.db.prepare('INSERT OR REPLACE INTO build_heads VALUES(?,?,?,?)').run(job.scope,job.provider,job.folder.toLowerCase(),job.id)
        job.state=job.direct?(signal.aborted?'stopped':'kept'):'review'
        if(signal.aborted)job.error=job.direct?'Stopped. Changes remain in your folder.':'Stopped. Review the saved revision.'
      }catch(e){
        job.state=signal.aborted?'stopped':'failed'
        if(e.revision&&e.resume){
          job.revision=e.revision;job.resume=e.resume;job.base=e.resume.base||null;job.patch=e.patch||''
          job.state='review'
          job.error=signal.aborted?'Stopped. Review the saved revision.':'Agent interrupted. Review the saved revision before continuing.'
        }else if(!signal.aborted){
          job.error=this.engine.AgentError&&e instanceof this.engine.AgentError?trim(e.message,300):safeMessage(e)
        }
      }finally{
        for(const item of r.queue)item.resolve(false)
        this.active.delete(job.id)
        if(!this.closed){this.save(job);this.log(job,job.state)}
      }
    }
    r.done=run().finally(release).catch(()=>{if(!this.closed)this.stop(r)})
    return this.view(job)
  }
  async request(b,account,signal){
    if(b.op==='integrate'){
      check(Array.isArray(b.jobs)&&b.jobs.length===2,'Select both revisions.')
      const jobs=[]
      for(const provider of ['claude','codex']){
        const spec=b.jobs.find(j=>j.provider===provider)
        check(spec&&typeof spec.id==='string','Select one revision per provider.')
        validate(provider,spec.profileId)
        const auth=await account(provider,spec.profileId,signal)
        check(auth.signed&&auth.stamp===spec.stamp,'Account changed. Check sign-ins.')
        const job=this.read(auth.partition||auth.stamp,spec.id)
        check(job.profileId===spec.profileId&&job.provider===provider&&job.revision===spec.revision,'Review this revision again.')
        jobs.push(job)
      }
      check(!signal.aborted&&(!b.tree||b.confirm===true),'Confirm the merged tree before creating a branch.')
      const release=this.acquire(jobs[0].folder)
      try{return await integrateJobs(...jobs,this.providers.dir,b.tree)}finally{release()}
    }
    check(['list','start','poll','decision','stop','continue','finish','read','forget','recover','resetBuild'].includes(b.op),'Unknown session action.')
    validate(b.provider,b.profileId)
    let live=this.active.get(b.id)
    const quick=['poll','stop'].includes(b.op)
    const auth=quick&&live?live.auth:await account(b.provider,b.profileId,signal)
    if(live&&(!auth?.signed||auth.stamp!==live.auth.stamp)&&b.op==='decision')this.stop(live)
    check(auth?.signed&&auth.stamp===b.stamp&&!signal.aborted,'Account changed. Verify your sign-in.')
    live=this.active.get(b.id)
    const scope=auth.partition||auth.stamp
    if(b.op==='resetBuild'){
      const folder=projectFolder(b.folder)
      checkProject(this.providers.dir,folder)
      const release=this.acquire(folder)
      try{
        const key=folder.toLowerCase()
        for(const {job} of this.active.values()){
          if(job.direct&&job.scope===scope&&job.provider===b.provider&&job.folder.toLowerCase()===key)job.follow=false
        }
        this.db.prepare('DELETE FROM build_heads WHERE scope=? AND provider=? AND folder=?').run(scope,b.provider,key)
        return {reset:true}
      }finally{release()}
    }
    if(b.op==='list'){
      return this.db.prepare('SELECT id,state,updated FROM jobs WHERE scope=? ORDER BY updated DESC LIMIT 30').all(scope)
    }
    if(b.op==='start'){
      check(b.confirm===true&&typeof b.task==='string'&&b.task.trim()&&b.task.length<=12000,'Describe and confirm the task.')
      check(defaults[b.provider].includes(b.model),'Select an available model.')
      check((b.provider==='codex'?['low','medium','high','xhigh','max','ultra']:['default','low','medium','high','xhigh','max']).includes(b.effort),'Choose a valid effort.')
      check([5,15,30,60].includes(b.minutes),'Choose a time limit.')
      const policy=b.policy??'balanced'
      check(['balanced','ask'].includes(policy),'Choose a valid approval policy.')
      const folder=projectFolder(b.folder)
      checkProject(this.providers.dir,folder)
      const job={scope,id:uid(),provider:b.provider,profileId:b.profileId,folder,task:b.task.trim(),model:b.model,effort:b.effort,policy,minutes:b.minutes}
      if(b.direct===true){
        check(b.policy==='ask','Direct editing requires approval mode.')
        job.direct=true
        job.follow=b.follow===true&&b.saving===true
        const args=[scope,b.provider,folder.toLowerCase()]
        if(!job.follow||b.fresh===true)this.db.prepare('DELETE FROM build_heads WHERE scope=? AND provider=? AND folder=?').run(...args)
        if(job.follow){
          const row=this.db.prepare('SELECT body FROM jobs JOIN build_heads h ON jobs.id=h.job AND jobs.scope=h.scope WHERE h.scope=? AND h.provider=? AND h.folder=? AND jobs.state=?').get(...args,'kept')
          const last=row&&JSON.parse(row.body)
          if(last?.direct&&last.profileId===job.profileId&&last.folder.toLowerCase()===args[2]&&last.resume)job.resume=last.resume
        }
      }
      return this.start(job,auth)
    }
    check(typeof b.id==='string'&&/^[a-f0-9]{32}$/.test(b.id),'Choose a session.')
    const job=live?.job||this.read(scope,b.id)
    check(job.scope===scope&&job.provider===b.provider&&job.profileId===b.profileId,'Wrong account.')
    if(b.op==='poll'||b.op==='read'){
      if(live)live.contact=Date.now()
      return this.view(job)
    }
    if(b.op==='stop'){
      this.stop(live)
      return this.view(job)
    }
    if(b.op==='recover'){
      check(!job.direct,'Direct edits are already in the folder.')
      check(!live&&b.confirm===true&&job.state==='interrupted','Select an interrupted session.')
      const release=this.acquire(job.folder)
      try{
        const claim=this.db.prepare("UPDATE jobs SET state='finishing',updated=? WHERE id=? AND scope=? AND state='interrupted'").run(Date.now(),job.id,scope)
        check(claim.changes===1,'Refresh this session.')
        try{
          const result=await this.engine.recoverAgent({...job,dir:this.providers.dir})
          job.state='review';job.error='';job.resume=result.resume;job.base=result.resume.base
          job.revision=result.revision;job.patch=result.patch;job.answer='Recovered for review. The original conversation has ended.'
          this.log(job,'Recovered')
          return this.view(job)
        }catch(e){
          throw new Notice(this.engine.AgentError&&e instanceof this.engine.AgentError?trim(e.message,300):'Recovery failed. Check the worktree in Git.')
        }finally{this.save(job)}
      }finally{release()}
    }
    if(b.op==='forget'){
      check(!live&&b.confirm===true&&['kept','discarded','failed','stopped'].includes(job.state),'Finish this session first.')
      this.db.exec('BEGIN IMMEDIATE')
      try{
        const deleted=this.db.prepare("DELETE FROM jobs WHERE scope=? AND id=? AND state!='finishing'").run(scope,job.id)
        check(deleted.changes===1,'Session changed. Refresh it first.')
        this.db.prepare('DELETE FROM activity WHERE job=?').run(job.id)
        this.db.exec('COMMIT')
      }catch(e){this.db.exec('ROLLBACK');throw e}
      return {deleted:true}
    }
    if(b.op==='decision'){
      const card=live?.queue[0]?.card
      check(card&&card.id===b.approval&&Date.now()<card.expires&&typeof b.allow==='boolean','This approval has expired.')
      this.resolve(live,b.allow)
      return this.view(job)
    }
    check(!live&&b.confirm===true&&job.state==='review'&&job.revision===b.revision&&!!job.revision,'Refresh the current revision first.')
    if(b.op==='continue')checkProject(this.providers.dir,job.folder)
    const claim=this.db.prepare("UPDATE jobs SET state='finishing',updated=? WHERE id=? AND scope=? AND state='review'").run(Date.now(),job.id,scope)
    check(claim.changes===1,'Session in use. Refresh the session list.')
    if(b.op==='continue'){
      if(!(job.resume?.sessionId||job.resume?.threadId)||typeof b.task!=='string'||!b.task.trim()||b.task.length>12000){this.save(job);throw new Notice('Enter the next instruction for a resumable session.')}
      job.task=b.task.trim();delete job.patch;delete job.answer
      try{return this.start(job,auth)}
      catch(e){this.db.prepare("UPDATE jobs SET state='review' WHERE id=? AND state='finishing'").run(job.id);throw e}
    }
    try{
      check(['branch','discard'].includes(b.action),'Select branch or discard.')
      const release=this.acquire(job.folder)
      let result
      try{result=await this.engine.finishAgent({...job,dir:this.providers.dir,action:b.action})}finally{release()}
      job.state=b.action==='branch'?'kept':'discarded'
      job.branch=result.branch
      delete job.resume
      if(job.state==='discarded'){job.task='';job.answer='';job.patch=''}
      this.log(job,job.state)
      return this.view(job)
    }catch(e){
      if(this.engine.AgentError&&e instanceof this.engine.AgentError)throw new Notice(trim(e.message,300))
      throw e instanceof Notice?e:new Notice('Could not finalize the reviewed revision. Check the worktree and branch before trying again.')
    }finally{this.save(job)}
  }
  close(){
    clearInterval(this.timer)
    for(const r of this.active.values()){
      this.stop(r);r.job.state=r.job.direct?'stopped':'interrupted';this.save(r.job)
    }
    this.closed=true
    if(!this.holds.size)this.db.close()
  }
}
