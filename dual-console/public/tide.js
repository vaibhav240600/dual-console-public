// Local marble. A full orbit takes 32 seconds at rest, independent of refresh rate.
'use strict'
;(()=>{
  let canvas=document.getElementById('tide')
  let seed=783745
  const table=Float32Array.from({length:65536},()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296))
  const mix=(a,b,t)=>a+(b-a)*t
  function noise(x,y){
    const X=Math.floor(x),Y=Math.floor(y)
    const u=x-X,v=y-Y,tx=u*u*(3-2*u),ty=v*v*(3-2*v)
    const k=(X+Y*237)&65535
    return mix(mix(table[k],table[(k+1)&65535],tx),mix(table[(k+237)&65535],table[(k+238)&65535],tx),ty)
  }
  function fb(x,y){
    let f=0,a=.56
    for(let n=0;n<5;n++){
      f+=noise(x,y)*a
      const tmp=x*1.64+y*1.22
      y=1.64*y-x*1.22+4.6;x=tmp+9.1;a*=.49
    }
    return f
  }
  // The four channels store noise at different origins, never a finished image.
  // Each fragment traces a changing path through three layers of this field.
  function gpu(gl){
    function shader(type,source){
      const s=gl.createShader(type)
      gl.shaderSource(s,source);gl.compileShader(s)
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s))
      return s
    }
    const program=gl.createProgram()
    gl.attachShader(program,shader(gl.VERTEX_SHADER,`#version 300 es
      uniform bool rightSide;
      out vec2 uv;
      void main(){
        vec2 v=vec2((gl_VertexID<<1)&2, gl_VertexID&2);
        uv=rightSide?vec2(1.-v.x,v.y):vec2(v.x,1.-v.y);
        gl_Position=vec4(v*2.-1.,0.,1.);
      }`))
    gl.attachShader(program,shader(gl.FRAGMENT_SHADER,`#version 300 es
      precision highp float;
      uniform sampler2D currents;
      uniform vec4 orbit;
      uniform bool rightSide;
      in vec2 uv;
      out vec4 color;
      vec4 turbulence(vec2 p){
        return texture(currents,(p-vec2(0.,1.))/7.);
      }
      void main(){
        vec2 p=vec2(1.44,2.22)+uv*vec2(1.45,2.65);
        vec2 a=orbit.xy, b=orbit.zw;
        // Carry both banks across the screen together while their edges curl locally.
        vec2 drift=vec2(.14*a.y+.055*b.y,.17*b.y-.08*a.y);
        vec2 shear=(uv.yx-.5)*vec2(.18*b.y,-.23*a.y);
        p+=shear+(rightSide?-drift:drift);
        vec2 q=turbulence(p+.19*a+.04*b.yx).rg;
        float m=turbulence(p+q*vec2(2.1,1.75)+.13*a.yx).b;
        float n=turbulence(p+q.yx*vec2(2.3,1.7)-.12*a+.06*b).a;
        float f=turbulence(p*vec2(1.30,1.)+vec2(m,n)*vec2(2.25,1.8)+.15*a-.05*b).b;
        float contour=exp(-abs(f-.54)*15.);
        float ridge=pow(.5+.5*cos(132.*f+8.*m),4.)*.44;
        float vein=.25*pow(.5+.5*cos(40.*f+9.*n),5.);
        float z=clamp(contour*(.50+ridge+vein)+.15*vein,0.,1.);
        float glint=z*z*z*max(0.,(m-.42)*2.3);
        vec3 marble=vec3(3.,9.,23.)+f*vec3(0.,12.,18.)+z*vec3(5.,110.,170.)+glint*vec3(85.,33.,48.);
        color=vec4(mix(marble,vec3(7.,20.,41.),smoothstep(.61,1.,uv.x))/255.,1.);
      }`))
    gl.linkProgram(program)
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program))
    gl.useProgram(program)
    const size=512,field=new Uint8ClampedArray(size*size*4)
    for(let j=0;j<size;j++)for(let i=0;i<size;i++){
      const x=(i+.5)*7/size,y=1+(j+.5)*7/size,k=(j*size+i)*4
      field[k]=255*fb(x+4,y+3);field[k+1]=255*fb(x+17,y-6)
      field[k+2]=255*fb(x,y);field[k+3]=255*fb(x+5,y)
    }
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,size,size,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(field.buffer))
    const side=gl.getUniformLocation(program,'rightSide'),orbit=gl.getUniformLocation(program,'orbit')
    gl.clearColor(7/255,20/255,41/255,1)
    let span
    function resize(){
      const ratio=Math.min(1.25,devicePixelRatio,2100/innerWidth,1300/innerHeight)
      canvas.width=Math.max(2,Math.round(innerWidth*ratio))
      canvas.height=Math.max(1,Math.round(innerHeight*ratio))
      span=Math.min(Math.floor(canvas.width/2),Math.round(Math.max(370,innerWidth*.34,(innerWidth-1250)/1.24)*ratio))
    }
    function draw(t){
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform4f(orbit,Math.cos(t)-1,Math.sin(t),Math.cos(2*t)-1,Math.sin(2*t))
      for(let edge=0;edge<2;edge++){
        gl.viewport(edge*(canvas.width-span),0,span,canvas.height)
        gl.uniform1i(side,edge)
        gl.drawArrays(gl.TRIANGLES,0,3)
      }
    }
    canvas.dataset.renderer='webgl2'
    return {draw,resize}
  }
  // Lower resolution for machines where hardware acceleration is unavailable.
  function fallback(){
    const ctx=canvas.getContext('2d',{alpha:false})
    const mirror=document.getElementById('reflection').getContext('2d',{alpha:false})
    const w=288,h=576,pad=96,width=w+2*pad,height=h+2*pad
    const pixels=new Uint32Array(width*height)
    const dx=new Float32Array(width*height),dy=new Float32Array(width*height)
    const pack=(r,g,b)=>(255<<24)|(Math.min(255,b)<<16)|(Math.min(255,g)<<8)|r
    for(let j=0;j<height;j++)for(let i=0;i<width;i++){
      const p=j*width+i,x=(i-pad)*1.45/w+1.44,y=(j-pad)*2.65/h+2.22
      const u=fb(x+4,y+3),v=fb(x+17,y-6)
      const m=fb(x+u*2.1,y+v*1.75),n=fb(x+v*2.3+5,y+u*1.7)
      const f=fb(x*1.3+m*2.25,y+n*1.8)
      const contour=Math.exp(-Math.abs(f-.54)*15)
      const ridge=Math.pow(.5+.5*Math.cos(132*f+8*m),4)*.44
      const vein=.25*Math.pow(.5+.5*Math.cos(40*f+9*n),5)
      const z=Math.max(0,Math.min(1,contour*(.5+ridge+vein)+.15*vein))
      const glint=z*z*z*Math.max(0,(m-.42)*2.3)
      pixels[p]=pack(3+z*5+glint*85,9+f*12+z*110+glint*33,23+f*18+z*170+glint*48)
      dx[p]=(u-.48)*38;dy[p]=(v-.45)*44
    }
    canvas.width=mirror.canvas.width=w
    canvas.height=mirror.canvas.height=h
    const buffer=ctx.createImageData(w,h),dest=new Uint32Array(buffer.data.buffer)
    const sx=new Float32Array(h),sy=new Float32Array(w)
    function draw(t){
      const c=Math.cos(t),s=Math.sin(t),c2=Math.cos(2*t),s2=Math.sin(2*t)
      const driftX=17*s+7*s2,driftY=22*s2-6*s
      for(let y=0;y<h;y++)sx[y]=driftX+Math.sin(y*.017+t)*12+Math.sin(y*.035-2*t)*4
      for(let x=0;x<w;x++)sy[x]=driftY+Math.sin(x*.019-t)*15
      for(let y=0;y<h;y++){
        const row=(y+pad)*width+pad
        for(let x=0;x<w;x++){
          const p=row+x
          const ix=Math.round(sx[y]+dx[p]*c+dy[p]*s*.5)
          const iy=Math.round(sy[x]+dy[p]*s2+dx[p]*c2*.42)
          dest[y*w+x]=pixels[p+ix+iy*width]
        }
      }
      ctx.putImageData(buffer,0,0)
      mirror.drawImage(canvas,0,0)
    }
    canvas.dataset.renderer='canvas2d'
    return {draw,resize(){}}
  }
  const btn=document.getElementById('motion')
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let animated=!reduced.matches,phase=0,previous=null,handle,frames=0,renderer
  const active=()=>animated&&!document.hidden&&document.documentElement.dataset.theme==='dark'
  // Use only a bounded, fading activity level. Never inspect the text or store events.
  const edits=new Set(['insertText','insertCompositionText','deleteContentBackward','deleteContentForward'])
  let activity=0,speed=1
  document.getElementById('prompt')?.addEventListener('input',({inputType})=>{
    if(active()&&document.documentElement.dataset.reactive!=='off'&&edits.has(inputType))activity=Math.min(1,activity+.22)
  })
  function advance(ms){
    const before=speed
    if(activity>0){
      // Faster attack than release, with a gentle variation along the orbit.
      activity*=Math.exp(-ms/540)
      const target=1+activity*(.72+.08*Math.sin(phase*Math.PI/4000))
      speed=mix(speed,target,1-Math.exp(-ms/(target>speed?220:480)))
      if(activity<.001&&speed<1.002){activity=0;speed=1}
    }
    phase=(phase+ms*(before+speed)/2)%32000
  }
  function draw(){
    renderer.draw(phase*Math.PI/16000)
    frames++
  }
  function tick(now){
    if(!active())return
    if(previous!==null)advance(now-previous)
    previous=now
    draw()
    handle=requestAnimationFrame(tick)
  }
  function resume(){
    cancelAnimationFrame(handle)
    previous=null;activity=0;speed=1
    btn.title=animated?'Pause background':'Play background'
    btn.setAttribute('aria-label',btn.title)
    btn.setAttribute('aria-pressed',String(animated))
    btn.textContent=animated?'Ⅱ':'▶'
    if(active())handle=requestAnimationFrame(tick)
  }
  function resize(){
    renderer.resize()
    draw()
  }
  function useFallback(){
    if(gl){
      // A canvas already bound to WebGL cannot acquire a 2D context.
      const fresh=canvas.cloneNode(false)
      canvas.replaceWith(fresh);canvas=fresh
    }
    renderer=fallback()
    resize();resume()
  }
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false})
  try{
    if(!gl)useFallback()
    else{
      renderer=gpu(gl)
      resize();resume()
      canvas.addEventListener('webglcontextlost',useFallback,{once:true})
    }
  }catch(error){
    if(!gl)throw error
    useFallback()
  }
  // Read-only counters for comparing draw cadence with the browser's frame clock.
  Object.defineProperty(window,'__tide',{get:()=>({frames,phase,speed,renderer:canvas.dataset.renderer,active:active()})})
  btn.onclick=()=>{animated=!animated;resume()}
  reduced.addEventListener('change',()=>{animated=!reduced.matches;resume()})
  new MutationObserver(resume).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-reactive']})
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('resize',resize)
})()
