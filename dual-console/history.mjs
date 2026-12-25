import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'

const providers = ['codex', 'claude']
const panes = [...providers, 'unified']
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
function validate(ok) {
  if (!ok) throw new TypeError('Invalid history request.')
}
function key(scope, id) {
  validate(typeof scope === 'string' && /^[0-9a-f]{64}$/.test(scope))
  if (arguments.length > 1) validate(typeof id === 'string' && /^[0-9a-f]{32}$/.test(id))
}
function text(value, limit) {
  validate(typeof value === 'string' && value.length <= limit)
  return value
}
function fields(data, limit) {
  validate(object(data))
  const result = {}
  for (const name of panes) if (Object.hasOwn(data, name)) result[name] = text(data[name], limit)
  return result
}
function exchange(record) {
  validate(object(record) && ['both', ...providers].includes(record.mode))
  const question = text(record.question, 16000)
  validate(question.trim().length > 0)
  const answers = fields(record.answers, 64000)
  const meta = fields(record.meta ?? {}, 512)
  const history = {}
  validate(record.history === undefined || object(record.history))
  for (const name of providers) {
    const items = record.history?.[name] ?? []
    validate(Array.isArray(items) && items.length <= 3)
    let total = 0
    history[name] = Array.from(items, pair => {
      validate(object(pair))
      const q = text(pair.q, 16000)
      const a = text(pair.a, 24000)
      total += q.length + a.length
      validate(total <= 24000)
      return {q, a}
    })
  }
  const data={question,answers,meta,history,mode:record.mode}
  const extras={}
  for(const name of ['agy','copilot','deepseek','local']){
    if(!record.extras?.[name])continue
    const item=record.extras[name]
    extras[name]={answer:text(item.answer,32000),actual:text(item.actual,120)}
  }
  if(Object.keys(extras).length){data.extras=extras;data.equal=record.equal===true}
  const links={}
  for(const name of providers){
    const link=record.links?.[name]
    if(!link)continue
    for(const value of [link.id,link.ticket])validate(typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
    links[name]={id:link.id,ticket:link.ticket}
  }
  if(Object.keys(links).length)data.links=links
  return data
}
function header(row) {
  if (!row) throw new Error('History entry unavailable or changed. Refresh history and try again.')
  return {id:row.id, title:row.title, updated:row.updated, pinned:!!row.pinned, sessionId:row.session_id ?? row.id}
}
const unpack = row => ({...header(row), ...exchange(JSON.parse(row.body))})

const fold = str => str.normalize('NFKC').toLowerCase()
const summary = 'id, title, updated, pinned, session_id'

export class History {
  #db
  constructor(dir) {
    mkdirSync(dir, {recursive:true})
    const db = this.#db = new DatabaseSync(join(dir, 'history.sqlite'))
    try {
      db.exec(`
        PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        PRAGMA secure_delete=ON;
        PRAGMA trusted_schema=OFF;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS exchanges (
          id TEXT PRIMARY KEY, scope TEXT NOT NULL, title TEXT NOT NULL,
          updated INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
          body TEXT NOT NULL, session_id TEXT
        ) STRICT;
        CREATE INDEX IF NOT EXISTS history_order
          ON exchanges(scope, pinned DESC, updated DESC);
      `)
      // A null parent denotes a root. Older databases and standalone inserts
      // therefore need no backfill. Serialize schema inspection across launches.
      if (!db.prepare('PRAGMA table_info(exchanges)').all().some(c => c.name === 'session_id')) {
        db.exec('ALTER TABLE exchanges ADD COLUMN session_id TEXT')
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS history_session
          ON exchanges(scope, coalesce(session_id,id));
        CREATE INDEX IF NOT EXISTS history_children
          ON exchanges(scope,session_id) WHERE session_id IS NOT NULL;
        -- Legacy remove() deletes one exchange. Promote its oldest child
        -- so any remaining follow-ups are still accessible in the rail.
        CREATE TRIGGER IF NOT EXISTS history_remove_root
          AFTER DELETE ON exchanges WHEN OLD.session_id IS NULL AND EXISTS (
            SELECT 1 FROM exchanges WHERE scope=OLD.scope AND session_id=OLD.id
          ) BEGIN
            UPDATE exchanges SET session_id=(
              SELECT id FROM exchanges WHERE scope=OLD.scope AND session_id=OLD.id
              ORDER BY rowid LIMIT 1
            ) WHERE scope=OLD.scope AND session_id=OLD.id;
            UPDATE exchanges SET session_id=NULL WHERE scope=OLD.scope AND id=session_id;
          END;
        CREATE TABLE IF NOT EXISTS continuity(scope TEXT,root TEXT,state TEXT,PRIMARY KEY(scope,root));
        CREATE TABLE IF NOT EXISTS bookmarks(scope TEXT,workspace TEXT,root TEXT,PRIMARY KEY(scope,workspace));
        CREATE TABLE IF NOT EXISTS turn_versions(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,rev INTEGER DEFAULT 1);
        INSERT OR IGNORE INTO turn_versions(id) SELECT id FROM exchanges ORDER BY rowid;
        CREATE TRIGGER IF NOT EXISTS version_new AFTER INSERT ON exchanges BEGIN
          INSERT INTO turn_versions(id) VALUES(NEW.id);
        END;
        CREATE TRIGGER IF NOT EXISTS version_edit AFTER UPDATE OF body ON exchanges WHEN OLD.body<>NEW.body BEGIN
          UPDATE turn_versions SET rev=rev+1 WHERE id=NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS preserve_chat_preferences BEFORE DELETE ON exchanges
        WHEN OLD.session_id IS NULL AND EXISTS(SELECT 1 FROM exchanges WHERE scope=OLD.scope AND session_id=OLD.id)
        BEGIN
          UPDATE continuity SET root=(SELECT id FROM exchanges WHERE scope=OLD.scope AND session_id=OLD.id ORDER BY rowid LIMIT 1),
            state=json_set(state,'$.links',json('{}'),'$.summaries',json('{}'),'$.generation',coalesce(json_extract(state,'$.generation'),0)+1)
            WHERE scope=OLD.scope AND root=OLD.id;
          UPDATE bookmarks SET root=(SELECT id FROM exchanges WHERE scope=OLD.scope AND session_id=OLD.id ORDER BY rowid LIMIT 1)
            WHERE scope=OLD.scope AND root=OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS version_delete AFTER DELETE ON exchanges BEGIN
          DELETE FROM turn_versions WHERE id=OLD.id;
          DELETE FROM continuity WHERE root=OLD.id;
          DELETE FROM bookmarks WHERE root=OLD.id;
        END;
        COMMIT;
      `)
      // Search decoded text only. Metadata and previous exchanges are not search hits.
      db.function('matches_exchange', {deterministic:true}, (body, needle) => {
        const {question, answers} = JSON.parse(body)
        return Number([question, ...Object.values(answers)].some(s => fold(s).includes(needle)))
      })
    } catch (error) { db.close(); throw error }
  }

  bookmark(scope,workspace,root){
    key(scope)
    const w=text(workspace||'',4096).toLowerCase()
    if(root===null)this.#db.prepare('DELETE FROM bookmarks WHERE scope=? AND workspace=?').run(scope,w)
    else if(root){
      key(scope,root)
      this.#db.prepare('INSERT OR REPLACE INTO bookmarks SELECT scope,?,id FROM exchanges WHERE scope=? AND id=? AND session_id IS NULL').run(w,scope,root)
    }
    return this.#db.prepare('SELECT root FROM bookmarks WHERE scope=? AND workspace=?').get(scope,w)?.root
  }
  context(scope,root,change){
    key(scope,root)
    const db=this.#db
    db.exec(change?'BEGIN IMMEDIATE':'BEGIN')
    try{
      const turns=db.prepare('SELECT e.id,seq,rev,body FROM exchanges e JOIN turn_versions v ON e.id=v.id WHERE scope=? AND coalesce(session_id,e.id)=? ORDER BY seq').all(scope,root).map(({id,seq,rev,body})=>{
        const {question:q,answers}=JSON.parse(body)
        return {id,seq,rev,q,answers}
      })
      validate(turns.length>0)
      const state=JSON.parse(db.prepare('SELECT state FROM continuity WHERE scope=? AND root=?').get(scope,root)?.state||'{"notes":"","sharePeer":true,"links":{},"summaries":{}}')
      if(change){
        change(state,turns)
        db.prepare('INSERT OR REPLACE INTO continuity VALUES(?,?,?)').run(scope,root,JSON.stringify(state))
      }
      db.exec('COMMIT')
      return {...state,turns}
    }catch(e){db.exec('ROLLBACK');throw e}
  }

  list(scope, search='') {
    key(scope)
    const needle = fold(text(search,16000).trim())
    const where = needle ? 'AND matches_exchange(body, ?)' : ''
    const sql = 'SELECT '+summary+' FROM exchanges WHERE scope=? '+where+
      ' ORDER BY pinned DESC, updated DESC, rowid DESC'
    return this.#db.prepare(sql).all(scope, ...(needle ? [needle] : [])).map(header)
  }

  sessions(scope, search='') {
    key(scope)
    const needle = fold(text(search,16000).trim())
    // Filter groups after aggregation so a match on a reply retains the full
    // count, the latest timestamp and the original question as the title.
    const sql = `WITH groups AS (
      SELECT coalesce(session_id,id) AS root, count(*) AS count,
        max(updated) AS updated, max(rowid) AS last
      FROM exchanges WHERE scope=?
      GROUP BY coalesce(session_id,id)
      ${needle ? 'HAVING max(matches_exchange(body, ?))' : ''}
    )
    SELECT e.id, e.title, g.updated, e.pinned, g.count
    FROM groups g JOIN exchanges e ON e.id=g.root AND e.scope=?
    WHERE e.session_id IS NULL
    ORDER BY e.pinned DESC, g.updated DESC, g.last DESC`
    const rows=this.#db.prepare(sql).all(scope, ...(needle ? [needle] : []), scope)
    return rows.map(row => ({...row, pinned:!!row.pinned}))
  }

  conversation(scope,id) {
    key(scope,id)
    // Row insertion order stays fixed when an older response is regenerated.
    return this.#db.prepare(`SELECT * FROM exchanges WHERE scope=? AND coalesce(session_id,id)=?
      ORDER BY rowid`).all(scope,id).map(unpack)
  }

  deleteSession(scope,id) {
    key(scope,id)
    return this.#db.prepare('DELETE FROM exchanges WHERE scope=? AND coalesce(session_id,id)=?')
      .run(scope,id).changes
  }

  save(scope, record) {
    key(scope)
    const data = exchange(record)
    if (record.sessionId !== undefined) key(scope,record.sessionId)
    const session = record.sessionId ?? null
    const title = Array.from(data.question.trim().replace(/\s+/g,' ')).slice(0,88).join('')
    const body = JSON.stringify(data)
    const now = Date.now()
    if (record.id === undefined) {
      const id = randomBytes(16).toString('hex')
      // Check and append in one statement so deletion in another window
      // cannot create a dangling group or revive a deleted conversation.
      return header(this.#db.prepare(`INSERT INTO exchanges(id,scope,title,updated,body,session_id)
        SELECT ?,?,?,?,?,? WHERE ? IS NULL OR EXISTS (
          SELECT 1 FROM exchanges WHERE scope=? AND id=? AND session_id IS NULL
        ) RETURNING ${summary}`).get(id,scope,title,now,body,session,session,scope,session))
    }
    key(scope, record.id)
    // Pinning is independent of answer updates. Supplying the original timestamp
    // also protects an edit from replacing a newer version from another window.
    const version = record.updated
    validate(version === undefined || Number.isSafeInteger(version))
    return header(this.#db.prepare(`UPDATE exchanges SET title=?,updated=max(updated+1,?),body=?
      WHERE scope=? AND id=? AND (? IS NULL OR updated=?)
        AND (? IS NULL OR coalesce(session_id,id)=?) RETURNING ${summary}`)
      .get(title,now,body,scope,record.id,version ?? null,version ?? null,session,session))
  }

  get(scope,id) {
    key(scope,id)
    const row = this.#db.prepare('SELECT * FROM exchanges WHERE scope=? AND id=?').get(scope,id)
    return unpack(row)
  }

  pin(scope,id,pinned) {
    key(scope,id)
    validate(typeof pinned === 'boolean')
    return header(this.#db.prepare('UPDATE exchanges SET pinned=? WHERE scope=? AND id=? RETURNING '+summary)
      .get(Number(pinned),scope,id))
  }

  remove(scope,id) {
    key(scope,id)
    return this.#db.prepare('DELETE FROM exchanges WHERE scope=? AND id=?').run(scope,id).changes > 0
  }

  expire(scope,days) {
    key(scope)
    validate([7,30,90,365].includes(days))
    return this.#db.prepare(`DELETE FROM exchanges WHERE scope=? AND coalesce(session_id,id) IN (
      SELECT coalesce(session_id,id) FROM exchanges WHERE scope=? GROUP BY coalesce(session_id,id)
      HAVING max(updated) < ? AND max(pinned)=0
    )`).run(scope,scope,Date.now()-days*86400000).changes
  }

  clear(scope) {
    key(scope)
    return this.#db.prepare('DELETE FROM exchanges WHERE scope=?').run(scope).changes
  }

  close() { if (this.#db.isOpen) this.#db.close() }
}
