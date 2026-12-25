import {tempDir} from './temp-dir.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {Learning, OUTCOMES} from '../learning.mjs'
import {route} from '../router.mjs'

const tmp = () => tempDir('dual-learning-test-')
const total = rows => rows.reduce((n, r) => n + r.positive + r.negative, 0)
const ok = {category: 'explain', tier: 'quick', outcome: 'positive'}
const bad = {category: 'explain', tier: 'quick', outcome: 'negative'}

test('records whitelisted outcomes per scope and aggregates them', () => {
  const l = new Learning(tmp())
  for (let i = 0; i < 3; i++) l.record('codex:default|claude:default', ok)
  l.record('codex:default|claude:default', bad)
  l.record('codex:default|claude:default', {category: 'code', tier: 'balanced', outcome: 'positive'})
  l.record('other', bad)
  assert.deepEqual(l.stats('codex:default|claude:default'), [
    {category: 'code', tier: 'balanced', positive: 1, negative: 0},
    {category: 'explain', tier: 'quick', positive: 3, negative: 1},
  ])
  assert.deepEqual(l.stats('other'), [{category: 'explain', tier: 'quick', positive: 0, negative: 1}])
  assert.deepEqual(l.stats('never-used'), [])
  assert.deepEqual(OUTCOMES, ['positive', 'negative'])
  l.close()
})

test('rejects anything outside the whitelist and stores nothing', () => {
  const l = new Learning(tmp())
  for (const v of [{category: 'my secret prompt', tier: 'quick', outcome: 'positive'}, {category: 'explain', tier: 'ultra', outcome: 'positive'},
    {category: 'explain', tier: 'quick', outcome: 'maybe'}, {}, null])
    assert.throws(() => l.record('s', v), TypeError)
  for (const s of ['', 42, null, 'x'.repeat(600)]) assert.throws(() => l.record(s, ok), TypeError)
  assert.equal(total(l.stats('s')), 0)
  assert.throws(() => new Learning(''), TypeError)
  l.close()
})

test('never stores raw text, emails or profile ids', () => {
  const dir = tmp()
  const scope = 'person@example.com|profile-1234abcd'
  const l = new Learning(dir)
  for (let i = 0; i < 5; i++) l.record(scope, ok)
  assert.equal(total(l.stats(scope)), 5)
  l.close()
  for (const f of fs.readdirSync(dir)) {
    const bytes = fs.readFileSync(path.join(dir, f))
    for (const secret of ['person@example.com', 'profile-1234abcd', 'example.com'])
      assert(!bytes.includes(Buffer.from(secret)), `${secret} found in ${f}`)
  }
})

test('caps rows and prunes days older than the limit', () => {
  let now = Date.UTC(2026, 0, 1)
  const l = new Learning(tmp(), {now: () => now, maxRows: 50, maxDays: 90})
  for (let i = 0; i < 80; i++) l.record('s', i % 3 ? ok : bad)
  assert.equal(total(l.stats('s')), 50)
  now += 91 * 86400000
  assert.equal(total(l.stats('s')), 0, 'old rows no longer count')
  l.record('s', ok)
  assert.equal(total(l.stats('s')), 1)
  l.close()
})

test('reset clears one scope; data and hashing survive a reopen', () => {
  const dir = tmp()
  let l = new Learning(dir)
  l.record('a', ok); l.record('b', ok); l.record('b', bad)
  l.reset('a')
  assert.deepEqual(l.stats('a'), [])
  assert.equal(total(l.stats('b')), 2)
  l.close()
  l = new Learning(dir)
  assert.deepEqual(l.stats('b'), [{category: 'explain', tier: 'quick', positive: 1, negative: 1}])
  l.close()
})

test('two windows on the same folder do not lose writes', () => {
  const dir = tmp()
  const a = new Learning(dir), b = new Learning(dir)
  for (let i = 0; i < 20; i++) { a.record('s', ok); b.record('s', bad) }
  assert.deepEqual(a.stats('s'), [{category: 'explain', tier: 'quick', positive: 20, negative: 20}])
  a.close(); b.close()
})

test('feedback flows into route() end to end', () => {
  const l = new Learning(tmp())
  const prompt = 'Explain why the sky is blue during the day, and also why sunsets turn red and orange in the evening? Also why does the sea look blue? Keep it simple for a 12 year old.'
  assert.equal(route({prompt, available: ['claude'], stats: l.stats('s')}).tier, 'balanced')
  for (let i = 0; i < 13; i++) l.record('s', ok)
  l.record('s', bad)
  const out = route({prompt, available: ['claude'], stats: l.stats('s')})
  assert.equal(out.tier, 'quick')
  assert.match(out.reason, /learned/)
  l.close()
})
