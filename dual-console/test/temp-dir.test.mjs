import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {tempDir} from './temp-dir.mjs'

const helper = JSON.stringify(new URL('./temp-dir.mjs', import.meta.url).href)
for (const fail of [false, true]) {
  test('fixture cleanup on '+(fail ? 'failure' : 'success')+' preserves neighboring folders', () => {
    const root = tempDir('dc-cleanup-test-')
    fs.mkdirSync(path.join(root, 'dc-test-neighbor'))
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import {tempDir} from ${helper}
      import fs from 'node:fs'
      import path from 'node:path'
      const dir = tempDir('dc-test-')
      fs.writeFileSync(path.join(dir, 'fixture'), 'test')
      console.log(dir)
      if (${fail}) throw Error('intentional failure')
    `], {encoding:'utf8', windowsHide:true, env:{...process.env, TEMP:root, TMP:root, TMPDIR:root}})
    assert.equal(result.status, fail ? 1 : 0, result.stderr)
    if (fail) assert.match(result.stderr, /intentional failure/)
    assert.equal(path.dirname(result.stdout.trim()), root)
    assert.deepEqual(fs.readdirSync(root), ['dc-test-neighbor'])
  })
}

test('reject paths in fixture prefixes', () => {
  assert.throws(() => tempDir('../unrelated'), /prefix/)
})
