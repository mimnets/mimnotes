// SQLite storage for notes, journal entries and links (built-in node:sqlite, no dependencies).
import { DatabaseSync } from 'node:sqlite';

// secret and vault items hold only encrypted text made in the browser; the server cannot read them.
export const TYPES = new Set(['note', 'journal', 'link', 'secret', 'vault']);
const ENCRYPTED = new Set(['secret', 'vault']);
const LIMITS = { title: 500, body: 2_000_000, url: 2048 };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export class ValidationError extends Error {}

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS items (
      id         TEXT PRIMARY KEY,
      type       TEXT NOT NULL,
      title      TEXT NOT NULL DEFAULT '',
      body       TEXT NOT NULL DEFAULT '',
      url        TEXT NOT NULL DEFAULT '',
      day        TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      version    INTEGER NOT NULL DEFAULT 1,
      deleted    INTEGER NOT NULL DEFAULT 0,
      seq        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS items_seq ON items (seq);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT OR IGNORE INTO meta (key, value) VALUES ('seq', '0');
  `);
  // v2: link previews (title, description, image, site) stored as JSON.
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!cols.includes('meta')) db.exec("ALTER TABLE items ADD COLUMN meta TEXT NOT NULL DEFAULT ''");
  return new Store(db);
}

function toClient(row) {
  if (!row) return null;
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    url: row.url,
    day: row.day,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    deleted: !!row.deleted,
    seq: row.seq,
    meta: parseMeta(row.meta),
  };
}

function parseMeta(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
}

// Link preview details sent by the app; only short text fields are kept.
function cleanMeta(m) {
  if (!m || typeof m !== 'object') return '';
  const out = {};
  for (const [k, max] of [['description', 600], ['image', 2048], ['site', 120]]) {
    if (typeof m[k] === 'string' && m[k].trim()) out[k] = m[k].trim().slice(0, max);
  }
  if (out.image && !/^https?:\/\//i.test(out.image)) delete out.image;
  return Object.keys(out).length ? JSON.stringify(out) : '';
}

function str(v, name) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new ValidationError(`${name} must be text`);
  if (v.length > LIMITS[name]) throw new ValidationError(`${name} is too long`);
  return v;
}

function validate(input) {
  if (!input || typeof input !== 'object') throw new ValidationError('Missing item');
  if (!TYPES.has(input.type)) throw new ValidationError('Unknown item type');
  const item = {
    type: input.type,
    title: str(input.title, 'title'),
    body: str(input.body, 'body'),
    url: str(input.url, 'url'),
    day: typeof input.day === 'string' ? input.day : '',
    meta: input.type === 'link' ? cleanMeta(input.meta) : '',
  };
  if (ENCRYPTED.has(item.type)) {
    if (!item.body.startsWith('{')) throw new ValidationError('Encrypted items must contain encrypted data');
    return { ...item, title: '', url: '', day: '' };
  }
  if (item.type === 'journal' && !DAY_RE.test(item.day)) throw new ValidationError('Journal entry needs a date');
  if (item.type !== 'journal') item.day = '';
  if (item.type === 'link') {
    let u;
    try { u = new URL(item.url); } catch { throw new ValidationError('Link needs a valid URL'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ValidationError('Only http and https links are allowed');
  } else {
    item.url = '';
  }
  return item;
}

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

class Store {
  constructor(db) {
    this.db = db;
    this.q = {
      get: db.prepare('SELECT * FROM items WHERE id = ?'),
      nextSeq: db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'seq' RETURNING CAST(value AS INTEGER) AS seq"),
      curSeq: db.prepare("SELECT CAST(value AS INTEGER) AS seq FROM meta WHERE key = 'seq'"),
      insert: db.prepare(`INSERT INTO items (id, type, title, body, url, day, meta, created_at, updated_at, version, deleted, seq)
                          VALUES (:id, :type, :title, :body, :url, :day, :meta, :created_at, :updated_at, :version, 0, :seq)`),
      update: db.prepare(`UPDATE items SET type = :type, title = :title, body = :body, url = :url, day = :day, meta = :meta,
                          updated_at = :updated_at, version = :version, deleted = 0, seq = :seq WHERE id = :id`),
      tombstone: db.prepare(`UPDATE items SET title = '', body = '', url = '', meta = '', deleted = 1,
                             updated_at = :updated_at, version = :version, seq = :seq WHERE id = :id`),
      changes: db.prepare('SELECT * FROM items WHERE seq > ? ORDER BY seq LIMIT ?'),
      live: db.prepare('SELECT * FROM items WHERE deleted = 0 ORDER BY type, created_at'),
      counts: db.prepare('SELECT type, COUNT(*) AS n FROM items WHERE deleted = 0 GROUP BY type'),
      sessionAdd: db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)'),
      sessionGet: db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?'),
      sessionDel: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
      sessionPrune: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    };
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  get(id) {
    return toClient(this.q.get.get(id));
  }

  // Create or update. baseVersion is the version the client edited; a mismatch is a conflict.
  put(id, input, baseVersion) {
    if (!ID_RE.test(id)) throw new ValidationError('Bad id');
    const item = validate(input);
    return this.transaction(() => {
      const existing = this.q.get.get(id);
      const now = Date.now();
      if (existing) {
        if (existing.version !== Number(baseVersion)) return { conflict: toClient(existing) };
        if (existing.type !== item.type) throw new ValidationError('Item type cannot change');
      }
      const seq = this.q.nextSeq.get().seq;
      const row = { id, ...item, updated_at: now, seq };
      if (existing) {
        this.q.update.run({ ...row, version: existing.version + 1 });
      } else {
        const created = Number(input.createdAt);
        const createdAt = Number.isFinite(created) && created > 0 && created <= now ? created : now;
        this.q.insert.run({ ...row, created_at: createdAt, version: 1 });
      }
      return { item: toClient(this.q.get.get(id)) };
    });
  }

  remove(id, baseVersion) {
    if (!ID_RE.test(id)) throw new ValidationError('Bad id');
    return this.transaction(() => {
      const existing = this.q.get.get(id);
      if (!existing) return { item: null };
      if (existing.deleted) return { item: toClient(existing) };
      if (existing.version !== Number(baseVersion)) return { conflict: toClient(existing) };
      const seq = this.q.nextSeq.get().seq;
      this.q.tombstone.run({ id, updated_at: Date.now(), version: existing.version + 1, seq });
      return { item: toClient(this.q.get.get(id)) };
    });
  }

  changes(since, limit = 500) {
    const rows = this.q.changes.all(Number(since) || 0, limit + 1);
    const more = rows.length > limit;
    const items = rows.slice(0, limit).map(toClient);
    const seq = items.length ? items[items.length - 1].seq : Math.max(Number(since) || 0, 0);
    return { items, seq: more ? seq : Math.max(seq, this.q.curSeq.get().seq), more };
  }

  liveItems() {
    return this.q.live.all().map(toClient);
  }

  counts() {
    const out = { note: 0, journal: 0, link: 0 };
    for (const r of this.q.counts.all()) out[r.type] = r.n;
    return out;
  }

  addSession(hash, ttlMs) {
    const now = Date.now();
    this.q.sessionPrune.run(now);
    this.q.sessionAdd.run(hash, now, now + ttlMs);
  }

  hasSession(hash) {
    return !!this.q.sessionGet.get(hash, Date.now());
  }

  removeSession(hash) {
    this.q.sessionDel.run(hash);
  }

  snapshot(file) {
    this.db.prepare('VACUUM INTO ?').run(file);
  }
}
