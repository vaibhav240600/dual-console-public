import {readFileSync,writeFileSync,mkdirSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {defaults,check,Notice} from './providers.mjs'

export const initial={
  mode:'both',theme:'system',motion:true,reactive:true,sendKey:'ctrl',
  codexModel:defaults.codex[0],claudeModel:'sonnet',codexEffort:'medium',claudeEffort:'medium',
  efficiency:false,lean:'quality',auto:true,recheck:0,editor:'codex',follow:true,save:true,
  native:true,memory:false,retention:0,threshold:80,carry:false,
  profile:'default',localThink:false
}
const allowed={
  mode:['both','codex','claude'],theme:['dark','light','system'],sendKey:['enter','ctrl'],
  codexModel:defaults.codex,claudeModel:defaults.claude,
  codexEffort:['low','medium','high','xhigh','max','ultra'],
  claudeEffort:['default','low','medium','high','xhigh','max'],
  editor:['codex','claude'],lean:['quality','balanced','saver'],
  retention:[0,7,30,90,365],threshold:[60,70,80,90,95,100],
  profile:['default','toy-story'],recheck:[0,1,2]
}
function validated(data){
  check(data&&typeof data==='object'&&!Array.isArray(data),'Invalid preferences.')
  for(const [key,value] of Object.entries(data)){
    check(Object.hasOwn(initial,key)&&(Object.hasOwn(allowed,key)?allowed[key].includes(value):typeof value==='boolean'),'Unsupported setting.')
  }
  const result={...initial,...data}
  if(result.claudeModel==='haiku')result.claudeEffort='default'
  if(result.codexModel.includes('luna')&&result.codexEffort==='ultra')result.codexEffort='high'
  if(!result.save||!result.native)result.memory=false
  if(result.efficiency)result.auto=false
  return result
}
export function preferences(dir,changes){
  const file=join(dir,'preferences.json')
  let now
  try{now=validated(JSON.parse(readFileSync(file,'utf8')))}
  catch(e){
    if(e.code!=='ENOENT')throw new Notice('Could not read preferences. Check preferences.json in the Dual Console data folder.')
    now={...initial}
  }
  if(changes===undefined)return now
  check(changes&&typeof changes==='object'&&!Array.isArray(changes),'Invalid preferences.')
  const updated=validated({...now,...changes})
  const tmp=join(dir,'preferences-'+randomUUID()+'.tmp')
  mkdirSync(dir,{recursive:true})
  writeFileSync(tmp,JSON.stringify(updated,null,2),{mode:0o600,flag:'wx'})
  renameSync(tmp,file)
  return updated
}
