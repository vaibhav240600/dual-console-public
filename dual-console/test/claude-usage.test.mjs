import {test} from 'node:test'
import assert from 'node:assert/strict'
import {claudeLimits,claudeSnapshot} from '../usage.mjs'
import {Fake} from './fake.mjs'

test('snapshots isolate accounts and expire each reading independently',()=>{
  const {dir}=new Fake(), key='1'.repeat(64), now=1797589100000
  const week={minutes:10080,used:40,reset:1797926400}
  const short={minutes:300,used:25,reset:1797589200}
  claudeSnapshot(dir,key,[{...short,private:'omit'}],now)
  assert.deepEqual(claudeSnapshot(dir,key,[week],now+500),[{...short,at:now},{...week,at:now+500}])
  assert.deepEqual(claudeSnapshot(dir,'2'.repeat(64),[],now+500),[])
  assert.deepEqual(claudeSnapshot(dir,key,[],now+100000),[{...week,at:now+500}])
  assert.deepEqual(claudeSnapshot(dir,key,[],now+3600500),[])
})
import {parseReply} from '../providers.mjs'

const unified = {status: 'allowed', resetsAt: 1797589200, rateLimitType: 'five_hour', overageStatus: 'rejected',
  unifiedWindows: {five_hour: {utilization: 0.21, resetsAt: 1797589200, status: 'allowed'}, seven_day: {utilization: 0.4, resetsAt: 1797926400, status: 'allowed'}}}

test('reads both plan windows from current Claude Code rate_limit_event', () => {
  assert.deepEqual(claudeLimits(unified), [{minutes: 300, used: 21, reset: 1797589200}, {minutes: 10080, used: 40, reset: 1797926400}])
})

test('still reads the older single-window shape and ignores junk', () => {
  assert.deepEqual(claudeLimits({rateLimitType: 'seven_day', utilization: 0.82, resetsAt: 1797926400}), [{minutes: 10080, used: 82, reset: 1797926400}])
  assert.deepEqual(claudeLimits({unifiedWindows: {five_hour: {utilization: 7}, seven_day_opus: {utilization: 0.5}}}), [])
  assert.deepEqual(claudeLimits(null), [])
  assert.deepEqual(claudeLimits({status: 'allowed', rateLimitType: 'five_hour'}), [])
})

test('a Claude stream-json reply carries both windows to the dashboard', () => {
  const out = [JSON.stringify({type: 'rate_limit_event', rate_limit_info: unified}),
    JSON.stringify({type: 'result', subtype: 'success', is_error: false, result: 'OK', session_id: 'x', modelUsage: {'claude-haiku-5-5': {}}})].join('\n')
  const r = parseReply('claude', {code: 0, out, err: ''})
  assert.equal(r.answer, 'OK')
  assert.deepEqual(r.windows.map(w => [w.minutes, w.used]), [[300, 21], [10080, 40]])
})
