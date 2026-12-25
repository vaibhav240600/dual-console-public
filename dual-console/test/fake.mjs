import {tempDir} from './temp-dir.mjs'
import {Notice,defaults} from '../providers.mjs'
import {setTimeout as delay} from 'node:timers/promises'
export class Fake {
  dir=tempDir('dual-test-provider-')
  calls=[]
  loginCount=0
  failures=new Set()
  version=1
  list(){return [{id:'default',label:'Default'},{id:'123456789abcdef0',label:'Studio'}]}
  status(k,id){return {signed:true,stamp:k+id+this.version,mask:id==='default'?'ma•••@example.com':'of•••@example.org',models:defaults[k]}}
  async ask(k,id,model,effort,text,signal) {
    const data=JSON.parse(text.split('\n').at(-1))
    this.calls.push({k,id,model,effort,data})
    if(this.failures.has(k))throw new Notice('Simulated interruption')
    await delay(data.question==='slow'?5000:35,null,{signal})
    if(data.question==='change')this.version++
    return {answer:data.codex?'Together: '+data.codex+' / '+data.claude:k+' reply to '+data.question,actual:model}
  }
}
