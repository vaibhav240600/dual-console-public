import {test} from 'node:test'
import assert from 'node:assert/strict'
import {codexLimits, tokenStats} from '../usage.mjs'

const short = {windowDurationMins:300, usedPercent:0, resetsAt:1799999999}
const week = {windowDurationMins:10080, usedPercent:83.5, resetsAt:null}

test('prefers the Codex bucket and selects windows by duration, dropping private data', () => {
  const result = {
    rateLimits:{primary:{...short,usedPercent:64}},
    rateLimitsByLimitId:{
      other:{primary:{...short,usedPercent:100}},
      codex:{limitId:'codex',primary:week,secondary:{...short,secret:'private'},credits:{balance:42}}
    }
  }
  assert.deepEqual(codexLimits(result), [
    {minutes:300,used:0,reset:1799999999},
    {minutes:10080,used:83.5,reset:null}
  ])
})

test('accepts a legacy single bucket, keeping 100 percent and omitting broken reset metadata', () => {
  const primary = {...short,usedPercent:100,resetsAt:1799999999000}
  assert.deepEqual(codexLimits({rateLimits:{primary,secondary:short}}), [{minutes:300,used:100,reset:null}])
})

test('never invents quota windows for missing, malformed or unrelated rate limits', () => {
  for (const data of [null, {}, {rateLimits:{limitId:'other',primary:short}},
    {rateLimitsByLimitId:{other:{primary:short}},rateLimits:{primary:short}},
    {rateLimits:{primary:{...short,windowDurationMins:15},secondary:null}}]) {
    assert.deepEqual(codexLimits(data), [])
  }
  for (const usedPercent of [-1,101,NaN,Infinity,'0',null]) {
    assert.deepEqual(codexLimits({rateLimits:{primary:{...week,usedPercent}}}), [])
  }
})

test('Codex includes cached input and reasoning output in the totals already', () => {
  const usage = {input_tokens:2050,cached_input_tokens:1536,output_tokens:44,reasoning_output_tokens:10}
  assert.deepEqual(tokenStats('codex',usage),{input:2050,output:44,cached:1536})
})

test('Claude includes both reads and writes in total input, only reads in cached', () => {
  const usage = {input_tokens:54,output_tokens:97,cache_read_input_tokens:210,cache_creation_input_tokens:16,
    cache_creation:{ephemeral_5m_input_tokens:16}}
  const result = {usage,session_id:'private',result:'reply',modelUsage:{other:{inputTokens:99}}}
  assert.deepEqual(tokenStats('claude',result),{input:280,output:97,cached:210})
})

test('unknown cache count is distinct from zero and invalid usage is not displayed', () => {
  const zero = {input_tokens:0,output_tokens:0}
  assert.deepEqual(tokenStats('codex',zero),{input:0,output:0,cached:null})
  assert.deepEqual(tokenStats('claude',{usage:{...zero,cache_read_input_tokens:0}}),{input:0,output:0,cached:0})
  for (const data of [undefined,{}, {usage:null}, {...zero,cached_input_tokens:1}, {...zero,output_tokens:'0'},
    {...zero,input_tokens:0.5}, {...zero,input_tokens:-1}]) {
    assert.equal(tokenStats('codex',data),null)
  }
  assert.equal(tokenStats('claude',{usage:{...zero,input_tokens:Number.MAX_SAFE_INTEGER,cache_read_input_tokens:1}}),null)
  assert.equal(tokenStats('other',zero),null)
})
