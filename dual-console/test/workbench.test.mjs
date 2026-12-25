import {tempDir} from './temp-dir.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {workbench,projectFolder} from '../workbench.mjs'
import {writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'

test('workspace accepts local folders and fixed actions only',async()=>{
  const folder=process.cwd()
  const dir=tempDir('tool-settings-')
  assert.throws(()=>projectFolder('relative'))
  assert.throws(()=>projectFolder('//server/share'))
  await assert.rejects(workbench({dir},{op:'git',folder,action:'push'}),/Git view/)
  await assert.rejects(workbench({dir},{op:'open',folder,action:'powershell'}),/confirm/)
  await assert.rejects(workbench({dir},{op:'open',folder,action:'custom',confirm:true}),/installed/)
})
test('Git views distinguish staged and unstaged changes in a local folder with spaces',{skip:process.platform!=='win32'},async t=>{
  if(!(await workbench({},{op:'list'})).git)return t.skip('Git not installed')
  const folder=tempDir('dual git ')
  const git=(...args)=>execFileSync('git.exe',args,{cwd:folder,windowsHide:true,stdio:'ignore'})
  git('init')
  const filename=path.join(folder,'sample.md')
  writeFileSync(filename,'first\n')
  git('add','sample.md')
  const dir=tempDir('tool-settings-')
  const view=async action=>(await workbench({dir},{op:'git',action,folder})).output
  assert.match(await view('staged'),/sample.md/)
  assert.equal(await view('diff'),'No changes.')
  writeFileSync(filename,'second\n')
  assert.match(await view('diff'),/sample.md/)
  assert.match(await view('status'),/sample.md/)
  assert.match(await view('patch'),/\+second/)
  assert.match(await view('stagedPatch'),/\+first/)
  await workbench({dir},{op:'protect',folder,confirm:true})
  await assert.rejects(view('status'),/protected/)
  await workbench({dir},{op:'unprotect',folder,confirm:true})
  assert.match(await view('status'),/sample.md/)
})
test('plain folder preview and protected paths',async()=>{
 const dir=tempDir('dc-dir-')
 const folder=tempDir('dc-plain-')
 const {sourceAudit}=await import('../source-audit.mjs')
 writeFileSync(path.join(folder,'main.js'),'function testPlain() {}')
 writeFileSync(path.join(folder,'.secret.js'),'function testPlain() {}')
 const preview=await sourceAudit(dir,{folder,query:'testPlain'})
 assert.deepEqual(preview.excerpts.map(e=>e.path),['main.js'])
 assert.equal((await workbench({dir},{op:'connect',folder})).folder,projectFolder(folder))
 await workbench({dir},{op:'protect',folder,confirm:true})
 await assert.rejects(workbench({dir},{op:'connect',folder}),/protected/)
 await assert.rejects(sourceAudit(dir,{folder,query:'testPlain'}),/protected/)
})
test('build creates distinct projects without using the home directory as workspace',async t=>{
 const os=(await import('node:os')).default
 const home=tempDir('dc-home-')
 const dir=tempDir('dc-data-')
 t.mock.method(os,'homedir',()=>home)
 const first=await workbench({dir},{op:'new-project'})
 const second=await workbench({dir},{op:'new-project'})
 assert.notEqual(first.folder,second.folder)
 assert.equal(path.dirname(first.folder),projectFolder(path.join(home,'Documents','Dual Console Projects')))
})
