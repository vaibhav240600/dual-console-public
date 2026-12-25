// Efficiency mode: local preference store (C6-L, owned by Claude).
// Stores only whitelisted labels (category, tier, outcome), a day number, and an HMAC-hashed scope.
// Never stores prompt text, answers, emails, account ids or provider data. Never trains external models.
// new Learning(dir, {now, maxRows, maxDays}?) · stats(scope) · record(scope, {category, tier, outcome}) · reset(scope) · close()
// C14-A split learning: splitStats(scope) · recordSplit(scope, event) · resetSplits(scope). Labels and numbers only.
import {DatabaseSync} from 'node:sqlite'
import {createHmac, randomBytes} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {CATEGORIES, TIERS, SPLIT_MODES, ASSIGNMENTS} from './router.mjs'

export const OUTCOMES = ['positive', 'negative']
export const CHECKS = ['pass', 'fail', 'none']
const SPLIT_KEYS = ['category', 'mode', 'assignment', 'recommended', 'checks', 'rounds', 'requests', 'credits', 'minutes', 'rating', 'expMet', 'expPartial', 'expTotal']
export const MAX_EXPECTATIONS = 7
const intIn = (v, max) => Number.isInteger(v) && v >= 0 && v <= max
const DAY = 86400000
const SCHEMA = 1

export class Learning {
  #db
  #key
  #now
  #maxRows
  #maxDays

  constructor(dir, {now = () => Date.now(), maxRows = 5000, maxDays = 90} = {}) {
    if (typeof dir !== 'string' || !dir.trim()) throw new TypeError('Learning needs a folder path.')
    if (!Number.isInteger(maxRows) || maxRows < 1 || !Number.isInteger(maxDays) || maxDays < 1) throw new TypeError('Invalid limits.')
    fs.mkdirSync(dir, {recursive: true})
    this.#now = now
    this.#maxRows = maxRows
    this.#maxDays = maxDays
    const db = this.#db = new DatabaseSync(path.join(dir, 'learning.sqlite'))
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS events(
        id INTEGER PRIMARY KEY,
        scope TEXT NOT NULL CHECK(length(scope) = 32),
        category TEXT NOT NULL, tier TEXT NOT NULL, outcome TEXT NOT NULL,
        day INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS events_scope ON events(scope, category, tier);
      CREATE TABLE IF NOT EXISTS split_events(
        id INTEGER PRIMARY KEY,
        scope TEXT NOT NULL CHECK(length(scope) = 32),
        category TEXT NOT NULL, mode TEXT NOT NULL, assignment TEXT NOT NULL, recommended TEXT,
        checks TEXT NOT NULL, rounds INTEGER NOT NULL, requests INTEGER NOT NULL, credits REAL, minutes INTEGER NOT NULL,
        rating TEXT, day INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS split_scope ON split_events(scope, category, mode, assignment);`)
    // C14-E: expectation tracing columns, added in place to databases created before them.
    const columns = db.prepare('PRAGMA table_info(split_events)').all().map(c => String(c.name))
    for (const c of ['expMet', 'expPartial', 'expTotal']) if (!columns.includes(c)) db.exec('ALTER TABLE split_events ADD COLUMN ' + c + ' INTEGER')
    const version = db.prepare("SELECT v FROM meta WHERE k = 'schema'").get()
    if (!version) db.prepare("INSERT INTO meta(k, v) VALUES ('schema', ?)").run(String(SCHEMA))
    else if (String(version.v) !== String(SCHEMA)) throw new Error('Unsupported learning schema ' + version.v + '.')
    // Per-install random key: scope hashes cannot be matched to an email or profile id without it.
    let key = db.prepare("SELECT v FROM meta WHERE k = 'key'").get()
    if (!key) {
      db.prepare("INSERT OR IGNORE INTO meta(k, v) VALUES ('key', ?)").run(randomBytes(32))
      key = db.prepare("SELECT v FROM meta WHERE k = 'key'").get()
    }
    this.#key = Buffer.from(key.v)
  }

  #scope(scope) {
    if (typeof scope !== 'string' || !scope || scope.length > 512) throw new TypeError('Invalid scope.')
    return createHmac('sha256', this.#key).update(scope).digest('hex').slice(0, 32)
  }

  #today() { return Math.floor(this.#now() / DAY) }

  stats(scope) {
    const rows = this.#db.prepare(`SELECT category, tier,
        SUM(outcome = 'positive') AS positive, SUM(outcome = 'negative') AS negative
      FROM events WHERE scope = ? AND day > ? GROUP BY category, tier ORDER BY category, tier`)
      .all(this.#scope(scope), this.#today() - this.#maxDays)
    return rows.map(r => ({category: String(r.category), tier: String(r.tier), positive: Number(r.positive), negative: Number(r.negative)}))
  }

  record(scope, {category, tier, outcome} = {}) {
    if (!CATEGORIES.includes(category)) throw new TypeError('Unknown category.')
    if (!TIERS.includes(tier)) throw new TypeError('Unknown tier.')
    if (!OUTCOMES.includes(outcome)) throw new TypeError('Unknown outcome.')
    const hashed = this.#scope(scope)
    const today = this.#today()
    const db = this.#db
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO events(scope, category, tier, outcome, day) VALUES (?, ?, ?, ?, ?)').run(hashed, category, tier, outcome, today)
      db.prepare('DELETE FROM events WHERE day <= ?').run(today - this.#maxDays)
      db.prepare('DELETE FROM events WHERE id IN (SELECT id FROM events ORDER BY id DESC LIMIT -1 OFFSET ?)').run(this.#maxRows)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }

  reset(scope) {
    this.#db.prepare('DELETE FROM events WHERE scope = ?').run(this.#scope(scope))
  }

  splitStats(scope) {
    const rows = this.#db.prepare(`SELECT category, mode, assignment, COUNT(*) AS count,
        SUM(checks = 'pass') AS passes, SUM(checks = 'fail') AS fails,
        SUM(rating = 'positive') AS positive, SUM(rating = 'negative') AS negative,
        SUM(recommended IS NOT NULL AND recommended != assignment) AS overrides,
        AVG(requests) AS avgRequests, AVG(rounds) AS avgRounds, AVG(minutes) AS avgMinutes,
        AVG(credits) AS avgCredits, COUNT(credits) AS creditSamples,
        COUNT(expTotal) AS traced, SUM(expMet + 0.5 * expPartial) AS expScore, SUM(expTotal) AS expTotal
      FROM split_events WHERE scope = ? AND day > ? GROUP BY category, mode, assignment ORDER BY category, mode, assignment`)
      .all(this.#scope(scope), this.#today() - this.#maxDays)
    const r2 = v => Math.round(Number(v) * 100) / 100
    return rows.map(r => ({category: String(r.category), mode: String(r.mode), assignment: String(r.assignment), count: Number(r.count),
      passes: Number(r.passes), fails: Number(r.fails), positive: Number(r.positive), negative: Number(r.negative), overrides: Number(r.overrides),
      avgRequests: r2(r.avgRequests), avgRounds: r2(r.avgRounds), avgMinutes: r2(r.avgMinutes),
      avgCredits: Number(r.creditSamples) ? r2(r.avgCredits) : null, creditSamples: Number(r.creditSamples),
      traced: Number(r.traced), expMetRate: Number(r.traced) && Number(r.expTotal) ? r2(Number(r.expScore) / Number(r.expTotal)) : null}))
  }

  // One finished split task. The actual assignment is stored apart from the recommendation, so overrides never count as proof.
  recordSplit(scope, event = {}) {
    if (!event || typeof event !== 'object' || Object.keys(event).some(k => !SPLIT_KEYS.includes(k))) throw new TypeError('Unknown split field.')
    const {category, mode, assignment, recommended = null, checks, rounds, requests, credits = null, minutes, rating = null,
      expMet = null, expPartial = null, expTotal = null} = event
    if (!CATEGORIES.includes(category)) throw new TypeError('Unknown category.')
    if (!SPLIT_MODES.includes(mode)) throw new TypeError('Unknown mode.')
    if (!ASSIGNMENTS.includes(assignment)) throw new TypeError('Unknown assignment.')
    if (recommended !== null && !ASSIGNMENTS.includes(recommended)) throw new TypeError('Unknown recommendation.')
    if (!CHECKS.includes(checks)) throw new TypeError('Unknown check result.')
    if (!intIn(rounds, 20) || !intIn(requests, 1000) || !intIn(minutes, 1440)) throw new TypeError('Invalid count.')
    if (credits !== null && !(typeof credits === 'number' && Number.isFinite(credits) && credits >= 0 && credits <= 100000)) throw new TypeError('Invalid credits.')
    if (rating !== null && !OUTCOMES.includes(rating)) throw new TypeError('Unknown rating.')
    const traced = [expMet, expPartial, expTotal]
    if (traced.some(v => v !== null) && !(intIn(expTotal, MAX_EXPECTATIONS) && expTotal >= 1 && intIn(expMet, MAX_EXPECTATIONS)
      && intIn(expPartial, MAX_EXPECTATIONS) && expMet + expPartial <= expTotal)) throw new TypeError('Invalid expectation counts.')
    const hashed = this.#scope(scope)
    const today = this.#today()
    const db = this.#db
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`INSERT INTO split_events(scope, category, mode, assignment, recommended, checks, rounds, requests, credits, minutes, rating, day, expMet, expPartial, expTotal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(hashed, category, mode, assignment, recommended, checks, rounds, requests, credits, minutes, rating, today, expMet, expPartial, expTotal)
      db.prepare('DELETE FROM split_events WHERE day <= ?').run(today - this.#maxDays)
      db.prepare('DELETE FROM split_events WHERE id IN (SELECT id FROM split_events ORDER BY id DESC LIMIT -1 OFFSET ?)').run(this.#maxRows)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }

  resetSplits(scope) {
    this.#db.prepare('DELETE FROM split_events WHERE scope = ?').run(this.#scope(scope))
  }

  close() {
    this.#db.close()
  }
}
