import {createHash,randomUUID} from 'node:crypto'

const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

// One-use handles are local to this dashboard server. Browser-provided CLI IDs
// are never used to load a session. A stale handle starts a bounded new thread.
export class NativeThreads {
  #handles=new Map()
  take(handle,scope,history){
    const entry=this.#handles.get(handle)
    if(!entry||!history?.length||entry.key!==fingerprint([scope,history]))return
    this.#handles.delete(handle)
    return entry.id
  }
  add(id,scope,history,question,answer){
    if(typeof id!=='string'||!uuid.test(id))return
    const ticket=randomUUID()
    if(this.#handles.size>=512)this.#handles.delete(this.#handles.keys().next().value)
    this.#handles.set(ticket,{id,key:fingerprint([scope,[...history,{q:question,a:answer}]])})
    return {id,ticket}
  }
  clear(){this.#handles.clear()}
}
