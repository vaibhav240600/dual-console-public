// Patch preparation is entirely in memory. No project paths or executable hooks.
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {check,Notice} from './providers.mjs'
const digest=s=>createHash('sha256').update(s).digest('hex')
export const allowedFile=name=>typeof name==='string'&&/^[a-z0-9_][a-z0-9_.-]{0,89}\.(?:m?js|cjs|css|html|json|txt|md)$/i.test(name)&&
  !/^(?:package(?:-lock)?|npm-shrinkwrap|agents|claude|settings|tasks|credentials|secrets?|launch|con|aux|nul|prn|com\d|lpt\d)\./i.test(name)&&!name.includes('..')
const lines=text=>text?text.match(/[^\n]*\n|[^\n]+$/g):[]
function patch(name,before,after){
  const a=lines(before),b=lines(after)
  function block(list,sign){
    return list.map(s=>sign+s+(s.endsWith('\n')?'':'\n\\ No newline at end of file\n')).join('')
  }
  const range=list=>(list.length?'1':'0')+','+list.length
  return 'diff --git a/'+name+' b/'+name+'\n--- a/'+name+'\n+++ b/'+name+'\n@@ -'+range(a)+' +'+range(b)+' @@\n'+block(a,'-')+block(b,'+')
}
export function prepareQueue({mode,items}){
  check(['split','race','manual'].includes(mode)&&Array.isArray(items)&&items.length>=1&&items.length<=(mode==='race'?1:2),'Choose a single winner for Race or one file per author.')
  const seen=new Set(),authors=new Set()
  const changes=items.map(({author,name,before,after})=>{
    check(['codex','claude'].includes(author)&&!authors.has(author),'Choose one patch per author.')
    authors.add(author)
    check(allowedFile(name),'Use a plain source filename. Configuration, task and credential files are excluded.')
    check(!seen.has(name.toLowerCase()),'Both changes target the same file. Choose one or use Race.')
    seen.add(name.toLowerCase())
    check(typeof before==='string'&&before.trim()&&before.length<=9000&&typeof after==='string'&&after.trim()&&after.length<=24000&&!/[\0\u202a-\u202e\u2066-\u2069]/.test(before+after),'Use a non-empty plain text replacement within the size limit.')
    check(!/^(?:<{7}|={7}|>{7})/m.test(after),'Resolve merge markers before export.')
    const suffix=name.split('.').pop().toLowerCase()
    let validation='Text and conflict markers'
    try{
      if(suffix==='json'){JSON.parse(after);validation='JSON parsed'}
      if(['js','cjs','mjs'].includes(suffix)){
        const type=suffix==='mjs'||suffix==='js'&&/^\s*(?:import|export)\s/m.test(after)?'module':'commonjs'
        const checkOnly=spawnSync(process.execPath,['--check','--input-type='+type,'-'],{input:after,windowsHide:true,timeout:4000,env:{SystemRoot:process.env.SystemRoot},stdio:['pipe','ignore','ignore']})
        if(checkOnly.error||checkOnly.status===null)throw new Notice('Syntax check could not finish. Try again.')
        if(checkOnly.status!==0)throw Error()
        validation='JavaScript parsed'
      }
    }catch(err){if(err instanceof Notice)throw err;throw new Notice('Syntax check failed for '+name+'. Review the replacement.')}
    if(/^\s*(?:here is\b|here's\b|sure[,!]|\x60{3})/i.test(after))validation+=' · Check for introductory text or code fences'
    after=after.replace(/\r\n/g,'\n')
    if(before.includes('\r\n'))after=after.replace(/\n/g,'\r\n')
    check(before!==after,'No change detected for '+name+'.')
    return {name,author,validation,base:digest(before),patch:patch(name,before,after)}
  })
  const output=changes.map(c=>c.patch).join('')
  return {changes,output,revision:digest(output)}
}
