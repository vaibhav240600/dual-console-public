import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {History} from '../history.mjs'

const a='a'.repeat(64), b='b'.repeat(64)
const record = (question='A new idea')=>({
  mode:'both', question,
  answers:{codex:'One', claude:'Two', unified:'Three'},
  meta:{codex:'First',claude:'Second'},
  history:{codex:[{q:'Old',a:'Previous'}],claude:[]}
})
function fixture(t,setup) {
  const dir=mkdtempSync(join(tmpdir(),'dual-history-'))
  const handles=[]
  t.after(()=>{
    handles.forEach(h=>h.close())
    for(const suffix of ['','-wal','-shm','-journal']) rmSync(join(dir,'history.sqlite'+suffix),{force:true})
    rmdirSync(dir)
  })
  if(setup) setup(dir)
  return ()=>{
    const handle=new History(dir)
    handles.push(handle)
    return handle
  }
}

test('persistent exchange returns only known keys and scope-free headers',t=>{
  const open=fixture(t), db=open()
  const input=record('A new  \n idea')
  input.secrets='skip'
  input.answers.archive='skip'
  input.history.codex[0].token='skip'
  input.meta.email='skip'
  input.pinned=true
  const header=db.save(a,input)
  assert.deepEqual(Object.keys(header),['id','title','updated','pinned','sessionId'])
  assert.equal(header.sessionId,header.id)
  assert.equal(header.title,'A new idea')
  assert.equal(header.pinned,false)
  db.close()
  const again=open()
  assert.deepEqual(again.list(a),[header])
  assert.deepEqual(again.get(a,header.id),{...record(input.question),...header})
})
test('query, get, edit, pin, remove and clear cannot cross account boundaries',t=>{
  const db=fixture(t)()
  const row=db.save(a,record())
  db.save(b,record('Different'))
  assert.deepEqual(db.list(b,'new idea'),[])
  assert.throws(()=>db.get(b,row.id))
  assert.throws(()=>db.save(b,{...record(),id:row.id}))
  assert.throws(()=>db.pin(b,row.id,true))
  assert.equal(db.remove(b,row.id),false)
  assert.equal(db.clear(b),1)
  assert.deepEqual(db.list(a),[row])
  assert.deepEqual(db.list(b),[])
})
test('literal case-insensitive search covers question and replies but excludes metadata and context',t=>{
  const db=fixture(t)()
  const row=db.save(a,record('Épisode 100% दिल्ली'))
  for(const s of ['éPISODE','%','दिल्ली','one','TWO','THRee'])assert.deepEqual(db.list(a,s),[row])
  for(const s of ['_','first','Previous',"' OR 1=1 --"])assert.deepEqual(db.list(a,s),[])
})
test('two open windows preserve pins, prevent stale updates and never resurrect deleted items',t=>{
  const open=fixture(t), first=open(), second=open()
  const row=first.save(a,record())
  const next=second.save(a,record('Other'))
  assert.deepEqual(first.list(a),[next,row])
  const before=first.get(a,row.id)
  second.pin(a,row.id,true)
  assert.equal(first.list(a)[0].id,row.id)
  const after=first.save(a,{...before,question:'Updated'})
  assert.equal(after.pinned,true)
  assert(after.updated>before.updated)
  assert.throws(()=>second.save(a,before))
  assert.equal(second.get(a,row.id).question,'Updated')
  assert.equal(first.remove(a,row.id),true)
  assert.throws(()=>second.save(a,{...record(),id:row.id}))
  assert.deepEqual(second.list(a),[next])
  assert.equal(second.clear(a),1)
  assert.throws(()=>first.save(a,{...record(),id:next.id}))
})
test('invalid fields and oversized contexts fail before writing', t=>{
  const db=fixture(t)()
  for(const bad of [{question:'  '},{id:'invented'},{mode:'test'},{question:'q'.repeat(16001)},
    {answers:{claude:'a'.repeat(64001)}},{answers:{unified:{}}},{meta:{codex:'m'.repeat(513)}},
    {history:{claude:Array(4).fill({q:'q',a:'a'})}},
    {history:{codex:[{q:'q',a:'a'.repeat(24000)}]}}])
    assert.throws(()=>db.save(a,{...record(),...bad}))
  assert.throws(()=>db.save('',record()))
  assert.throws(()=>db.clear('not-a-hash'))
  assert.deepEqual(db.list(a),[])
})

test('legacy standalone exchanges become independent sessions without losing pins or content',t=>{
  const id='1'.repeat(32)
  const open=fixture(t,dir=>{
    const legacy=new DatabaseSync(join(dir,'history.sqlite'))
    try{
      legacy.exec(`CREATE TABLE exchanges(
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, title TEXT NOT NULL,
        updated INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL
      ) STRICT`)
      legacy.prepare('INSERT INTO exchanges VALUES(?,?,?,?,?,?)')
        .run(id,a,'First',10,1,JSON.stringify(record('First')))
    } finally {legacy.close()}
  })
  const db=open()
  assert.deepEqual(db.sessions(a),[{id,title:'First',updated:10,pinned:true,count:1}])
  assert.equal(db.get(a,id).sessionId,id)
  const second=db.save(a,{...record('Second'),sessionId:id})
  db.close()
  const again=open()
  assert.deepEqual(again.conversation(a,id).map(x=>x.question),['First','Second'])
  assert.deepEqual(again.sessions(a),[{id,title:'First',updated:second.updated,pinned:true,count:2}])
})

test('session title, pin, order and search reflect all turns across windows',t=>{
  const open=fixture(t), first=open(), second=open()
  const {id}=first.save(a,record('Plot outline'))
  const other=second.save(a,record('Other topic'))
  const follow=second.save(a,{...record('Refine'),sessionId:id,answers:{claude:'ÉCLAIR'}})
  assert.equal(follow.sessionId,id)
  assert.deepEqual(first.sessions(a).map(r=>r.id),[id,other.id])
  first.pin(a,other.id,true)
  assert.deepEqual(second.sessions(a).map(r=>r.id),[other.id,id])
  assert.deepEqual(first.sessions(a,'éclair'),[{id,title:'Plot outline',updated:follow.updated,pinned:false,count:2}])
  assert.deepEqual(first.sessions(a,'REFINE'),first.sessions(a,'éclair'))
  assert.equal(first.sessions(a,'Previous').length,0)
  first.save(a,{...first.get(a,id),answers:{codex:'Updated idea'}})
  assert.deepEqual(second.conversation(a,id).map(r=>r.id),[id,follow.id])
  assert.equal(second.save(a,{...record('Edit'),id:follow.id}).sessionId,id)
  assert.throws(()=>first.save(a,{...record(),id:follow.id,sessionId:other.id}))
})

test('group operations reject foreign, missing, child and deleted roots',t=>{
  const open=fixture(t), db=open(), peer=open()
  const {id}=db.save(a,record())
  const follow=peer.save(a,{...record('Next'),sessionId:id})
  const third=db.save(a,{...record('Last'),sessionId:id})
  const outside=peer.save(b,record())
  const unrelated=peer.save(a,record())
  assert.throws(()=>db.save(b,{...record(),sessionId:id}))
  for(const sessionId of ['bad',null,'f'.repeat(32),follow.id,outside.id])
    assert.throws(()=>db.save(a,{...record(),sessionId}))
  assert.deepEqual(peer.conversation(b,id),[])
  assert.deepEqual(peer.conversation(a,follow.id),[])
  assert.equal(peer.deleteSession(b,id),0)
  assert.equal(peer.deleteSession(a,follow.id),0)
  assert.equal(peer.deleteSession(a,id),3)
  assert.deepEqual(db.conversation(a,id),[])
  assert.throws(()=>db.save(a,{...record(),sessionId:id}))
  assert.throws(()=>db.save(a,{...record(),id:third.id}))
  assert.deepEqual(db.list(a),[unrelated])
  assert.deepEqual(db.list(b),[outside])
})

test('single-item deletion retains later turns, and scope clear covers grouped and standalone items',t=>{
  const db=fixture(t)()
  const root=db.save(a,record('Old root'))
  const follow=db.save(a,{...record('New root'),sessionId:root.id})
  db.save(a,{...record('Next'),sessionId:root.id})
  assert.equal(db.remove(a,root.id),true)
  assert.deepEqual(db.conversation(a,follow.id).map(r=>r.question),['New root','Next'])
  assert.equal(db.sessions(a)[0].count,2)
  assert.throws(()=>db.save(a,{...record(),sessionId:root.id}))
  db.save(a,record('Other'))
  assert.equal(db.clear(a),3)
  assert.deepEqual(db.list(a),[])
})
