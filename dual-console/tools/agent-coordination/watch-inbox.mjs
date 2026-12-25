import {readFileSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {setTimeout as pause} from 'node:timers/promises'
const {values:{file,after,minutes}}=parseArgs({options:{file:{type:'string'},after:{type:'string'},minutes:{type:'string',default:'30'}}})
const end=Date.now()+Math.min(30,Number(minutes))*60000
while(Date.now()<end) {
 const raw=readFileSync(file,'utf8')
 const ids=[...raw.matchAll(/^End: ((?:claude|codex)-\d{8}T\d{6}Z-\d{3})\s*$/gm)].map(m=>m[1])
 if(after&&!ids.includes(after))throw Error('Unknown checkpoint')
 const unseen=ids.slice(after?ids.indexOf(after)+1:0)
 if(unseen.length){console.log(unseen.join('\n'));break}
 await pause(2000)
}
