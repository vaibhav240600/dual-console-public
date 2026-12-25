import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {route, analyze, TIERS, CATEGORIES} from '../router.mjs'

const both = ['codex', 'claude']
const r = (prompt, extra = {}) => route({prompt, available: both, ...extra})
const MEDIUM_EXPLAIN = 'Explain why the sky is blue during the day, and also why sunsets turn red and orange in the evening? Also why does the sea look blue? Keep it simple for a 12 year old.'

test('classifies everyday prompts into whitelisted categories', () => {
  const cases = [
    ['hi', 'chat'],
    ['What is the capital of Japan?', 'fact'],
    ['Explain how a refrigerator keeps food cold', 'explain'],
    ['Rewrite this email so it sounds more polite: I need the files today.', 'writing'],
    ['Give me 5 title ideas about budget gaming setups', 'creative'],
    ['Write a Python function that reads a CSV file and returns the top 5 rows by revenue', 'code'],
    ['My script crashes with TypeError: cannot read properties of undefined', 'debug'],
    ['Plan a 3-day trip to Manali in December on a budget', 'plan'],
    ['Should I take a loan to buy a new laptop or save for six months?', 'sensitive'],
  ]
  for (const [prompt, category] of cases) {
    const out = r(prompt)
    assert.equal(out.category, category, prompt)
    assert(CATEGORIES.includes(out.category) && TIERS.includes(out.tier), prompt)
  }
})

test('no workspace mode: a legacy studio workspace field is ignored', () => {
  assert.equal(r('write a script to rename files in a folder').category, 'code')
  assert.equal(r('my script crashes with TypeError: x is undefined').category, 'debug')
  for (const p of ['write a script', 'Help me write a script', 'Give me 5 title ideas about budget gaming setups'])
    assert.deepEqual(r(p, {workspace: 'studio'}), r(p), p)
})

test('tiers follow size and wording, with floors and minTier', () => {
  assert.equal(r('What is 2 + 2?').tier, 'quick')
  assert.equal(r(MEDIUM_EXPLAIN).tier, 'balanced')
  assert.equal(r('Write a Python function to reverse a string').tier, 'balanced')
  assert.equal(r('quick: write a python function to reverse a string').tier, 'balanced', 'code floor beats "quick"')
  assert.equal(r('Should I invest in index funds?').tier, 'balanced', 'sensitive floor')
  assert.equal(r('Explain in detail how vaccines train the immune system').tier, 'deep')
  assert.equal(r(MEDIUM_EXPLAIN + ' Quick answer please.').tier, 'quick', '"quick" lowers one step when no floor applies')
  assert.equal(r('What is 2 + 2?', {minTier: 'deep'}).tier, 'deep')
  const long = 'Write an in-depth analysis of ' + 'the trade-offs between renting and buying a home in a growing city '.repeat(30)
  assert.equal(r(long).tier, 'deep')
})

test('retry moves one step up and stops at deep', () => {
  assert.equal(r('What is 2 + 2?', {stage: 'retry'}).tier, 'balanced')
  assert.equal(r('What is 2 + 2?', {stage: 'retry', minTier: 'balanced'}).tier, 'deep')
  assert.equal(r('Explain in detail how vaccines train the immune system', {stage: 'retry'}).tier, 'deep')
  assert.match(r('What is 2 + 2?', {stage: 'retry'}).reason, /retry/)
})

test('mode respects explicit requests, otherwise one suitable provider', () => {
  assert.equal(r('Ask both: is coffee bad for sleep?').mode, 'both')
  assert.equal(r('compare both answers on this, Claude and Codex: best laptop under 60k').mode, 'both')
  assert.equal(r('@claude summarize this paragraph').mode, 'claude')
  assert.equal(r('only codex please: what is a closure').mode, 'codex')
  assert.equal(r('Write a Python function to add two numbers').mode, 'codex')
  assert.equal(r('Give me 5 title ideas for a cooking video').mode, 'claude')
  assert.equal(route({prompt: 'Ask both: is coffee bad for sleep?', available: ['claude']}).mode, 'claude')
  assert.match(route({prompt: 'Ask both: is coffee bad for sleep?', available: ['claude']}).reason, /only Claude signed in/)
  assert.equal(route({prompt: 'Write a Python function to add two numbers', available: ['claude']}).mode, 'claude')
  const none = route({prompt: 'hello', available: []})
  assert.equal(none.mode, 'codex')
  assert.match(none.reason, /Sign in first/)
})

test('clarifying questions: only when useful, plain, at most two', () => {
  const vague = r('write a story')
  assert.equal(vague.questions.length, 2)
  for (const q of vague.questions) { assert.match(q, /\?$/); assert(q.length < 90) }
  assert.deepEqual(r('write a story', {stage: 'answered'}).questions, [])
  assert.deepEqual(r('write a story', {stage: 'preview'}).questions, [])
  assert.deepEqual(r('write a story', {stage: 'retry'}).questions, [])
  assert.deepEqual(r('What is the capital of Japan?').questions, [], 'quick tasks never ask')
  assert.equal(r('fix my code').questions.length, 2)
  assert.deepEqual(r('fix my code').questions, ['Can you paste the exact error message?', 'What did you expect to happen instead?'])
  const withError = r('fix this: TypeError: x is undefined at line 4 in app.js')
  assert(withError.questions.length <= 1)
  for (const p of ['plan', 'write an essay', 'make a strategy', 'research', 'hmm', MEDIUM_EXPLAIN])
    assert(r(p).questions.length <= 2, p)
})

test('learned stats adjust only with enough evidence and never break floors', () => {
  const base = r(MEDIUM_EXPLAIN)
  assert.equal(base.tier, 'balanced')
  const down = r(MEDIUM_EXPLAIN, {stats: [{category: 'explain', tier: 'quick', positive: 13, negative: 1}]})
  assert.equal(down.tier, 'quick')
  assert.match(down.reason, /learned: quick worked 13\/14/)
  assert.equal(r(MEDIUM_EXPLAIN, {stats: [{category: 'explain', tier: 'quick', positive: 9, negative: 1}]}).tier, 'balanced', 'quality-leaning: 9/10 is not enough to step down')
  assert.equal(r(MEDIUM_EXPLAIN, {stats: [{category: 'explain', tier: 'quick', positive: 3, negative: 0}]}).tier, 'balanced', 'too little evidence')
  const upOut = r(MEDIUM_EXPLAIN, {stats: [{category: 'explain', tier: 'balanced', positive: 2, negative: 4}]})
  assert.equal(upOut.tier, 'deep')
  assert.match(upOut.reason, /often missed/)
  assert.equal(r('Write a Python function to reverse a string', {stats: [{category: 'code', tier: 'quick', positive: 50, negative: 0}]}).tier, 'balanced', 'floor holds')
  assert.equal(r(MEDIUM_EXPLAIN, {minTier: 'balanced', stats: [{category: 'explain', tier: 'quick', positive: 13, negative: 1}]}).tier, 'balanced', 'minTier holds')
  assert.equal(r('What is 2 + 2?', {stage: 'retry', stats: [{category: 'fact', tier: 'quick', positive: 99, negative: 0}]}).tier, 'balanced', 'retry ignores stats')
  const junk = [{category: 'explain', tier: 'quick', positive: -5, negative: 0}, {category: 'x', tier: 'quick', positive: 9, negative: 0}, 'bad', null]
  assert.equal(r(MEDIUM_EXPLAIN, {stats: junk}).tier, 'balanced', 'invalid stats ignored')
})

test('quality-leaning: creative and mid-size asks get Balanced, trivia stays Quick', () => {
  assert.equal(r('Give me 5 title ideas about budget gaming setups').tier, 'balanced')
  assert.equal(r('What is the capital of Japan?').tier, 'quick')
  assert.equal(r('hi').tier, 'quick')
})

test('deterministic, robust to bad input, and free of randomness', () => {
  for (const p of ['hi', MEDIUM_EXPLAIN, 'fix my code', 'write a script'])
    assert.deepEqual(r(p), r(p))
  const odd = route({prompt: null, workspace: 'mars', stage: 'weird', available: 'codex', stats: 'bad', minTier: 'ultra'})
  assert(CATEGORIES.includes(odd.category) && TIERS.includes(odd.tier) && ['codex', 'claude', 'both'].includes(odd.mode))
  assert(Array.isArray(odd.questions) && typeof odd.reason === 'string')
  assert.doesNotThrow(() => route())
  assert(r('x'.repeat(50000)).reason.length <= 140)
  const src = fs.readFileSync(new URL('../router.mjs', import.meta.url), 'utf8')
  assert(!/Math\.random|fetch\(|require\(|child_process|node:fs/.test(src), 'router stays pure')
  assert.equal(analyze('hi').category, 'chat')
})
