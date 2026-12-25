import fs from 'node:fs/promises'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {check,Notice} from './providers.mjs'
import {checkProject,projectFolder} from './workbench.mjs'

const run=promisify(execFile)
const git=path.join(process.env.ProgramFiles||'C:\\Program Files','Git','cmd','git.exe')
const allowed=/\.(?:[cm]?[jt]sx?|py|rs|go|java|cs|php|rb|vue|svelte|css|html|sql|cpp|h|kt|swift)$/i
const skip=/(?:^|\/)(?:\.|node_modules\/|dist\/|build\/|venv\/|vendor\/|generated\/)|(?:password|secret|credential|private.key|\.min\.|\.generated\.)/i
const sensitive=/(?:api[_-]?key|token|password|secret|authorization)\s*[:=]\s*['"\x60][^'"\x60]{5,}|-----BEGIN .*PRIVATE KEY|(?:sk-|ghp_)[\w-]{15,}/i
const group=file=>/(^|\/)(frontend|client|ui|web|components)\//i.test(file)?'frontend':/(^|\/)(backend|server|api|services)\//i.test(file)?'backend':'other'
const stop=new Set('and the for our please audit review inspect check frontend backend code project folder repo repository codebase analyze analyse gaps find show look from that with this your have what full files into between both give list about every make could'.split(' '))
export async function sourceAudit(dir,b,signal){
  check(typeof b.query==='string'&&b.query.trim()&&b.query.length<=16000,'Describe what to inspect.')
  const cwd=projectFolder(b.folder)
  checkProject(dir,cwd)
  const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR'])delete env[key]
  const cmd=async args=>(await run(git,['--no-pager','-c','core.fsmonitor=false',...args],{cwd,env,signal,timeout:15000,maxBuffer:12582912,windowsHide:true})).stdout
  let files,revision
  try{
    revision=(await cmd(['rev-parse','--short','HEAD'])).trim()
    files=(await cmd(['ls-files','-z','--cached','--','.'])).split('\0')
  }catch{
    // Never fall back to walking ignored files in a repository.
    for(let parent=cwd;;parent=path.dirname(parent)){
      const found=await fs.lstat(path.join(parent,'.git')).catch(e=>{if(e.code!=='ENOENT')throw e})
      if(found)throw new Notice('Cannot list tracked sources. Check Git and the repository permissions.')
      if(path.dirname(parent)===parent)break
    }
    revision='Local folder'
    files=[]
    const todo=['']
    let visited=0
    while(todo.length&&visited<18000){
      const prefix=todo.shift()
      const base=path.join(cwd,prefix)
      if(await fs.realpath(base)!==base)continue
      const entries=await fs.readdir(base,{withFileTypes:true})
      if(entries.some(e=>e.name==='.git'))continue
      for(const entry of entries){
        if(signal?.aborted)throw new Notice('Stopped.')
        if(++visited>18000)break
        const f=prefix+entry.name
        if(entry.isSymbolicLink()||skip.test(f+'/'))continue
        if(entry.isDirectory())todo.push(f+'/')
        else if(entry.isFile())files.push(f)
      }
    }
  }
  const keys=[...new Set((b.query.toLowerCase().match(/[a-z0-9]{3,}/g)||[]).filter(x=>!stop.has(x)))].slice(0,32)
  const score=s=>keys.reduce((n,k)=>n+Number(s.includes(k)),0)
  const candidates=files.filter(f=>allowed.test(f)&&!skip.test(f)&&!/[\\:\x00-\x1f]/.test(f))
    .map(f=>({f,side:group(f),rank:score(f.toLowerCase())})).sort((a,b)=>b.rank-a.rank)
  const excerpts=[],seen=new Set()
  let scanned=0,bytes=0
  const pools=['frontend','backend','other'].map(side=>candidates.filter(item=>item.side===side).slice(0,320))
  for(let i=0;i<320&&bytes<36000000;i++)for(const pool of pools){
    if(signal?.aborted)throw new Notice('Stopped.')
    const item=pool[i]
    if(!item||seen.has(item.f))continue
    const {f,rank,side}=item
    seen.add(f)
    const file=path.resolve(cwd,f)
    if(path.relative(cwd,file).startsWith('..')||path.isAbsolute(path.relative(cwd,file)))continue
    let source
    try{
      const real=await fs.realpath(file)
      if(real.toLowerCase()!==file.toLowerCase())continue
      const stat=await fs.lstat(file)
      if(!stat.isFile()||stat.size>800000)continue
      bytes+=stat.size
      source=await fs.readFile(file,{encoding:'utf8',signal})
    }catch{continue}
    if(source.includes('\0')||sensitive.test(source))continue
    scanned++
    const lines=source.split(/\r?\n/)
    let best=0,at=0
    for(let j=0;j<lines.length;j++){
      const value=score(lines[j].slice(0,500).toLowerCase())
      if(value>best){best=value;at=j}
    }
    if(keys.length&&!rank&&!best)continue
    const from=Math.max(0,at-6)
    const text=lines.slice(from,from+22).map((line,j)=>(from+j+1)+' | '+line.slice(0,280)).join('\n').slice(0,2900)
    if(text.trim())excerpts.push({path:f,side,text,rank:rank*2+best})
  }
  excerpts.sort((a,b)=>b.rank-a.rank)
  const top=excerpts.slice(0,12)
  for(const side of ['frontend','backend'])for(const item of excerpts.filter(r=>r.side===side).slice(0,5))if(!top.includes(item))top.push(item)
  check(top.length,'No matching source excerpts. Try specific file names or symbols.')
  return {revision,scanned,candidates:candidates.length,excerpts:top}
}
