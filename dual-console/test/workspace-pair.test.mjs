import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {Fake} from './fake.mjs'
import {prepareWorktree,commitWorktree,finishWorktree} from '../agent/worktree.mjs'
import {integrateJobs} from '../workspace-pair.mjs'

test('two reviewed branches merge with a preview and preserve the checkout, conflicts stay unmerged',async()=>{
  const folder=new Fake().dir,dir=new Fake().dir
  const git=(...args)=>execFileSync('git',args,{cwd:folder,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim()
  git('init')
  fs.writeFileSync(path.join(folder,'README.md'),'original')
  git('add','README.md')
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','base')
  const base=git('rev-parse','HEAD')
  fs.writeFileSync(path.join(folder,'README.md'),'unsaved')
  async function create(provider,id,file){
    const input={id,folder,dir,provider}
    const wt=await prepareWorktree(input)
    fs.writeFileSync(path.join(wt.path,file),provider)
    const revision=await commitWorktree(wt,{dir,message:'test'})
    const {branch}=await finishWorktree({...input,revision,action:'branch'})
    return {...input,state:'kept',base,revision,branch}
  }
  const a=await create('claude','first','ui.txt')
  const b=await create('codex','second','api.txt')
  const c=await create('codex','third','ui.txt')
  await assert.rejects(integrateJobs(a,c,dir),/conflict/)
  const {tree,diff}=await integrateJobs(a,b,dir)
  assert.match(diff,/api.txt/);assert.match(diff,/ui.txt/)
  await assert.rejects(integrateJobs(a,b,dir,'old'),/changed/)
  const {branch}=await integrateJobs(a,b,dir,tree)
  await assert.rejects(integrateJobs(a,b,dir,tree),/already exists/)
  assert.equal(git('show',branch+':ui.txt'),'claude')
  assert.equal(git('show',branch+':api.txt'),'codex')
  assert.equal(git('rev-parse','HEAD'),base)
  assert.equal(fs.readFileSync(path.join(folder,'README.md'),'utf8'),'unsaved')
})
