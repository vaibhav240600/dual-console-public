import {tempDir} from './temp-dir.mjs'
// Opt-in real provider check. Creates a disposable folder and uses existing CLI sign-in.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {Providers} from '../providers.mjs'
import {runAgent} from '../agent/engine.mjs'

const folder=tempDir('dual-live-')
const providers=new Providers()
fs.writeFileSync(path.join(folder,'smoke.txt'),'initial\n')
const selected=process.argv.includes('--claude')?['claude']:process.argv.includes('--codex')?['codex']:['claude','codex']
let expected='initial\n'
for(const provider of selected){
  const target=provider+'-ok'
  let approvals=0
  const result=await runAgent({id:'live-'+Date.now(),folder,dir:providers.dir,providers,provider,
    model:provider==='claude'?'haiku':'gpt-6-luna',effort:'low',direct:true,policy:'ask',minutes:2,
    task:'Edit smoke.txt in the current folder. Its exact current contents are '+JSON.stringify(expected)+'. Append exactly '+target+' on its own line, preserving all existing lines. Use apply_patch or the file edit tool. You do not need to read the file first because its complete contents are supplied. Do not run commands or use network tools. Report the change without claiming to have verified it. The host verifies the bytes independently.',
    emit:event=>{if(event.type==='status')console.log(provider,event.text)},
    approve:async request=>{
      const allow=request.kind==='edit'&&request.cwd===folder&&request.detail.includes('smoke.txt')&&!request.risk.some(r=>/outside|protected|delete/i.test(r))
      approvals++;console.log(provider,'approval',request.tool,allow?'allow':'deny')
      return allow
    }})
  const content=fs.readFileSync(path.join(folder,'smoke.txt'),'utf8')
  expected+=target+'\n'
  assert.equal(content,expected)
  console.log(provider,'verified',JSON.stringify({approvals,answer:result.answer.slice(0,900),content}))
}
console.log('Live agent checks passed.')
