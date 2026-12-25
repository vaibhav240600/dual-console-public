import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {setImmediate as tick} from 'node:timers/promises'

const source=file=>readFileSync(new URL('../public/'+file,import.meta.url),'utf8')
const app=source('app.js')
const bridge=app.slice(app.indexOf("let gatewayOrigin="),app.indexOf("window.addEventListener('pageshow'"))
const html=source('index.html')
const origin='vscode-webview://local-dashboard'
function setup(){
  const sent=[],calls=[],nodes={},events={},reports=[]
  const $=key=>nodes[key]??=( {
    value:'',maxLength:64000,textContent:'',hidden:true,open:false,
    focus(){},click(){return this.onclick?.()},showModal(){this.open=true},
    close(){this.open=false;this.onclose?.()},replaceChildren(){this.value=this.textContent=''}
  })
  const all=key=>key==='#panelImport textarea'?['#panelQuestion','#panelCodex','#panelClaude'].map($):[]
  const parent={postMessage:(msg,to)=>sent.push(JSON.parse(JSON.stringify({msg,to})))}
  const context=vm.createContext({
    document:{querySelector:$,querySelectorAll:all},
    window:{parent,addEventListener:(k,v)=>events[k]=v},$,all,AbortController,
    mode:'both',ids:['codex','claude'],names:{codex:'Codex',claude:'Claude'},busy:false,
    attached:[],readingFiles:0,accountsBusy:false,loading:false,pendingPrefs:Promise.resolve(),turn:null,
    fresh(){},controls(){},changeMode(){},state(){},focusTurn(){},render(){},papers:{},sessionTitle:'',
    field:(k,s)=>$(k+'-'+s),clearTimeout,setTimeout,clearInterval,setInterval,confirm:()=>true,tell:m=>reports.push(m),
    options:(model,items,selected)=>{model.value=selected||items[0]?.[0]||''},
    api:async(route,b)=>{
      calls.push({route,...b})
      return b.op==='status'?{models:['other','deepseek-r1:7b','deepseek-r1:1.5b'],ready:true}:{answer:'Offline result'}
    }
  })
  vm.runInContext(source('extras.js'),context)
  vm.runInContext(bridge,context)
  const incoming=(data,from=origin,source=parent)=>events.message({data,origin:from,source})
  return {context,$,incoming,sent,calls,reports}
}
test('panel bridge uses a trusted parent, sends the exact draft and never submits to a model',()=>{
  const {$,context,incoming,sent,calls,reports}=setup()
  const hello={type:'dual-console/hello'}
  incoming(hello,'https://example.org')
  incoming(hello,origin,{})
  assert.equal(sent.length,0)
  assert.equal($('#gateway').hidden,true)
  incoming(hello)
  assert.equal($('#gateway').hidden,false)
  assert.equal(sent.length,1)
  const draft='one &session=x\n"α + β" # | % '
  $('#prompt').value=draft
  context.attached.push({name:'test.txt'})
  $('#gateway').click()
  assert.equal(sent.length,1)
  assert.match(reports.at(-1),/text only/)
  context.attached.length=0
  context.confirm=()=>false
  $('#gateway').click()
  assert.equal(sent.length,1)
  context.confirm=()=>true
  $('#gateway').click();$('#gateway').click()
  assert.equal(sent.length,2)
  assert.deepEqual(sent.at(-1),{to:origin,msg:{type:'dual-console/gateway',targets:['claude','codex'],text:draft}})
  const result={type:'dual-console/gateway-result',results:{claude:'opened',codex:'missing'}}
  incoming(result)
  assert.match(reports.at(-1),/Codex extension missing/)
  context.mode='codex'
  $('#gateway').click()
  assert.deepEqual(sent.at(-1).msg.targets,['codex'])
  incoming(result)
  $('#prompt').value='m'.repeat(15001)
  $('#gateway').click()
  assert.equal(sent.length,3)
  assert.deepEqual(calls,[])
})
test('VS Code receives acceptance while the local confirmation is still open',async()=>{
  const {$,context,incoming,sent}=setup()
  context.runCommand=()=>{$('#commandConfirm').open=true;return new Promise(()=>{})}
  incoming({type:'dual-console/command',command:'new'})
  await tick()
  assert.deepEqual(sent[0].msg,{type:'dual-console/command-result',command:'new',ok:true})
  incoming({type:'dual-console/command',command:'unknown'})
  await tick()
  assert.equal(sent.length,1)
})
test('local only uses a separate draft and never includes other turns or a remote model',async()=>{
  const {$,context,calls}=setup()
  $('#prompt').value='main draft'
  context.openLocalChat()
  await tick()
  assert.equal($('#privateDraft').value,'')
  $('#privateDraft').value='local prompt'
  await $('#privateSend').click()
  assert.deepEqual(calls,[{route:'extras',op:'status',id:'local'},
    {route:'extras',op:'ask',id:'local',solo:true,consent:true,model:'deepseek-r1:1.5b',question:'local prompt'}])
  assert.equal($('#privateAnswer').textContent,'Offline result')
  $('#localChat').close()
  assert.equal($('#privateDraft').value,'')
  assert.equal($('#privateAnswer').textContent,'')
  assert.equal($('#prompt').value,'main draft')
})
test('pasting two panel replies prepares a comparison without saving or auto-combining',()=>{
  const {$,context,calls}=setup()
  $('#prompt').value='Question'
  context.openPanelReplies()
  $('#panelCodex').value='One'
  $('#panelShow').click()
  assert.equal(context.turn,null)
  $('#panelClaude').value='Two'
  $('#panelShow').click()
  assert.equal(context.turn.question,'Question')
  assert.equal(context.turn.persist,false)
  assert.deepEqual(context.papers,{codex:'One',claude:'Two'})
  assert.equal($('#panelCodex').value,'')
  assert.equal(calls.length,0)
})
test('dashboard markup includes each new control once and loads the scripts in order',()=>{
  for(const id of ['gateway','privateDraft','privateModel','privateRefresh','privateAnswer','privateSend','localChat','panelImport','panelQuestion','panelCodex','panelClaude','panelShow']){
    assert.equal(html.split('id="'+id+'"').length,2,id)
  }
  assert.ok(html.indexOf('src="/extras.js"')<html.indexOf('src="/app.js"'))
})

test('VS Code settings require a handshake, reject sensitive keys, ignore stale revisions and defer during a request',async()=>{
  const {context,incoming,sent}=setup()
  const settings=source('settings.js')
  vm.runInContext(settings.slice(settings.indexOf('const hostKeys='),settings.indexOf('function applyPreferences(')),context)
  const applied=[]
  context.applyPreferences=p=>applied.push({...p})
  context.prefs=()=>({})
  context.settingsPanel={open:false}
  const msg={type:'dual-console/settings',rev:1,values:{mode:'claude',theme:'dark',save:true,auto:true,carry:true,memory:true,editor:'other',motion:'true'}}
  incoming(msg)
  await tick()
  assert.equal(sent.length,0)
  incoming({type:'dual-console/hello'})
  context.busy=true
  incoming(msg)
  await tick()
  assert.deepEqual(sent.at(-1).msg,{type:'dual-console/settings-applied',rev:1,accepted:['mode','theme'],rejected:['save','auto','carry','memory','editor','motion']})
  assert.equal(applied.length,0)
  context.busy=false
  context.flushHostSettings()
  assert.deepEqual(applied,[{mode:'claude',theme:'dark'}])
  incoming({...msg,values:{theme:'light'}})
  await tick()
  assert.equal(applied.length,1)
  incoming({...msg,rev:2,values:{motion:false,lean:'quality'}})
  await tick()
  assert.deepEqual(applied.at(-1),{motion:false,lean:'quality'})
  incoming({...msg,rev:3,values:{}})
  await tick()
  assert.deepEqual(applied.at(-1),{})
  assert.equal(sent.filter(s=>s.msg.type==='dual-console/settings-changed').length,0)
})

test('note selection is bounded, uses literal text, and clears when closing including pending file reads',async()=>{
  const {$,context,calls}=setup()
  context.openLocalChat()
  await tick()
  const read=text=>$('#privateFile').onchange({target:{files:[{name:'sample.md',size:300,text}]}})
  $('#privateDraft').value='Where is Kullu?'
  await read(async()=>['first','second','third','fourth','Kullu is in Himachal.'].join('\n\n'))
  assert.match($('#notePreview').textContent,/Kullu is in Himachal/)
  assert.doesNotMatch($('#notePreview').textContent,/fourth/)
  await $('#privateSend').click()
  assert.equal(calls.at(-1).id,'local')
  assert.match(calls.at(-1).question,/Kullu is in Himachal/)
  let finish
  const pending=read(()=>new Promise(resolve=>{finish=resolve}))
  $('#localChat').close()
  finish('late note')
  await pending
  assert.equal(context.previewNote(),'')
  assert.equal($('#notePreview').textContent,'')
})
