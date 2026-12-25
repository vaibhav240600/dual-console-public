import {tempDir} from './temp-dir.mjs'
// C14-A: local split learning (labels only) and the quality-first split recommender. No provider calls.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {Learning} from '../learning.mjs'
import {recommendSplit, SPLIT_MODES, ASSIGNMENTS, DEFAULT_ASSIGNMENT} from '../router.mjs'

const tmp = () => tempDir('dual-split-test-')
const S = 'codex:default|claude:default'
const ev = (over = {}) => ({category: 'code', mode: 'split', assignment: 'default-roles', recommended: 'default-roles', checks: 'pass', rounds: 1, requests: 6, credits: null, minutes: 12, rating: 'positive', ...over})

test('vocabulary is fixed and the default is the user\'s roles', () => {
  assert.deepEqual(SPLIT_MODES, ['split', 'race', 'manual'])
  assert.deepEqual(ASSIGNMENTS, ['default-roles', 'claude-lead', 'codex-lead', 'by-files', 'race-both'])
  assert.equal(DEFAULT_ASSIGNMENT, 'default-roles')
})

test('recordSplit stores labels and numbers only, aggregated per category, mode and assignment', () => {
  const l = new Learning(tmp())
  l.recordSplit(S, ev())
  l.recordSplit(S, ev({checks: 'fail', rating: 'negative', requests: 10, rounds: 3, minutes: 20}))
  l.recordSplit(S, ev({assignment: 'claude-lead', recommended: 'default-roles', credits: 0.4, rating: null}))
  l.recordSplit('other', ev())
  const rows = l.splitStats(S)
  assert.deepEqual(rows, [
    {category: 'code', mode: 'split', assignment: 'claude-lead', count: 1, passes: 1, fails: 0, positive: 0, negative: 0, overrides: 1,
      avgRequests: 6, avgRounds: 1, avgMinutes: 12, avgCredits: 0.4, creditSamples: 1, traced: 0, expMetRate: null},
    {category: 'code', mode: 'split', assignment: 'default-roles', count: 2, passes: 1, fails: 1, positive: 1, negative: 1, overrides: 0,
      avgRequests: 8, avgRounds: 2, avgMinutes: 16, avgCredits: null, creditSamples: 0, traced: 0, expMetRate: null},
  ])
  assert.equal(l.splitStats('other').length, 1)
  assert.deepEqual(l.splitStats('never'), [])
  l.close()
})

test('recordSplit rejects anything outside the whitelist and never stores text', () => {
  const l = new Learning(tmp())
  for (const bad of [{category: 'secret'}, {mode: 'yolo'}, {assignment: 'C:\\Users\\x'}, {recommended: 'free text'}, {checks: 'maybe'},
    {rounds: -1}, {rounds: 1.5}, {requests: 1e9}, {minutes: 'ten'}, {credits: -2}, {rating: 'meh'}])
    assert.throws(() => l.recordSplit(S, ev(bad)), TypeError, JSON.stringify(bad))
  assert.throws(() => l.recordSplit(S, {...ev(), prompt: 'my private question'}), TypeError)
  assert.deepEqual(l.splitStats(S), [])
  l.close()
})

test('resetSplits clears one scope only and leaves answer ratings alone', () => {
  const l = new Learning(tmp())
  l.recordSplit(S, ev()); l.recordSplit('other', ev())
  l.record(S, {category: 'code', tier: 'balanced', outcome: 'positive'})
  l.resetSplits(S)
  assert.deepEqual(l.splitStats(S), [])
  assert.equal(l.splitStats('other').length, 1)
  assert.equal(l.stats(S).length, 1)
  l.close()
})

test('old split records expire with the same retention as ratings', () => {
  let now = Date.UTC(2026, 11, 1)
  const l = new Learning(tmp(), {now: () => now, maxDays: 30})
  l.recordSplit(S, ev())
  now += 31 * 86400000
  assert.deepEqual(l.splitStats(S), [])
  l.close()
})

const row = (assignment, o = {}) => ({category: 'code', mode: 'split', assignment, count: 8, passes: 7, fails: 1, positive: 5, negative: 1, overrides: 0,
  avgRequests: 8, avgRounds: 1.5, avgMinutes: 15, avgCredits: null, creditSamples: 0, ...o})

test('without enough evidence the user\'s default roles are recommended and labelled as the default', () => {
  const r = recommendSplit({category: 'code', stats: [row('claude-lead', {count: 2, passes: 2})]})
  assert.equal(r.mode, 'split')
  assert.equal(r.assignment, 'default-roles')
  assert.equal(r.confidence, 'default')
  assert.match(r.reason, /Claude designs the system and builds the frontend, Codex advises and builds the backend/)
  assert.match(r.reason, /not enough/i)
})

test('quality first: a clearly better assignment wins even if it costs more', () => {
  const stats = [row('default-roles', {passes: 4, fails: 4, positive: 2, negative: 4, avgRequests: 5}), row('claude-lead', {passes: 8, fails: 0, positive: 7, negative: 0, avgRequests: 9})]
  const r = recommendSplit({category: 'code', stats})
  assert.equal(r.assignment, 'claude-lead')
  assert.equal(r.samples, 8)
  assert.match(r.reason, /8 similar tasks/)
})

test('among similarly good assignments, the cheaper one wins; unknown cost is flagged', () => {
  const stats = [row('default-roles', {avgRequests: 12}), row('codex-lead', {avgRequests: 6, passes: 7, positive: 5})]
  const r = recommendSplit({category: 'code', stats})
  assert.equal(r.assignment, 'codex-lead')
  assert.match(r.reason, /fewer requests/)
  assert.match(r.reason, /credit cost unknown/i)
  assert.deepEqual(r.estimate, {requests: 6, minutes: 15})
})

test('never recommends a race or a manual split on its own, and ignores other categories', () => {
  const stats = [row('race-both', {mode: 'race', passes: 8, fails: 0, positive: 8, negative: 0}), row('by-files', {mode: 'manual', passes: 8, fails: 0}),
    row('codex-lead', {category: 'plan', passes: 8, fails: 0, positive: 8, negative: 0})]
  const r = recommendSplit({category: 'code', stats})
  assert.equal(r.mode, 'split')
  assert.equal(r.assignment, 'default-roles')
  assert.equal(r.confidence, 'default')
})

test('robust and deterministic with junk input', () => {
  const junk = [null, 'x', {category: 'code', mode: 'split', assignment: 'evil', count: 9}, {...row('claude-lead'), count: -3}, {...row('codex-lead'), passes: 99}]
  const a = recommendSplit({category: 'code', stats: junk}), b = recommendSplit({category: 'code', stats: junk})
  assert.deepEqual(a, b)
  assert.equal(a.assignment, 'default-roles')
  assert.equal(recommendSplit().assignment, 'default-roles')
  assert.equal(recommendSplit({category: 'nope', stats: 'bad'}).confidence, 'default')
  assert(SPLIT_MODES.includes(a.mode) && ASSIGNMENTS.includes(a.assignment) && typeof a.reason === 'string' && a.reason.length <= 220)
})

test('C14-E: expectation tracing is stored as numbers and aggregated as a met rate', () => {
  const l = new Learning(tmp())
  l.recordSplit(S, ev({expMet: 3, expPartial: 1, expTotal: 4}))
  l.recordSplit(S, ev({expMet: 1, expPartial: 0, expTotal: 2}))
  l.recordSplit(S, ev())
  const [r] = l.splitStats(S)
  assert.equal(r.count, 3)
  assert.equal(r.traced, 2)
  assert.equal(r.expMetRate, 0.75, '(3 + 0.5 + 1) / 6')
  for (const bad of [{expMet: 5, expPartial: 0, expTotal: 4}, {expMet: 2, expPartial: 2, expTotal: 3}, {expMet: 1, expPartial: 0, expTotal: 8},
    {expMet: 1, expPartial: 0, expTotal: 0}, {expMet: 1}, {expMet: 1.5, expPartial: 0, expTotal: 3}, {expMet: 'all', expPartial: 0, expTotal: 3}])
    assert.throws(() => l.recordSplit(S, ev(bad)), TypeError, JSON.stringify(bad))
  l.close()
})

test('C14-E: a database from before expectation tracing upgrades in place', async () => {
  const dir = tmp()
  const {DatabaseSync} = await import('node:sqlite')
  const old = new DatabaseSync(path.join(dir, 'learning.sqlite'))
  old.exec(`CREATE TABLE split_events(id INTEGER PRIMARY KEY, scope TEXT NOT NULL CHECK(length(scope) = 32), category TEXT NOT NULL, mode TEXT NOT NULL,
    assignment TEXT NOT NULL, recommended TEXT, checks TEXT NOT NULL, rounds INTEGER NOT NULL, requests INTEGER NOT NULL, credits REAL,
    minutes INTEGER NOT NULL, rating TEXT, day INTEGER NOT NULL)`)
  old.close()
  const l = new Learning(dir)
  l.recordSplit(S, ev({expMet: 2, expPartial: 0, expTotal: 2}))
  assert.equal(l.splitStats(S)[0].expMetRate, 1)
  l.close()
})

test('C14-E: when expectations are traced, the split that meets them wins', () => {
  const stats = [row('default-roles', {traced: 8, expMetRate: 0.4}), row('claude-lead', {traced: 8, expMetRate: 0.95})]
  const r = recommendSplit({category: 'code', stats})
  assert.equal(r.assignment, 'claude-lead')
  assert.match(r.reason, /95% of your expectations met/)
  const untraced = recommendSplit({category: 'code', stats: [row('default-roles'), row('claude-lead', {avgRequests: 20})]})
  assert.equal(untraced.assignment, 'default-roles', 'old rows without tracing keep the previous scoring')
  const bad = recommendSplit({category: 'code', stats: [row('claude-lead', {traced: 99, expMetRate: 0.9}), row('codex-lead', {traced: 2, expMetRate: 1.4})]})
  assert.equal(bad.confidence, 'default', 'impossible tracing numbers are dropped')
})
