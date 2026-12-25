// Agent mode (C23, Claude): what a proposed command or file change could actually do.
// Pure: no I/O. Used to describe risk on approval cards and to enforce the project-copy boundary.
import path from 'node:path'

// Paths inside a project copy that agents may not change without an explicit approval.
const PROTECTED = [/^\.git(\/|$)/i, /^\.vscode\/tasks\.json$/i, /^\.github\/workflows\//i, /^\.claude(\/|$)/i, /^\.codex(\/|$)/i,
  /^(agents|claude)\.md$/i, /(^|\/)package\.json$/i, /(^|\/)\.npmrc$/i, /(^|\/)\.env(\..*)?$/i, /(^|\/)\.git(hooks|modules|attributes|config)?$/i]

const norm = p => path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase()

// True when target is root itself or inside it (case-insensitive, Windows-safe, no ".." escapes).
export function inside(root, target) {
  const r = norm(root), t = norm(target)
  return t === r || t.startsWith(r + path.sep.toLowerCase()) || t.startsWith(r + '/')
}

// Classify a file path an agent wants to write. Relative paths resolve against the project copy.
export function checkPath(worktree, file) {
  if (typeof file !== 'string' || !file.trim() || file.includes('\0')) return {allowed: false, reason: 'invalid path'}
  const full = path.resolve(worktree, file)
  if (!inside(worktree, full)) return {allowed: false, reason: 'outside the project copy', full}
  const rel = path.relative(worktree, full).split(path.sep).join('/')
  if (PROTECTED.some(re => re.test(rel))) return {allowed: true, protected: true, reason: 'protected file (' + rel + ')', full, rel}
  return {allowed: true, protected: false, full, rel}
}

const RULES = [
  [/\b(curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm|Start-BitsTransfer|ssh|scp|sftp|ftp|telnet|nc|ncat)\b/i, 'network access'],
  [/\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci|update|publish)\b|\bpip3?\s+install\b|\bpython\s+-m\s+pip\b|\bwinget\b|\bchoco\b|\bscoop\b|\bInstall-(Module|Package)\b|\bcargo\s+install\b|\bgo\s+(get|install)\b/i, 'installs software (network access)'],
  [/\bgit\s+(clone|fetch|pull|push|remote|submodule)\b/i, 'git network or remote change'],
  [/\bgit\s+(commit|reset|checkout|switch|restore|rebase|merge|cherry-pick|revert|tag|branch|stash|clean|config|worktree|update-ref|gc|filter-branch)\b/i, 'changes git state'],
  [/\b(rm|rmdir|rd|del|erase|Remove-Item|ri|Clear-Content|format|mkfs|shred)\b/i, 'deletes files'],
  [/\b(sudo|runas)\b|-Verb\s+RunAs|\b(reg(\.exe)?)\s+(add|delete|import)\b|Set-ItemProperty\s+-Path\s+['"]?HK|\bschtasks\b|\bsc(\.exe)?\s+(create|config|delete|start|stop)\b|\bnetsh\b|Set-ExecutionPolicy|\bbcdedit\b|\bshutdown\b|Stop-Computer|Restart-Computer/i, 'system or administrator change'],
  [/\b(Stop-Process|taskkill|kill)\b/i, 'stops processes'],
  [/\b(npm|pnpm|yarn)\s+(run|test|start|exec)\b|\bnpx\b|(^|[\s;&|(])(node|python3?|py|pytest)(\.exe)?(\s|$)|\bdotnet\b|\bmvn\b|\bgradle\b|\bcargo\s+(run|test|build)\b|\bmake\b|\.ps1\b|\.bat\b|\.cmd\b|(^|[\s;&|(])(bash|sh|pwsh|powershell)(\.exe)?(\s|$)|Invoke-Expression|\biex\b/i, 'runs code or scripts'],
  [/(^|[^-=2])>{1,2}\s*[^&\s]|\bSet-Content\b|\bAdd-Content\b|\bOut-File\b|\bNew-Item\b|\bCopy-Item\b|\bMove-Item\b|\bRename-Item\b|\bcopy\b|\bmove\b|\bren\b|\bmkdir\b|\bmd\b|\btouch\b|\bsed\s+-i\b/i, 'writes or moves files'],
  [/\$env:|%[A-Z_]+%|\benv\b|\bprintenv\b|\bset\b\s*$|Get-ChildItem\s+env:/i, 'reads environment variables'],
]

// Describe a shell command's risk in plain words. Never used to auto-approve.
// Codex on Windows wraps every command as "...\\powershell.exe" -Command '<inner>'. Judge the inner command.
export function unwrapShell(command) {
  const s = String(command || '').trim()
  const m = s.match(/^"?(?:[A-Za-z]:[\\/][^"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-NoProfile\s+|-NoLogo\s+|-NonInteractive\s+)*-Command\s+([\s\S]+)$/i)
  if (!m) return s
  let inner = m[1].trim()
  if ((inner.startsWith("'") && inner.endsWith("'")) || (inner.startsWith('"') && inner.endsWith('"'))) inner = inner.slice(1, -1)
  return inner.replace(/''/g, "'").replace(/\\"/g, '"')
}

export function classifyCommand(command, worktree) {
  const text = unwrapShell(command)
  const risk = []
  for (const [re, label] of RULES) if (re.test(text) && !risk.includes(label)) risk.push(label)
  // Absolute paths, home shortcuts and parent escapes that leave the project copy.
  const paths = text.match(/[A-Za-z]:[\\/][^\s'"`;|&<>]*|\\\\[^\s'"`;|&<>]+|(?:^|[\s'"=])\/[a-z]\/[^\s'"`;|&<>]*|~[\\/][^\s'"`;|&<>]*|\.\.[\\/]/g) || []
  for (const raw of paths) {
    const p = raw.trim().replace(/^['"=]/, '')
    const win = /^\/[a-z]\//i.test(p) ? p[1] + ':' + p.slice(2) : p
    if (/^\.\.[\\/]/.test(p) || /^~[\\/]/.test(p) || /^\\\\/.test(p) || !worktree || !inside(worktree, win)) { risk.push('reaches outside the project copy'); break }
  }
  if (!risk.length) risk.push('runs a command in the project copy')
  const kind = risk.some(r => /network|git network/.test(r)) ? 'network' : risk.includes('changes git state') ? 'git' : 'command'
  return {kind, risk}
}

// Approval details are shown in full; the host refuses details over 150,000 characters, so anything
// larger is cut with a visible marker and a risk label, never silently.
export const DETAIL_MAX = 140000
export function fitDetail(text, risk) {
  text = String(text ?? '')
  if (text.length <= DETAIL_MAX) return text
  if (risk && !risk.includes('too large to show in full')) risk.push('too large to show in full')
  return text.slice(0, DETAIL_MAX) + '\n[showing the first ' + DETAIL_MAX.toLocaleString('en-US') + ' of ' + text.length.toLocaleString('en-US') + ' characters]'
}

// Plain description of a proposed edit for an approval card.
export function describeEdit(check, summary) {
  const risk = []
  if (check.protected) risk.push(check.reason)
  if (!risk.length) risk.push('edits a file in the project copy')
  return {kind: 'edit', risk, detail: fitDetail((check.rel || check.full || '') + (summary ? '\n' + summary : ''), risk)}
}
