import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {compileFunction} from 'node:vm'

// Run the real 2D path against a controlled display clock. No browser or network.
function tide(){
  const handlers={},dataset={theme:'dark'}
  let now=0,frame,pixels
  const listen=(name,fn)=>{handlers[name]=fn}
  const ctx={
    canvas:{},drawImage(){},
    createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
    putImageData:img=>{pixels=img.data}
  }
  const els={
    tide:{getContext:type=>type==='2d'?ctx:null,dataset:{}},
    reflection:{getContext:()=>ctx},motion:{setAttribute(){}},
    prompt:{addEventListener:listen,get value(){throw Error('Read prompt text')}}
  }
  const document={getElementById:id=>els[id],documentElement:{dataset},addEventListener:listen}
  const window={addEventListener:listen}
  const reduced={matches:false,addEventListener:listen}
  const bindings={
    window,document,matchMedia:()=>reduced,
    requestAnimationFrame:fn=>{frame=fn;return fn},
    cancelAnimationFrame:fn=>{if(frame===fn)frame=null},
    MutationObserver:class{
      constructor(fn){this.fn=fn}
      observe(_,options){for(const key of options.attributeFilter)listen(key,this.fn)}
    }
  }
  const draw=compileFunction(readFileSync(new URL('../public/tide.js',import.meta.url),'utf8'),Object.keys(bindings))
  draw(...Object.values(bindings))
  function step(ms){
    now+=ms
    const tick=frame
    frame=null
    tick?.(now)
    return window.__tide
  }
  function input(inputType='insertText'){
    handlers.input({inputType,get data(){throw Error('Read input contents')}})
  }
  return {input,step,handlers,document,reduced,dataset,pixels:()=>pixels.slice(),pause:els.motion.onclick}
}

test('marble loops at rest and responds smoothly to typing without inspecting text',()=>{
  const {step,input,pixels}=tide()
  const initial=step(0),first=pixels()
  for(const kind of ['insertFromPaste','insertFromDrop','insertReplacementText','historyUndo'])input(kind)
  const quarter=step(8000)
  assert.equal(quarter.phase,8000)
  assert.equal(quarter.speed,1)
  assert.notDeepEqual(pixels(),first)
  assert.equal(step(24000).phase,0)
  assert.deepEqual(pixels(),first)
  input()
  const slow=step(125)
  assert.ok(slow.speed>1&&slow.speed<1.1)
  let previous=slow.speed
  for(let frame=0;frame<80;frame++){
    for(let i=0;i<50;i++)input()
    const {speed}=step(16)
    assert.ok(speed<=1.8&&Math.abs(speed-previous)<.06)
    previous=speed
  }
  assert.ok(previous>1.5)
  assert.ok(step(500).speed<previous)
  assert.equal(step(5000).speed,1)
  assert.equal(step(0).frames,initial.frames+86)
})

test('typing opt-out, pause, hidden tab, light theme and reduced motion suppress reaction',()=>{
  const {input,step,handlers,document,reduced,dataset,pause}=tide()
  step(0)
  input('insertCompositionText')
  assert.ok(step(200).speed>1)
  dataset.reactive='off';handlers['data-reactive']()
  const initialPhase=step(0).phase
  input()
  assert.equal(step(100).speed,1)
  assert.equal(step(50).phase,initialPhase+150)
  dataset.reactive='on';handlers['data-reactive']()
  for(const toggle of [
    pause,
    off=>{document.hidden=off;handlers.visibilitychange()},
    off=>{dataset.theme=off?'light':'dark';handlers['data-theme']()},
    off=>{reduced.matches=off;handlers.change()}
  ]){
    step(0)
    input('deleteContentBackward')
    const before=step(100)
    assert.ok(before.speed>1)
    toggle(true)
    input()
    const paused=step(2000)
    assert.equal(paused.speed,1)
    assert.equal(paused.active,false)
    assert.equal(paused.frames,before.frames)
    toggle(false)
    assert.equal(step(100).phase,before.phase)
    assert.equal(step(100).speed,1)
  }
})
