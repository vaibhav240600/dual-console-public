// C16 "My Toy Story" profile: hierarchy, capability table and worker assignment. Pure logic, no provider calls.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PROFILES, DEFAULT_PROFILE, TOY_STORY, JOB_KINDS, assignWorker, profileProviders} from '../router.mjs'

test('the default profile is Dual mode with Claude and Codex only; My Toy Story is opt-in', () => {
  assert.deepEqual(PROFILES, ['default', 'toy-story'])
  assert.equal(DEFAULT_PROFILE, 'default')
  assert.deepEqual(profileProviders('default'), ['claude', 'codex'])
  assert.deepEqual(profileProviders('toy-story'), ['claude', 'codex', 'agy', 'copilot', 'local'])
  assert.deepEqual(profileProviders('unknown'), ['claude', 'codex'], 'anything unexpected falls back to the default')
})

test('My Toy Story hierarchy: leads monitor the manager, the manager directs the workers', () => {
  assert.equal(TOY_STORY.name, 'My Toy Story')
  assert.deepEqual(TOY_STORY.tiers.map(t => [t.tier, t.members]), [['leads', ['claude', 'codex']], ['manager', ['agy']], ['workers', ['copilot', 'local']]])
  assert.deepEqual(TOY_STORY.roles.claude, 'System design and frontend; reviews everything below')
  assert.deepEqual(TOY_STORY.roles.codex, 'Backend and recommendations to Claude; reviews everything below')
  assert.equal(TOY_STORY.flow.length, 6)
  assert.match(TOY_STORY.flow.at(-1), /you approve/i)
})

test('jobs go to the helper that is best at them, in order of preference', () => {
  const all = ['agy', 'copilot', 'local']
  assert.equal(assignWorker({job: 'breakdown', enabled: all}).worker, 'agy')
  assert.equal(assignWorker({job: 'research', enabled: all}).worker, 'agy')
  assert.equal(assignWorker({job: 'small-edit', enabled: all}).worker, 'copilot')
  assert.equal(assignWorker({job: 'git', enabled: all}).worker, 'copilot')
  assert.equal(assignWorker({job: 'summary', enabled: all}).worker, 'local')
  assert.equal(assignWorker({job: 'classify', enabled: all}).worker, 'local')
  assert.equal(assignWorker({job: 'small-edit', enabled: ['local']}).worker, 'local', 'falls back down the preference list')
  const r = assignWorker({job: 'review', enabled: all, area: 'backend'})
  assert.equal(r.reviewer, 'codex')
  assert.equal(assignWorker({job: 'review', enabled: all, area: 'frontend'}).reviewer, 'claude')
  assert.equal(assignWorker({job: 'docs', enabled: all}).reviewer, 'claude', 'system-level work is reviewed by Claude by default')
  assert.equal(r.tier, 'workers')
  assert.equal(assignWorker({job: 'breakdown', enabled: all}).tier, 'manager')
  for (const job of JOB_KINDS) assert.ok(assignWorker({job, enabled: all}).worker, job)
})

test('private jobs stay on this PC or go to a lead, never to a cloud helper', () => {
  assert.equal(assignWorker({job: 'research', private: true, enabled: ['agy', 'copilot', 'local']}).worker, 'local')
  const none = assignWorker({job: 'research', private: true, enabled: ['agy', 'copilot']})
  assert.equal(none.worker, null)
  assert.match(none.reason, /local model/i)
})

test('with no suitable helper switched on, a lead keeps the job; bad input is handled', () => {
  const r = assignWorker({job: 'git', enabled: []})
  assert.equal(r.worker, null)
  assert.match(r.reason, /Claude or Codex/)
  assert.equal(assignWorker({job: 'rm -rf', enabled: ['agy']}).worker, null)
  assert.equal(assignWorker({job: 'docs', enabled: ['claude', 'evil', 'agy']}).worker, 'agy', 'only known helpers count')
  assert.equal(assignWorker().worker, null)
  assert.deepEqual(assignWorker({job: 'draft', enabled: ['copilot']}), assignWorker({job: 'draft', enabled: ['copilot']}))
})
