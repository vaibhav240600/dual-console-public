import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Notice} from '../providers.mjs'
import {LIMITS, normalizeNotes, notesHash, sourceHash, buildContext, linkAfter,
  summaryPrompt, acceptSummary, summaryStillValid, summaryId} from '../context.mjs'

const T=(seq,q,codex,claude,rev=1)=>({seq,rev,q,answers:{...(codex!=null?{codex}:{}),...(claude!=null?{claude}:{})}})
const chat=n=>Array.from({length:n},(_,i)=>T(i+1,'Question '+(i+1),'Codex answer '+(i+1),'Claude answer '+(i+1)))
const size=x=>JSON.stringify(x).length
const allSeqs=cov=>[...cov.native,...cov.verbatim,...cov.partial,...cov.model,...cov.omitted]
// A native link exactly as the server would hold it after Claude's session took part in every turn of `turns`.
function linked(turns,provider='claude',notes=''){
  let next=buildContext({provider,question:'x',turns:[],notes,nativeEnabled:true}).next
  for(const t of turns)next=linkAfter(next,{seq:t.seq,rev:t.rev})
  return {...next,peerThrough:turns.length?turns.at(-1).seq-1:0}
}

test('normalizeNotes cleans text and rejects over-length notes instead of cutting them',()=>{
  const r=normalizeNotes('  Keep \u0007dark navy\r\ntheme\t \n')
  assert.equal(r.text,'Keep dark navy\ntheme')
  assert.equal(r.chars,r.text.length)
  assert.equal(normalizeNotes('e\u0301').text,'\u00e9')
  assert.throws(()=>normalizeNotes('x'.repeat(LIMITS.notes+1)),Notice)
  assert.throws(()=>normalizeNotes(42),Notice)
})

test('notesHash treats an empty note as a distinct, stable state',()=>{
  assert.equal(notesHash(''),notesHash(''))
  assert.notEqual(notesHash(''),notesHash('a'))
  assert.match(notesHash('a'),/^[0-9a-f]{64}$/)
})

test('nativeEnabled=false always replays, even with a link',()=>{
  const turns=chat(2)
  const r=buildContext({provider:'claude',question:'next',turns,link:linked(turns),nativeEnabled:false})
  assert.equal(r.mode,'replay')
  assert.equal(r.context.previous.length,2)
})

test('a brand-new native chat seeds without a recovery reason',()=>{
  const r=buildContext({provider:'codex',question:'hi',turns:[],nativeEnabled:true})
  assert.equal(r.mode,'seed');assert.equal(r.reason,'new')
  assert.equal(r.context.previous,undefined)
})

test('a lost link seeds the full context and names the reason',()=>{
  const r=buildContext({provider:'codex',question:'next',turns:chat(3),nativeEnabled:true})
  assert.equal(r.mode,'seed');assert.equal(r.reason,'no-link')
  assert.deepEqual(r.context.previous.map(p=>p.seq),[1,2,3])
})

test('a valid link resumes without replaying previous turns',()=>{
  const turns=chat(3)
  const r=buildContext({provider:'claude',question:'next',turns,link:linked(turns),nativeEnabled:true})
  assert.equal(r.mode,'resume')
  assert.equal(r.context.previous,undefined)
  assert.deepEqual(r.coverage.native,[1,2,3])
})

test('resume seeds when an own earlier turn was regenerated',()=>{
  const turns=chat(3),link=linked(turns)
  turns[1]={...turns[1],rev:2,answers:{...turns[1].answers,claude:'edited'}}
  const r=buildContext({provider:'claude',question:'next',turns,link,nativeEnabled:true})
  assert.equal(r.mode,'seed');assert.equal(r.reason,'diverged')
})

test('resume seeds when an own earlier turn was deleted',()=>{
  const turns=chat(3),link=linked(turns)
  const r=buildContext({provider:'claude',question:'next',turns:[turns[0],turns[2]],link,nativeEnabled:true})
  assert.equal(r.mode,'seed');assert.equal(r.reason,'diverged')
})

test('resume seeds when the provider has saved turns after the link that its session missed',()=>{
  const turns=chat(2),link=linked(turns)
  const r=buildContext({provider:'claude',question:'next',turns:[...turns,T(3,'Q3','C3','Claude 3')],link,nativeEnabled:true})
  assert.equal(r.mode,'seed');assert.equal(r.reason,'missed')
})

test('an edited peer-only turn the session already saw forces a seed',()=>{
  const prior=[T(1,'old question','old peer answer',null)]
  const seed=buildContext({provider:'claude',question:'q',turns:prior,nativeEnabled:true})
  const edited=[{...prior[0],rev:2,q:'corrected question',answers:{codex:'corrected answer'}}]
  assert.equal(buildContext({provider:'claude',question:'q',turns:edited,nativeEnabled:true,link:seed.next}).reason,'diverged')
  const link=linkAfter(seed.next,{seq:2,rev:1})
  const later=[edited[0],T(2,'q2',null,'a2')]
  assert.equal(buildContext({provider:'claude',question:'q3',turns:later,nativeEnabled:true,link}).reason,'diverged')
  assert.equal(buildContext({provider:'claude',question:'q3',turns:[T(2,'q2',null,'a2')],nativeEnabled:true,link}).reason,'diverged')
})

test('peer-only turns delivered on resume become part of the next link',()=>{
  const turns=chat(2),link=linked(turns)
  const later=[...turns,T(3,'Codex-only Q3','Codex 3',null)]
  const r=buildContext({provider:'claude',question:'q4',turns:later,link,nativeEnabled:true})
  assert.equal(r.mode,'resume')
  const after=linkAfter(r.next,{seq:4,rev:1})
  const saved=[...later,T(4,'q4','c4','a4')]
  assert.equal(buildContext({provider:'claude',question:'q5',turns:saved,link:after,nativeEnabled:true}).mode,'resume')
  const edited=saved.map(t=>t.seq===3?{...t,rev:2}:t)
  assert.equal(buildContext({provider:'claude',question:'q5',turns:edited,link:after,nativeEnabled:true}).reason,'diverged')
})

test('strict asks for a clean seeded session',()=>{
  const turns=chat(2)
  const r=buildContext({provider:'claude',question:'next',turns,link:linked(turns),nativeEnabled:true,strict:true})
  assert.equal(r.mode,'seed');assert.equal(r.reason,'strict')
})

test('resume delivers every peer answer and missed question since the link',()=>{
  const turns=chat(2),link=linked(turns) // peerThrough=1: Claude has not seen Codex's answer to turn 2
  const later=[...turns,T(3,'Codex-only Q3','Codex 3',null),T(4,'Codex-only Q4','Codex 4',null)]
  const r=buildContext({provider:'claude',question:'next',turns:later,link,nativeEnabled:true})
  assert.equal(r.mode,'resume')
  assert.deepEqual(r.context.peer.items.map(p=>[p.seq,p.user??null,p.answer]),
    [[2,null,'Codex answer 2'],[3,'Codex-only Q3','Codex 3'],[4,'Codex-only Q4','Codex 4']])
  assert.match(r.context.peer.note,/Codex/)
  assert.deepEqual(r.coverage.verbatim,[3,4])
  assert.equal(r.next.peerThrough,4)
})

test('peer updates are capped per answer and in total, keeping the newest',()=>{
  const turns=chat(1),link=linked(turns)
  const big=Array.from({length:8},(_,i)=>T(i+2,'Q'+(i+2),'x'.repeat(LIMITS.peerPerTurn*2),null))
  const r=buildContext({provider:'claude',question:'next',turns:[...turns,...big],link,nativeEnabled:true})
  const items=r.context.peer.items
  assert.ok(items.every(p=>p.truncated===true&&p.answer.length<LIMITS.peerPerTurn))
  assert.ok(size(items)<=LIMITS.peerTotal)
  assert.equal(items.at(-1).seq,9)
  assert.ok(r.coverage.omitted.length>0&&r.coverage.omitted.every(s=>s<items[0].seq))
  assert.ok(r.coverage.partial.includes(9))
})

test('sharePeer=false leaks no peer text through previous, related, excerpts or summaries',()=>{
  const turns=Array.from({length:30},(_,i)=>T(i+1,'navy theme question '+(i+1),'SECRET-CODEX-'+(i+1),'claude '+(i+1)))
  const shared={text:'SECRET-CODEX summary',through:10,source:sourceHash(turns.slice(0,10)),prior:null,provider:'claude',shared:true,kind:'model'}
  const r=buildContext({provider:'claude',question:'navy theme',turns,summary:shared,sharePeer:false})
  assert.doesNotMatch(JSON.stringify(r.context),/SECRET-CODEX/)
  assert.equal(r.context.summary,undefined)
  const other={...shared,text:'codex own summary',provider:'codex',shared:false}
  assert.equal(buildContext({provider:'claude',question:'q',turns,summary:other,sharePeer:false}).context.summary,undefined)
  const own={...shared,text:'claude own summary',shared:false}
  assert.equal(buildContext({provider:'claude',question:'q',turns,summary:own,sharePeer:false}).context.summary.text,'claude own summary')
})

test('notes: unchanged on resume is silent, a change replaces, a clear withdraws',()=>{
  const turns=chat(1)
  const link=linked(turns,'claude','old')
  const base={provider:'claude',question:'q',turns,link,nativeEnabled:true}
  assert.equal(buildContext({...base,notes:'old'}).context.notes,undefined)
  const set=buildContext({...base,notes:'new'}).context.notes
  assert.equal(set.op,'set');assert.equal(set.text,'new');assert.match(set.note,/replace/i)
  const clear=buildContext({...base,notes:''}).context.notes
  assert.equal(clear.op,'clear');assert.match(clear.note,/withdrawn/i)
  assert.equal(buildContext({...base,notes:''}).next.notesHash,notesHash(''))
  assert.equal(buildContext({provider:'claude',question:'q',turns,notes:''}).context.notes,undefined)
  assert.equal(buildContext({provider:'claude',question:'q',turns,notes:'keep'}).context.notes.op,'set')
  assert.throws(()=>buildContext({provider:'claude',question:'q',turns,notes:'x'.repeat(LIMITS.notes+1)}),Notice)
})

test('coverage lists every saved turn exactly once, related included',()=>{
  const turns=Array.from({length:40},(_,i)=>T(i+1,i===3?'how do we deploy the webview':'question '+(i+1),'c'.repeat(3000),'a'.repeat(3000)))
  const r=buildContext({provider:'claude',question:'deploy the webview again',turns})
  const seqs=allSeqs(r.coverage).sort((a,b)=>a-b)
  assert.deepEqual(seqs,turns.map(t=>t.seq))
  assert.ok(r.context.related.items.some(t=>t.seq===4))
  assert.ok(!(r.context.excerpts?.items||[]).some(t=>t.seq===4))
})

test('the serialized cap holds for huge escape-heavy chats and pinned notes stay whole',()=>{
  const nasty='"\\\u0001\u2028😀<>'.repeat(64000/8)
  const turns=Array.from({length:100},(_,i)=>T(i+1,nasty.slice(0,16000),nasty,nasty))
  const notes='Requirement: keep everything. '.repeat(100).trim().slice(0,LIMITS.notes)
  const summary={text:'s'.repeat(LIMITS.summary),through:50,source:sourceHash(turns.slice(0,50)),prior:null,provider:'claude',shared:true,kind:'model'}
  const r=buildContext({provider:'claude',question:'q',turns,notes:normalizeNotes(notes).text,summary})
  assert.equal(r.chars,size(r.context))
  assert.ok(r.chars<=LIMITS.total,'cap '+r.chars)
  assert.equal(r.context.notes.text,normalizeNotes(notes).text)
  assert.equal(r.context.previous.at(-1).seq,100)
  assert.deepEqual(allSeqs(r.coverage).sort((a,b)=>a-b),turns.map(t=>t.seq))
  JSON.parse(JSON.stringify(r.context))
})

test('the total cap binds even when the per-field budgets add up to more',()=>{
  const turns=Array.from({length:30},(_,i)=>T(i+1,'shared words here '+(i+1),'c'.repeat(9000),'a'.repeat(9000)))
  const limits={...LIMITS,total:14000}
  const r=buildContext({provider:'claude',question:'shared words here',turns,notes:'n'.repeat(4000)},limits)
  assert.equal(r.chars,size(r.context))
  assert.ok(r.chars<=14000,'cap '+r.chars)
  assert.equal(r.context.notes.text.length,4000)
  assert.deepEqual(allSeqs(r.coverage).sort((a,b)=>a-b),turns.map(t=>t.seq))
})

test('the newest turn is always kept, truncated and marked partial when too large',()=>{
  const turns=[T(1,'q','x'.repeat(64000),'y'.repeat(64000))]
  const r=buildContext({provider:'claude',question:'q',turns})
  assert.equal(r.context.previous.length,1)
  assert.ok(r.context.previous[0].truncated)
  assert.deepEqual(r.coverage.partial,[1])
})

test('omitted metadata stays bounded for sparse sequences',()=>{
  const turns=Array.from({length:3000},(_,i)=>T(i*3+1,'q','c'.repeat(500),'a'.repeat(500)))
  const r=buildContext({provider:'claude',question:'zzz unrelated',turns})
  const om=r.context.omitted
  assert.ok(om.ranges.length<=LIMITS.omittedRanges)
  assert.ok(size(om)<=LIMITS.omittedReserve)
  assert.equal(om.count,r.coverage.omitted.length)
  assert.ok(r.chars<=LIMITS.total)
})

test('a valid summary covers its turns; a stale one is ignored and a new summary requested',()=>{
  const turns=chat(20)
  const summary={text:'Decisions so far.',through:10,source:sourceHash(turns.slice(0,10)),prior:null,provider:'claude',shared:true,kind:'model'}
  const ok=buildContext({provider:'claude',question:'q',turns,summary})
  assert.equal(ok.context.summary.text,'Decisions so far.')
  assert.ok([1,2,3,4,5,6,7,8,9,10].every(s=>ok.coverage.model.includes(s)||ok.coverage.verbatim.includes(s)||ok.coverage.partial.includes(s)))
  const edited=turns.map(t=>t.seq===5?{...t,rev:2}:t)
  const stale=buildContext({provider:'claude',question:'q',turns:edited,summary})
  assert.equal(stale.context.summary,undefined)
  assert.deepEqual(stale.coverage.model,[])
  assert.ok(stale.needsSummary)
})

test('with a summary the recent window stays a contiguous run of the newest turns',()=>{
  const turns=[...chat(17),T(18,'q18','s','s'),T(19,'q19','x'.repeat(1500),'y'.repeat(1500)),T(20,'q20','n'.repeat(1000),'m'.repeat(1000))]
  const summary={text:'z'.repeat(3000),through:17,source:sourceHash(turns.slice(0,17)),prior:null,provider:'claude',shared:true,kind:'model'}
  const r=buildContext({provider:'claude',question:'q',turns,summary},{...LIMITS,total:9000})
  assert.ok(r.context.summary)
  const seqs=r.context.previous.map(p=>p.seq)
  assert.deepEqual(seqs,Array.from({length:seqs.length},(_,i)=>20-seqs.length+1+i))
  assert.ok(r.chars<=9000)
})

test('needsSummary appears only once enough older turns are uncovered',()=>{
  assert.equal(buildContext({provider:'claude',question:'q',turns:chat(LIMITS.recentTurns)}).needsSummary,null)
  const r=buildContext({provider:'claude',question:'q',turns:chat(LIMITS.recentTurns+LIMITS.summaryBatch)})
  assert.deepEqual(r.needsSummary,{from:1,through:LIMITS.summaryBatch})
})

test('summaryPrompt is bounded, incremental and carries provenance',()=>{
  const turns=Array.from({length:60},(_,i)=>T(i+1,'q'+(i+1),'c'.repeat(3000),'a'.repeat(3000)))
  const first=summaryPrompt({turns,provider:'claude',sharePeer:true})
  assert.ok(first.prompt.length<=LIMITS.summaryInput)
  assert.ok(first.basis.through>1&&first.basis.through<60-LIMITS.recentTurns)
  assert.equal(first.basis.prior,null)
  assert.equal(first.basis.shared,true)
  const accepted=acceptSummary('Requirements: ...',first.basis)
  const second=summaryPrompt({turns,summary:accepted,provider:'claude',sharePeer:true})
  assert.ok(second.basis.through>first.basis.through)
  assert.equal(second.basis.prior,summaryId(accepted))
  assert.match(second.prompt,/Requirements: \.\.\./)
  const privateOne=summaryPrompt({turns:chat(20).map(t=>({...t,answers:{...t.answers,codex:'SECRET'}})),provider:'claude',sharePeer:false})
  assert.doesNotMatch(privateOne.prompt,/SECRET/)
  assert.equal(privateOne.basis.shared,false)
  assert.equal(summaryPrompt({turns:chat(3),provider:'claude',sharePeer:true}),null)
})

test('the whole summary prompt is bounded, including a near-limit previous summary and escapes',()=>{
  const turns=Array.from({length:400},(_,i)=>T(i+1,'q"\\'+i,'"\\'.repeat(100),'b'.repeat(200)))
  const first=summaryPrompt({turns,provider:'claude',sharePeer:true})
  const stored=acceptSummary('s"\\'.repeat(LIMITS.summary/3),first.basis)
  const next=summaryPrompt({turns,summary:stored,provider:'claude',sharePeer:true})
  assert.ok(next.prompt.length<=LIMITS.summaryInput,'prompt '+next.prompt.length)
  assert.ok(next.basis.through>first.basis.through)
})

test('regenerating over a stale stored summary can still commit',()=>{
  const turns=Array.from({length:40},(_,i)=>T(i+1,'question '+i,'b'.repeat(2000),'a'.repeat(2000)))
  const stored=acceptSummary('old summary',summaryPrompt({turns,provider:'claude',sharePeer:true}).basis)
  const changed=turns.map(t=>t.seq===1?{...t,rev:2}:t)
  const rebuild=summaryPrompt({turns:changed,summary:stored,provider:'claude',sharePeer:true})
  assert.doesNotMatch(rebuild.prompt,/old summary/)
  assert.equal(rebuild.basis.through<=summaryPrompt({turns:changed,provider:'claude',sharePeer:true}).basis.through,true)
  assert.equal(summaryStillValid(rebuild.basis,changed,stored),true)
  assert.equal(summaryStillValid(rebuild.basis,changed,acceptSummary('someone else',rebuild.basis)),false)
})

test('acceptSummary rejects empty or oversize text and keeps the basis',()=>{
  const basis={through:4,source:'a'.repeat(64),prior:null,provider:'claude',shared:true}
  assert.throws(()=>acceptSummary('  ',basis),Notice)
  assert.throws(()=>acceptSummary('x'.repeat(LIMITS.summary+1),basis),Notice)
  const s=acceptSummary(' ok ',basis)
  assert.deepEqual(s,{text:'ok',...basis,kind:'model'})
})

test('summaryStillValid checks the current transcript and the stored summary version',()=>{
  const turns=chat(20)
  const {basis}=summaryPrompt({turns,provider:'claude',sharePeer:true})
  assert.equal(summaryStillValid(basis,turns,null),true)
  assert.equal(summaryStillValid(basis,turns.map(t=>t.seq===2?{...t,rev:2}:t),null),false)
  assert.equal(summaryStillValid(basis,turns.filter(t=>t.seq!==2),null),false)
  const other=acceptSummary('someone else',basis)
  assert.equal(summaryStillValid(basis,turns,other),false)
})

test('linkAfter extends the snapshot with the verified new exchange only',()=>{
  const turns=chat(2)
  const r=buildContext({provider:'claude',question:'q3',turns,link:linked(turns),nativeEnabled:true})
  const saved=[...turns,T(3,'q3','c3','claude 3')]
  const link=linkAfter(r.next,{seq:3,rev:1})
  assert.deepEqual(link.through,{seq:3,rev:1})
  assert.equal(buildContext({provider:'claude',question:'q4',turns:saved,link,nativeEnabled:true}).mode,'resume')
  const raced=saved.map(t=>t.seq===1?{...t,rev:2}:t)
  assert.equal(buildContext({provider:'claude',question:'q4',turns:raced,link,nativeEnabled:true}).reason,'diverged')
  assert.throws(()=>linkAfter(r.next,{seq:2,rev:1}),Notice)
})

test('next describes the supplied snapshot, not the reply still to come',()=>{
  const turns=[T(1,'q1','c1','a1'),T(2,'q2','c2',null)]
  const r=buildContext({provider:'claude',question:'q3',turns,nativeEnabled:true})
  assert.deepEqual(r.next.through,{seq:2,rev:1}) // the seeded session was given every saved turn through seq 2
  assert.equal(r.next.peerThrough,2)
  assert.equal(buildContext({provider:'claude',question:'q3',turns,nativeEnabled:true,sharePeer:false}).next.peerThrough,0)
})

test('output is deterministic',()=>{
  const turns=chat(30)
  const a=buildContext({provider:'codex',question:'question 4',turns,notes:'n'})
  const b=buildContext({provider:'codex',question:'question 4',turns,notes:'n'})
  assert.deepEqual(a,b)
})

test('invalid inputs are rejected',()=>{
  assert.throws(()=>buildContext({provider:'gpt',question:'q',turns:[]}),Notice)
  assert.throws(()=>buildContext({provider:'claude',question:'q',turns:[T(2,'a','b','c'),T(1,'a','b','c')]}),Notice)
  assert.throws(()=>buildContext({provider:'claude',question:'q',turns:[T(0,'a','b','c')]}),Notice)
})
