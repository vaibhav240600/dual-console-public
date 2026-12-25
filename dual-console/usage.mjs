import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

// Store only numeric quota snapshots for this signed-in account. Never cache a CLI event.
export function claudeSnapshot(dir,partition,incoming=[],now=Date.now()){
  if(!/^[a-f0-9]{64}$/.test(partition||''))return incoming
  const file=path.join(dir,'usage-'+partition+'.json')
  const readings=new Map()
  function accept({minutes,used,reset,at}={}){
    if(![300,10080].includes(minutes)||!Number.isFinite(used)||used<0||used>100)return
    if(!Number.isSafeInteger(at)||at>now||now-at>=3600000)return
    if(reset!==null&&(!Number.isSafeInteger(reset)||reset*1000<=now))return
    readings.set(minutes,{minutes,used,reset,at})
  }
  try{
    const rows=JSON.parse(fs.readFileSync(file,'utf8'))
    if(Array.isArray(rows))for(const row of rows)accept(row)
  }catch{}
  for(const row of incoming)accept({...row,at:now})
  const result=[...readings.values()].sort((a,b)=>a.minutes-b.minutes)
  if(incoming.length){
    const temp=file+'.'+randomUUID()
    try{
      fs.writeFileSync(temp,JSON.stringify(result),{flag:'wx',mode:0o600})
      fs.renameSync(temp,file)
    }catch{} // Failure to cache a meter must never discard an answer.
  }
  return result
}

// Dashboard payloads contain only the counters we display, never the raw API reply.
const count = n => Number.isSafeInteger(n) && n >= 0

export function codexLimits(result) {
  const buckets = result?.rateLimitsByLimitId
  const limits = buckets?.codex ?? result?.rateLimits
  if (!limits || (limits.limitId != null && limits.limitId !== 'codex')) return []
  // A legacy, unnamed snapshot is ambiguous if the server also reports other buckets.
  if (buckets && !buckets.codex && limits.limitId !== 'codex') return []

  const rows = []
  for (const window of [limits.primary, limits.secondary]) {
    if (!window) continue
    const {windowDurationMins: minutes, usedPercent: used, resetsAt} = window
    if (minutes !== 300 && minutes !== 10080) continue
    if (!Number.isFinite(used) || used < 0 || used > 100) continue
    if (rows.some(row => row.minutes === minutes)) continue
    // The wire format is epoch seconds. Discard millisecond timestamps.
    const reset = count(resetsAt) && resetsAt > 0 && resetsAt <= 253402300799 ? resetsAt : null
    rows.push({minutes, used, reset})
  }
  return rows.sort((a, b) => a.minutes - b.minutes)
}

// Ignore model-specific limits, credits and unrecognized units.
export function claudeLimit(info){
  const minutes=info?.rateLimitType==='five_hour'?300:info?.rateLimitType==='seven_day'?10080:0
  if(!minutes||!Number.isFinite(info.utilization)||info.utilization<0||info.utilization>1)return null
  const reset=count(info.resetsAt)&&info.resetsAt>0&&info.resetsAt<=253402300799?info.resetsAt:null
  return {minutes,used:Math.round(info.utilization*1000)/10,reset}
}

// Current Claude Code reports every plan window under unifiedWindows; older builds sent one top-level window.
export function claudeLimits(info){
  const rows=[]
  const windows=info?.unifiedWindows
  if(windows&&typeof windows==='object'){
    for(const [type,minutes] of [['five_hour',300],['seven_day',10080]]){
      const row=claudeLimit({...windows[type],rateLimitType:type})
      if(row&&windows[type])rows.push(row)
    }
  }
  if(!rows.length){const single=claudeLimit(info);if(single)rows.push(single)}
  return rows
}

export function tokenStats(provider, raw) {
  if (provider !== 'codex' && provider !== 'claude') return null
  const usage = raw?.usage ?? raw
  if (!count(usage?.input_tokens) || !count(usage.output_tokens)) return null

  const claude = provider === 'claude'
  const cached = (claude ? usage.cache_read_input_tokens : usage.cached_input_tokens) ?? null
  if (cached !== null && !count(cached)) return null
  let input = usage.input_tokens
  if (claude) {
    // Claude reports new, cache-read and cache-write input separately. Codex includes all three.
    const writes = usage.cache_creation_input_tokens ?? 0
    if (!count(writes)) return null
    input += (cached ?? 0) + writes
    if (!count(input)) return null
  } else if (cached > input) return null
  return {input, output: usage.output_tokens, cached}
}
