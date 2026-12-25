import {check,Notice} from './providers.mjs'
import {checkProject} from './workbench.mjs'

// Assemble committed revisions without switching branches or touching the user's index.
export async function integrateJobs(a,b,dir,expectedTree){
  check(a.provider==='claude'&&b.provider==='codex'&&a.state==='kept'&&b.state==='kept','Keep both reviewed branches first.')
  check(a.folder===b.folder&&a.base&&a.base===b.base,'The two revisions need the same repository and starting commit.')
  checkProject(dir,a.folder)
  const {git,branchName,withRepoLock}=await import('./agent/worktree.mjs')
  const cwd=a.folder
  const hash=v=>typeof v==='string'&&/^[a-f0-9]{40,64}$/.test(v)
  const run=async args=>(await git(args,{cwd,dir})).trim()
  try{
    check(await run(['rev-parse','HEAD'])===a.base,'The project HEAD has changed. Start a new review.')
    for(const job of [a,b]){
      check(job.branch===branchName(job.id,job.provider)&&hash(job.revision),'Unexpected worktree revision.')
      check(await run(['rev-parse','--verify','refs/heads/'+job.branch])===job.revision,'An agent branch changed. Review it again.')
    }
    const merged=await git(['merge-tree','--write-tree',a.revision,b.revision],{cwd,dir,allowFail:true})
    if(merged.code!==0)throw new Notice('Git could not merge the two revisions cleanly. Both branches were preserved. Review conflicts in VS Code.')
    const tree=merged.out.trim()
    check(hash(tree),'Git did not return a merged tree.')
    const diff=await git(['diff','--no-ext-diff','--no-textconv',a.base,tree,'--'],{cwd,dir})
    check(diff.length<=2000000,'This diff is too large for dashboard review. Use VS Code to compare the branches.')
    if(!expectedTree)return {tree,diff}
    check(tree===expectedTree,'The proposed merge changed. Review the new diff first.')
    const root=await run(['rev-parse','--show-toplevel'])
    return await withRepoLock(root,async()=>{
    const branch='dual/'+a.id+'/final'
    const existing=await git(['show-ref','--verify','--quiet','refs/heads/'+branch],{cwd,dir,allowFail:true})
    check(existing.code===1,'The final branch already exists. Review it in Source Control.')
    check(await run(['rev-parse','HEAD'])===a.base,'The project changed during review.')
    const parents=[...new Set([a.revision,b.revision])].flatMap(id=>['-p',id])
    const commit=await run(['-c','user.name=Dual Console','-c','user.email=dual@localhost','commit-tree',tree,...parents,'-m','Integrate reviewed Claude and Codex changes'])
    check(hash(commit),'Could not create the integration commit.')
    await run(['branch',branch,commit])
    return {branch,commit}
    })
  }catch(e){
    if(e instanceof Notice)throw e
    throw new Notice('Integration could not finish. Check branch names, repository access and the current revision.')
  }
}
