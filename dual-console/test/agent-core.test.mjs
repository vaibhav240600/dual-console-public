import {tempDir} from './temp-dir.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {classifyCommand, checkPath, inside} from '../agent/risk.mjs'
import {prepareWorktree, commitWorktree, diffWorktree, finishWorktree, git} from '../agent/worktree.mjs'

const tmp = p => tempDir(p)
function repo() {
  const r = tmp('dc-agent-repo-')
  const g = (...a) => execFileSync('git', a, {cwd: r, stdio: 'pipe'})
  g('init', '-q'); fs.writeFileSync(path.join(r, 'app.py'), 'print("hi")\n')
  g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base')
  return fs.realpathSync.native(r)
}

test('risk: commands get plain, honest risk labels and are never "safe"', () => {
  const wt = 'C:\\data\\wt'
  const r = c => classifyCommand(c, wt).risk
  assert.deepEqual(r('git status --short'), ['runs a command in the project copy'])
  assert.ok(r('git log | head -5').every(x => x !== 'writes or moves files'))
  assert.ok(r('npm install left-pad').includes('installs software (network access)'))
  assert.equal(classifyCommand('npm install left-pad', wt).kind, 'network')
  assert.ok(r('curl https://example.com').includes('network access'))
  assert.ok(r('git push origin main').includes('git network or remote change'))
  assert.equal(classifyCommand('git reset --hard HEAD~1', wt).kind, 'git')
  assert.ok(r('Remove-Item -Recurse build').includes('deletes files'))
  assert.ok(r('rm -rf node_modules').includes('deletes files'))
  assert.ok(r('type C:\\Users\\me\\secrets.txt').includes('reaches outside the project copy'))
  assert.ok(r('cat ../other/file').includes('reaches outside the project copy'))
  assert.ok(r('cat ~/.ssh/id_rsa').includes('reaches outside the project copy'))
  assert.ok(!r('type C:\\data\\wt\\app.py').includes('reaches outside the project copy'))
  assert.ok(r('python -m pytest').includes('runs code or scripts'))
  assert.ok(r('echo hi > out.txt').includes('writes or moves files'))
  assert.ok(r('Start-Process powershell -Verb RunAs').includes('system or administrator change'))
  assert.ok(r('Get-ChildItem env:').includes('reads environment variables'))
})

test('risk: edit paths must stay inside the copy; protected files are flagged', () => {
  const wt = path.resolve('C:/data/wt')
  assert.equal(checkPath(wt, 'src/a.js').allowed, true)
  assert.equal(checkPath(wt, path.join(wt, 'src', 'a.js')).protected, false)
  assert.equal(checkPath(wt, '../escape.txt').allowed, false)
  assert.equal(checkPath(wt, 'C:/Windows/system.ini').allowed, false)
  assert.equal(checkPath(wt, 'C:/data/wt-evil/x').allowed, false, 'prefix trick')
  assert.equal(checkPath(wt, '').allowed, false)
  assert.equal(checkPath(wt, 'a\0b').allowed, false)
  for (const p of ['.git/config', '.github/workflows/ci.yml', 'CLAUDE.md', 'AGENTS.md', '.claude/settings.json', '.codex/config.toml', 'package.json', 'web/package.json', '.env', '.vscode/tasks.json'])
    assert.equal(checkPath(wt, p).protected, true, p)
  assert.ok(inside('C:/A/b', 'c:\\a\\B\\c'))
})

test('worktree: isolated copy, commit, diff, keep branch; user files untouched', async () => {
  const r = repo(), dir = tmp('dc-agent-data-')
  fs.writeFileSync(path.join(r, 'mine.txt'), 'uncommitted user work')
  const before = execFileSync('git', ['status', '--porcelain'], {cwd: r}).toString()
  const wt = await prepareWorktree({id: 'sess-1234', folder: r, provider: 'claude', dir})
  assert.ok(wt.path.startsWith(fs.realpathSync.native(dir)))
  assert.equal(wt.branch, 'dual/sess-1234/claude')
  assert.ok(!fs.existsSync(path.join(wt.path, 'mine.txt')), 'uncommitted user files are not copied')
  fs.writeFileSync(path.join(wt.path, 'new.py'), 'x = 1\n')
  const rev = await commitWorktree(wt, {dir, message: 'Agent: add new.py'})
  assert.notEqual(rev, wt.base)
  assert.match(await diffWorktree(wt, wt.base, rev, {dir}), /\+x = 1/)
  assert.equal(execFileSync('git', ['status', '--porcelain'], {cwd: r}).toString(), before, 'user working tree unchanged')
  assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {cwd: r}).toString().trim().startsWith('dual/'), false)
  const kept = await finishWorktree({id: 'sess-1234', folder: r, provider: 'claude', dir, revision: rev, action: 'branch'})
  assert.equal(kept.branch, 'dual/sess-1234/claude')
  assert.equal(execFileSync('git', ['rev-parse', 'dual/sess-1234/claude'], {cwd: r}).toString().trim(), rev)
  assert.ok(!fs.existsSync(wt.path), 'worktree removed')
})

test('worktree: discard deletes branch and copy; stale review refused', async () => {
  const r = repo(), dir = tmp('dc-agent-data-')
  const wt = await prepareWorktree({id: 'sess-5678', folder: r, provider: 'codex', dir})
  fs.writeFileSync(path.join(wt.path, 'b.txt'), 'b')
  const rev = await commitWorktree(wt, {dir, message: 'b'})
  await assert.rejects(finishWorktree({id: 'sess-5678', folder: r, provider: 'codex', dir, revision: wt.base, action: 'branch'}), /changed after review/)
  assert.deepEqual(await finishWorktree({id: 'sess-5678', folder: r, provider: 'codex', dir, revision: rev, action: 'discard'}), {discarded: true})
  const r2 = await git(['rev-parse', '--verify', '--quiet', 'refs/heads/dual/sess-5678/codex'], {cwd: r, dir, allowFail: true})
  assert.notEqual(r2.code, 0)
  assert.ok(!fs.existsSync(wt.path))
})

test('worktree: refuses non-git, empty, protected, data-folder and duplicate sessions; hooks never run', async () => {
  const dir = tmp('dc-agent-data-')
  await assert.rejects(prepareWorktree({id: 'sess-0001', folder: tmp('dc-plain-'), provider: 'claude', dir}), /not a git repository/)
  const empty = tmp('dc-empty-'); execFileSync('git', ['init', '-q'], {cwd: empty})
  await assert.rejects(prepareWorktree({id: 'sess-0002', folder: empty, provider: 'claude', dir}), /no commits/)
  const r = repo()
  fs.writeFileSync(path.join(dir, 'agent-protected.json'), JSON.stringify([path.dirname(r)]))
  await assert.rejects(prepareWorktree({id: 'sess-0003', folder: r, provider: 'claude', dir}), /protected/)
  fs.rmSync(path.join(dir, 'agent-protected.json'))
  await assert.rejects(prepareWorktree({id: 'sess-0004', folder: dir, provider: 'claude', dir}), /data folder|not a git/)
  await assert.rejects(prepareWorktree({id: 'bad id!', folder: r, provider: 'claude', dir}), /Invalid session/)
  // A hook that would fail every commit and a marker that proves it never ran.
  const marker = path.join(dir, 'hook-ran.txt')
  fs.writeFileSync(path.join(r, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho ran > "' + marker.replace(/\\/g, '/') + '"\nexit 1\n')
  const wt = await prepareWorktree({id: 'sess-0005', folder: r, provider: 'claude', dir})
  fs.writeFileSync(path.join(wt.path, 'c.txt'), 'c')
  const rev = await commitWorktree(wt, {dir, message: 'c'})
  assert.notEqual(rev, wt.base)
  assert.ok(!fs.existsSync(marker), 'repository hooks are disabled for host git calls')
  await assert.rejects(prepareWorktree({id: 'sess-0005', folder: r, provider: 'claude', dir}), /already exists/)
  const resumed = await prepareWorktree({id: 'sess-0005', folder: r, provider: 'claude', dir, resume: {base: wt.base}})
  assert.equal(resumed.path, wt.path)
  assert.equal(resumed.base, wt.base)
})

test('risk: Codex PowerShell wrapper is judged by its inner command; file names do not imply scripts', async () => {
  const {unwrapShell} = await import('../agent/risk.mjs')
  const wt = 'C:\\data\\wt', ps = c => '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command ' + c
  assert.equal(unwrapShell(ps("'git diff --stat'")), 'git diff --stat')
  assert.deepEqual(classifyCommand(ps("'git diff --stat'"), wt).risk, ['runs a command in the project copy'])
  assert.deepEqual(classifyCommand(ps('"Set-Content -Path calc.py -Value hi"'), wt).risk, ['writes or moves files'])
  assert.ok(classifyCommand(ps("'Remove-Item -Recurse C:\\Users\\x'"), wt).risk.includes('reaches outside the project copy'))
  assert.ok(classifyCommand('python -m pytest', wt).risk.includes('runs code or scripts'))
  assert.ok(classifyCommand('bash build.sh', wt).risk.includes('runs code or scripts'))
  assert.ok(!classifyCommand('type notes.sh', wt).risk.includes('runs code or scripts'))
})

test('worktree: caches and dependency folders are never committed', async () => {
  const r = repo(), dir = tmp('dc-agent-data-')
  const wt = await prepareWorktree({id: 'sess-9001', folder: r, provider: 'claude', dir})
  fs.writeFileSync(path.join(wt.path, 'app.py'), 'print("fixed")\n')
  for (const junk of ['__pycache__/app.cpython-314.pyc', 'node_modules/x/index.js', '.pytest_cache/v/c', 'sub/__pycache__/m.pyc']) {
    fs.mkdirSync(path.dirname(path.join(wt.path, junk)), {recursive: true}); fs.writeFileSync(path.join(wt.path, junk), 'junk')
  }
  const rev = await commitWorktree(wt, {dir, message: 'fix'})
  const {changedFiles} = await import('../agent/worktree.mjs')
  assert.deepEqual(await changedFiles(wt, wt.base, rev, {dir}), ['M\tapp.py'])
})

test('worktree review rules: discard checks the revision, keep refuses unreviewed work, root is guarded', async () => {
  const r = repo(), dir = tmp('dc-agent-data-')
  const wt = await prepareWorktree({id: 'sess-r001', folder: r, provider: 'claude', dir})
  fs.writeFileSync(path.join(wt.path, 'a.txt'), 'a')
  const rev = await commitWorktree(wt, {dir, message: 'Dual Console agent changes'})
  await assert.rejects(finishWorktree({id: 'sess-r001', folder: r, provider: 'claude', dir, revision: wt.base, action: 'discard'}), /changed after review/)
  await assert.rejects(finishWorktree({id: 'sess-r001', folder: r, provider: 'claude', dir, action: 'branch'}), /Review the changes/)
  fs.writeFileSync(path.join(wt.path, 'late.txt'), 'written after the review')
  await assert.rejects(finishWorktree({id: 'sess-r001', folder: r, provider: 'claude', dir, revision: rev, action: 'branch'}), /not reviewed/)
  assert.ok(fs.existsSync(path.join(wt.path, 'late.txt')), 'refusal deletes nothing')
  fs.rmSync(path.join(wt.path, 'late.txt'))
  fs.mkdirSync(path.join(wt.path, '__pycache__')); fs.writeFileSync(path.join(wt.path, '__pycache__', 'x.pyc'), 'c')
  assert.equal((await finishWorktree({id: 'sess-r001', folder: r, provider: 'claude', dir, revision: rev, action: 'branch'})).revision, rev, 'caches do not count as unreviewed work')
  // A protected repository root is refused even when the chosen folder is a subfolder of it.
  const sub = path.join(r, 'src'); fs.mkdirSync(sub)
  const dir2 = tmp('dc-agent-data-')
  fs.writeFileSync(path.join(dir2, 'agent-protected.json'), JSON.stringify([path.join(r, 'docs')]))
  fs.mkdirSync(path.join(r, 'docs'))
  await assert.rejects(prepareWorktree({id: 'sess-r002', folder: sub, provider: 'claude', dir: dir2}), /protected/)
})

test('approval details: full edit content, visible cut only past the host limit', async () => {
  const {judgeClaudeTool} = await import('../agent/claude-driver.mjs')
  const {judgeCodexChanges} = await import('../agent/codex-driver.mjs')
  const {DETAIL_MAX} = await import('../agent/risk.mjs')
  const w = 'C:\\data\\wt', big = 'x'.repeat(50000)
  const write = judgeClaudeTool('Write', {file_path: w + '\\a.py', content: 'line1\n' + big}, {worktree: w, policy: 'ask'}).request
  assert.ok(write.detail.includes(big), 'full Write content shown')
  const ed = judgeClaudeTool('Edit', {file_path: w + '\\a.py', old_string: 'OLD', new_string: 'NEW'}, {worktree: w, policy: 'ask'}).request
  assert.match(ed.detail, /--- replace\nOLD\n\+\+\+ with\nNEW/)
  const multi = judgeClaudeTool('MultiEdit', {file_path: w + '\\a.py', edits: [{old_string: 'a', new_string: 'b'}, {old_string: 'c', new_string: 'd', replace_all: true}]}, {worktree: w, policy: 'ask'}).request
  assert.match(multi.detail, /# change 2\n--- replace \(every match\)\nc/)
  const diff = '@@ -1 +1 @@\n-' + big + '\n+' + big
  const cx = judgeCodexChanges([{path: w + '\\a.py', kind: {type: 'update'}, diff}], {worktree: w, policy: 'ask'}).request
  assert.ok(cx.detail.includes(diff), 'full Codex diff shown')
  const huge = judgeClaudeTool('Write', {file_path: w + '\\b.py', content: 'y'.repeat(DETAIL_MAX + 10)}, {worktree: w, policy: 'ask'}).request
  assert.ok(huge.detail.length < 150000)
  assert.match(huge.detail, /\[showing the first 140,000 of/)
  assert.ok(huge.risk.includes('too large to show in full'))
})

test('worktree: sessions on one repository can be prepared, committed and finished at the same time', async () => {
  const r = repo(), dir = tmp('dc-agent-data-')
  const ids = ['sess-p001', 'sess-p002', 'sess-p003', 'sess-p004']
  const wts = await Promise.all(ids.flatMap(id => ['claude', 'codex'].map(provider => prepareWorktree({id, folder: r, provider, dir}))))
  wts.forEach((wt, i) => fs.writeFileSync(path.join(wt.path, 'f' + i + '.txt'), String(i)))
  const revs = await Promise.all(wts.map(wt => commitWorktree(wt, {dir, message: 'Dual Console agent changes'})))
  assert.equal(new Set(revs).size, wts.length)
  await Promise.all(wts.map((wt, i) => finishWorktree({id: ids[i >> 1], folder: r, provider: i % 2 ? 'codex' : 'claude', dir, revision: revs[i], action: i % 2 ? 'discard' : 'branch'})))
  const branches = execFileSync('git', ['branch', '--list', 'dual/*'], {cwd: r}).toString().trim().split('\n').map(s => s.trim()).sort()
  assert.deepEqual(branches, ids.map(id => 'dual/' + id + '/claude'))
})
