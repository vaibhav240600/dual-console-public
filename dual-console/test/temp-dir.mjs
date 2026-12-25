import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Each test worker owns only the directories it creates. Do not sweep TEMP by name.
const owned = new Map()
export function tempDir(prefix) {
  if (!/^[a-z0-9 -]+$/i.test(prefix)) throw new Error('Expected a temp directory name prefix')
  const parent = fs.realpathSync.native(os.tmpdir())
  const dir = fs.mkdtempSync(path.join(parent, prefix))
  const {dev, ino} = fs.lstatSync(dir, {bigint:true})
  owned.set(dir, {parent, dev, ino})
  return dir
}

export function cleanupTempDirs() {
  const errors = []
  for (const [dir, original] of owned) {
    try {
      const st = fs.lstatSync(dir, {bigint:true, throwIfNoEntry:false})
      if (st) {
        if (!st.isDirectory() || st.isSymbolicLink() || st.dev !== original.dev ||
            st.ino !== original.ino || path.dirname(fs.realpathSync.native(dir)) !== original.parent)
          throw new Error('Temp directory identity changed: '+dir)
        fs.rmSync(dir, {recursive:true, force:true, maxRetries:8, retryDelay:100})
      }
      owned.delete(dir)
    } catch (e) { errors.push(e) }
  }
  if (errors.length) throw new AggregateError(errors, 'Test fixture cleanup failed')
}

// Also cover standalone scripts, failed assertions and errors during module setup.
process.once('exit', cleanupTempDirs)
