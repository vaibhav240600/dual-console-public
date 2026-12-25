import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {check,Notice} from './providers.mjs'

import {randomUUID} from 'node:crypto'
const run=promisify(execFile)
export function protectedFolders(dir){
  const file=path.join(dir,'agent-protected.json')
  if(!fs.existsSync(file))return []
  try{
    const saved=JSON.parse(fs.readFileSync(file,'utf8'))
    if(Array.isArray(saved)&&saved.every(v=>typeof v==='string'&&path.isAbsolute(v)))return saved
  }catch{}
  throw new Notice('Cannot load the protected folder list. Check the local settings file.')
}
export function checkProject(dir,folder){
  const within=(a,b)=>a===b||b.startsWith(a+path.sep)
  const norm=p=>path.resolve(p).toLowerCase().replace(/[\\/]+$/,'')
  const root=norm(folder)
  const protectedList=[dir,...protectedFolders(dir)]
  check(!protectedList.some(p=>within(norm(p),root)||within(root,norm(p))),'This project is protected. Choose a personal project.')
}
const win=process.env.SystemRoot||'C:\\Windows'
const programs=process.env.ProgramFiles||'C:\\Program Files'
const system=path.join(win,'System32')
const ps=path.join(system,'WindowsPowerShell','v1.0','powershell.exe')
const git=path.join(programs,'Git','cmd','git.exe')
const choices={
  powershell:[path.join(programs,'PowerShell','7','pwsh.exe'),ps],
  bash:[path.join(programs,'Git','bin','bash.exe')],
  cmd:[path.join(system,'cmd.exe')],
  wsl:[path.join(system,'wsl.exe')],
  code:[path.join(process.env.LOCALAPPDATA||os.homedir(),'Programs','Microsoft VS Code','Code.exe'),path.join(programs,'Microsoft VS Code','Code.exe')]
}
const views={
  status:['status','--short','--branch','--untracked-files=normal'],
  log:['log','--oneline','--no-decorate','-15'],
  diff:['diff','--no-ext-diff','--no-textconv','--stat'],
  staged:['diff','--cached','--no-ext-diff','--no-textconv','--stat'],
  patch:['diff','--no-ext-diff','--no-textconv','--'],
  stagedPatch:['diff','--cached','--no-ext-diff','--no-textconv','--']
}
export function projectFolder(value){
  check(typeof value==='string'&&/^[a-z]:[\\/]/i.test(value)&&!/[<>|"*?\x00-\x1f:]/.test(value.slice(2)),'Enter an absolute local Windows folder.')
  try{
    const dir=fs.realpathSync.native(value)
    if(/^[a-z]:[\\/]/i.test(dir)&&fs.statSync(dir).isDirectory())return dir
  }catch{}
  throw new Notice('Choose an existing local project folder.')
}

export async function workbench(providers,b,signal){
  const apps={...choices,claude:[providers.bins?.claude],codex:[providers.bins?.codex]}
  const tools=Object.fromEntries(Object.entries(apps).map(([k,paths])=>[k,paths.find(p=>p&&fs.existsSync(p))]))
  if(b.op==='connect'||b.op==='new-project'){
    let folder
    if(b.op==='new-project'){
      const parent=path.join(os.homedir(),'Documents','Dual Console Projects')
      checkProject(providers.dir,parent)
      fs.mkdirSync(parent,{recursive:true})
      const root=projectFolder(parent)
      checkProject(providers.dir,root)
      folder=fs.mkdtempSync(path.join(root,'Project-'))
    }else folder=projectFolder(b.folder)
    checkProject(providers.dir,folder)
    return {folder}
  }
  if(b.op==='protected')return {folders:protectedFolders(providers.dir)}
  if(b.op==='protect'||b.op==='unprotect'){
    check(b.confirm===true,'Confirm the folder setting.')
    const folders=protectedFolders(providers.dir)
    if(b.op==='protect'){
      const folder=projectFolder(b.folder)
      if(!folders.includes(folder))folders.push(folder)
    }else{
      check(folders.includes(b.folder),'Review the current protected list.')
      folders.splice(folders.indexOf(b.folder),1)
    }
    const file=path.join(providers.dir,'agent-protected.json'),tmp=file+'.'+randomUUID()
    fs.writeFileSync(tmp,JSON.stringify(folders),{flag:'wx',mode:0o600})
    fs.renameSync(tmp,file)
    return {folders}
  }
  if(b.op==='browse'){
    const script="Add-Type -AssemblyName System.Windows.Forms;$p=New-Object Windows.Forms.FolderBrowserDialog;$p.Description='Choose a trusted local project for Dual Console';$p.ShowNewFolderButton=$false;if($p.ShowDialog() -eq 'OK'){[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::Write($p.SelectedPath)}"
    try{
      const {stdout}=await run(ps,['-NoProfile','-STA','-Command',script],{windowsHide:true,cwd:system,timeout:120000,signal})
      return {folder:stdout?projectFolder(stdout.replace(/^\uFEFF/,'')):''}
    }catch{throw new Notice('Folder selection unavailable. Paste the folder path instead.')}
  }
  if(b.op==='list'){
    if(tools.wsl){
      try{
        const {stdout}=await run(tools.wsl,['--list','--quiet'],{windowsHide:true,timeout:3500,signal})
        if(!stdout.replaceAll('\0','').trim())delete tools.wsl
      }catch{delete tools.wsl}
    }
    return {tools:Object.keys(tools).filter(k=>tools[k]),git:fs.existsSync(git)}
  }
  check(typeof b.action==='string','Choose a tool.')
  const cwd=projectFolder(b.folder)
  checkProject(providers.dir,cwd)
  const opts={cwd,windowsHide:true,timeout:12000,maxBuffer:512000,signal}
  if(b.op==='git'){
    check(Object.hasOwn(views,b.action),'Choose a Git view.')
    check(fs.existsSync(git),'Install Git for Windows first.')
    const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}
    for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR'])delete env[key]
    try{
      const args=['--no-pager','-c','core.fsmonitor=false','-c','color.ui=false','-c','core.hooksPath=NUL','-c','diff.ignoreSubmodules=all',...views[b.action]]
      const {stdout}=await run(git,args,{...opts,env})
      return {folder:cwd,output:stdout.trimEnd()||'No changes.'}
    }catch(e){
      throw new Notice(e.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'Output is too large. Open Git Bash for the full view.':'Git could not read this folder. Check the repository, ownership and history.')
    }
  }
  check(b.op==='open'&&b.confirm===true&&Object.hasOwn(tools,b.action)&&tools[b.action],'Choose an installed tool and confirm.')
  // A fixed launcher gives the new shell its own visible console and keyboard.
  // The dashboard supplies no executable path, command text or shell arguments.
  const args={powershell:'-NoProfile',bash:'--login -i',cmd:'/d',wsl:'',code:'--new-window .',claude:'',codex:''}
  const script="$ErrorActionPreference='Stop';$p=@{FilePath=$env:DC_TOOL;WorkingDirectory=$env:DC_FOLDER};if($env:DC_ARGS){$p.ArgumentList=$env:DC_ARGS};Start-Process @p"
  const env={...process.env,DC_FOLDER:cwd,DC_TOOL:tools[b.action],DC_ARGS:args[b.action]}
  if(b.action==='bash')env.CHERE_INVOKING='1'
  delete env.ELECTRON_RUN_AS_NODE
  try{
    await run(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{...opts,env,cwd:system})
    return {opened:true}
  }catch{throw new Notice('Launch failed. Check the tool installation and folder.')}
}
