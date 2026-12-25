import {spawn} from 'node:child_process'
import path from 'node:path'
import {check,Notice} from './providers.mjs'

const models=Object.freeze(['deepseek-flash','deepseek-v4-pro'])
const endpoint='https://api.deepseek.com/chat/completions'
const vaultError='Windows Credential Manager is unavailable for this Windows user.'
const validKey=key=>typeof key==='string' && /^sk-[A-Za-z0-9_-]{12,509}$/.test(key)

// A single generic credential, persisted for the current Windows user on this PC.
// The script and command line are static. Only the child's private pipes carry a key.
const script=`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DualConsoleKey {
    const string Target = "DualConsole/DeepSeek/API";
    const uint Generic = 1, LocalMachine = 2;
    const int NotFound = 1168;
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Credential {
        public uint Flags, Type;
        public string TargetName, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias, UserName;
    }
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    static extern bool CredWriteW(ref Credential value, uint flags);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    static extern bool CredReadW(string name, uint type, uint flags, out IntPtr value);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    static extern bool CredDeleteW(string name, uint type, uint flags);
    [DllImport("advapi32.dll", ExactSpelling=true)]
    static extern void CredFree(IntPtr value);

    public static void Run() {
        string action = Console.ReadLine();
        if (action == "set") {
            string key = Console.In.ReadToEnd();
            var value = new Credential {
                Type = Generic, TargetName = Target, UserName = "DeepSeek", Persist = LocalMachine,
                CredentialBlobSize = (uint)(2*key.Length), CredentialBlob = Marshal.StringToHGlobalUni(key)
            };
            try {
                if (!CredWriteW(ref value, 0)) throw new InvalidOperationException();
            } finally { Marshal.ZeroFreeGlobalAllocUnicode(value.CredentialBlob); }
            Console.Write("saved");
            return;
        }
        if (action == "clear") {
            if (!CredDeleteW(Target, Generic, 0) && Marshal.GetLastWin32Error() != NotFound)
                throw new InvalidOperationException();
            Console.Write("cleared");
            return;
        }
        if (action != "status" && action != "get") throw new InvalidOperationException();
        IntPtr ptr;
        if (!CredReadW(Target, Generic, 0, out ptr)) {
            if (Marshal.GetLastWin32Error() != NotFound) throw new InvalidOperationException();
            Console.Write("missing");
            return;
        }
        try {
            var value = (Credential)Marshal.PtrToStructure(ptr, typeof(Credential));
            uint size = value.CredentialBlobSize;
            if (size == 0 || size > 1024 || size % 2 != 0) throw new InvalidOperationException();
            if (action == "status") Console.Write("present");
            else Console.Write(Marshal.PtrToStringUni(value.CredentialBlob, (int)size/2));
        } finally { CredFree(ptr); }
    }
}
'@
[DualConsoleKey]::Run()
`

function windowsKey(action,key='',signal){
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(new Notice(vaultError))
    if(process.platform!=='win32')return fail()
    const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
    const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:15000,signal
    })
    let result=''
    child.on('error',fail)
    child.stdin.on('error',fail)
    child.stdout.on('error',fail)
    child.stdout.on('data',chunk=>{
      result+=chunk
      if(result.length>1024){child.kill();fail()}
    })
    child.on('close',code=>code===0?resolve(result):fail())
    child.stdin.end(action+'\n'+key)
  })
}

function stats(usage){
  const {prompt_tokens:input,completion_tokens:output,prompt_cache_hit_tokens:cached=null}=usage||{}
  const count=n=>Number.isSafeInteger(n)&&n>=0
  if(!count(input)||!count(output)||(cached!==null&&(!count(cached)||cached>input)))return null
  return {input,output,cached}
}

async function readReply(response){
  if(!response.ok){
    await response.body?.cancel()
    const messages={
      401:'DeepSeek rejected the saved key.',
      402:'Check your DeepSeek API balance.',
      429:'DeepSeek is rate limiting requests. Try again later.'
    }
    throw new Notice(messages[response.status]||'DeepSeek could not complete this request.')
  }
  let size=0
  const chunks=[]
  for await(const chunk of response.body){
    size+=chunk.byteLength
    check(size<=2*1024*1024,'DeepSeek returned too much data.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

// Explicit dependencies keep offline tests separate from the Windows vault and API.
export function createDeepseek(vault,request){
  async function deepseekStatus(){
    try{
      const state=await vault('status')
      check(state==='present'||state==='missing',vaultError)
      const ready=state==='present'
      return {installed:true,ready,models,detail:ready?'API key saved. Verified when you send.':'Add a DeepSeek API key.'}
    }catch{
      return {installed:false,ready:false,models,detail:vaultError}
    }
  }
  async function setDeepseekKey(key){
    check(key===''||validKey(key),'Enter a valid DeepSeek API key.')
    const clear=key===''
    try{
      const state=await vault(clear?'clear':'set',key)
      check(state===(clear?'cleared':'saved'),vaultError)
    }catch{throw new Notice(vaultError)}
  }
  async function askDeepseek(model,prompt,signal){
    check(models.includes(model),'Choose an available DeepSeek model.')
    check(typeof prompt==='string'&&prompt.trim()&&prompt.length<=64000,'Enter a shorter, nonempty prompt.')
    const timeout=AbortSignal.timeout(900000)
    const stop=signal?AbortSignal.any([signal,timeout]):timeout
    try{
      stop.throwIfAborted()
      const key=await vault('get','',stop)
      stop.throwIfAborted()
      check(validKey(key),'Add a DeepSeek API key in Settings.')
      const response=await request(endpoint,{
        method:'POST',signal:stop,redirect:'error',
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({model,messages:[{role:'user',content:prompt}],stream:false})
      })
      const data=await readReply(response)
      stop.throwIfAborted()
      const choice=data?.choices?.[0]
      const answer=choice?.message?.content
      check(choice?.finish_reason==='stop'&&typeof answer==='string'&&answer.trim()&&answer.length<=32000
        &&!answer.includes(key),'DeepSeek did not return a complete text reply.')
      return {answer:answer.trim(),actual:models.includes(data.model)?data.model:model,stats:stats(data.usage)}
    }catch(error){
      if(stop.aborted)throw new Notice(timeout.aborted?'DeepSeek timed out.':'DeepSeek request cancelled.')
      if(error instanceof Notice)throw error
      throw new Notice('Could not get a reply from DeepSeek.')
    }
  }
  return {deepseekStatus,setDeepseekKey,askDeepseek}
}

export const {deepseekStatus,setDeepseekKey,askDeepseek}=createDeepseek(windowsKey,fetch)
