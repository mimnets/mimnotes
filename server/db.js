// SQLite storage for notes, journal entries and links (built-in node:sqlite, no dependencies).
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { validTz } from '../public/js/remind.js';

// secret and vault items hold only encrypted text made in the browser; the server cannot read them.
// folder items hold folders (and folders inside folders). note, link and folder items can sit in a folder
// (parent = folder id); a note can also sit under another note (a sub-note). Secrets keep their folder inside
// their encrypted data, so the server never learns where a secret is filed.
// reminder items: title = what, body = note, day = first date, meta = { time, repeat, email, done }.
// settings item (one, id mimnotessettings01): body = JSON of app settings (appearance), so they sync
// to every device and are in the backups.
// file items: title = file name, meta = { size, ext, kind } set by the upload (files.js), bytes in DATA_DIR/files.
export const TYPES = new Set(['note', 'journal', 'link', 'secret', 'vault', 'folder', 'reminder', 'file', 'settings']);
const REPEATS = new Set(['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly']);
const NESTED = new Set(['note', 'link', 'folder', 'file']);
const ENCRYPTED = new Set(['secret', 'vault']);
const LIMITS = { title: 500, body: 2_000_000, url: 2048 };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export class ValidationError extends Error {}

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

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
    -- Reminder emails already sent, one row per reminder and time it went off.
    CREATE TABLE IF NOT EXISTS reminder_sent (id TEXT NOT NULL, occurrence TEXT NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY (id, occurrence));
    INSERT OR IGNORE INTO meta (key, value) VALUES ('seq', '0');
    -- Trash: what a deleted item held (the item itself becomes an empty tombstone for syncing), kept
    -- 30 days so it can be restored. data = JSON { title, body, url, day, meta, parent }.
    CREATE TABLE IF NOT EXISTS trash (id TEXT PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL, deleted_at INTEGER NOT NULL);
  `);
  // v2: link previews (title, description, image, site) stored as JSON.
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!cols.includes('meta')) db.exec("ALTER TABLE items ADD COLUMN meta TEXT NOT NULL DEFAULT ''");
  // v3: folders and sub-notes.
  if (!cols.includes('parent')) db.exec("ALTER TABLE items ADD COLUMN parent TEXT NOT NULL DEFAULT ''");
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
    parent: row.parent || '',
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
  // Tags: short lowercase words chosen by the user, at most 20.
  if (Array.isArray(m.tags)) {
    const tags = [...new Set(m.tags
      .filter((t) => typeof t === 'string')
      .map((t) => t.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-').slice(0, 40))
      .filter(Boolean))].slice(0, 20);
    if (tags.length) out.tags = tags;
  }
  return Object.keys(out).length ? JSON.stringify(out) : '';
}

// Folders: { order } = position among the folders next to it (set by dragging). No order = A–Z after the ordered ones.
// { space } = the page the folder belongs to (notes, links, files, secrets); none = notes (made before spaces).
const SPACES = new Set(['notes', 'links', 'files', 'secrets']);
function cleanFolder(m) {
  const out = {};
  const order = Number(m?.order);
  if (m?.order !== undefined && m?.order !== null && Number.isFinite(order) && Math.abs(order) < 1e12) out.order = order;
  if (SPACES.has(m?.space)) out.space = m.space;
  return Object.keys(out).length ? JSON.stringify(out) : '';
}

// Notes: { order } = position among the notes next to it (set by dragging); none = A–Z after the ordered ones.
function cleanNote(m) {
  const order = Number(m?.order);
  return m?.order !== undefined && m?.order !== null && Number.isFinite(order) && Math.abs(order) < 1e12 ? JSON.stringify({ order }) : '';
}

function cleanReminder(m) {
  const out = {};
  out.time = typeof m?.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(m.time) ? m.time : '09:00';
  out.repeat = REPEATS.has(m?.repeat) ? m.repeat : 'none';
  out.email = m?.email === true;
  out.done = m?.done === true;
  if (validTz(m?.tz)) out.tz = m.tz; // the time zone day + time are in (see remind.js)
  return JSON.stringify(out);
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
    meta: input.type === 'link' ? cleanMeta(input.meta) : input.type === 'reminder' ? cleanReminder(input.meta) : input.type === 'folder' ? cleanFolder(input.meta) : input.type === 'note' ? cleanNote(input.meta) : '',
    parent: NESTED.has(input.type) && typeof input.parent === 'string' ? input.parent : '',
  };
  if (item.parent && !ID_RE.test(item.parent)) throw new ValidationError('Bad folder');
  if (ENCRYPTED.has(item.type)) {
    if (!item.body.startsWith('{')) throw new ValidationError('Encrypted items must contain encrypted data');
    return { ...item, title: '', url: '', day: '', parent: '' };
  }
  if ((item.type === 'journal' || item.type === 'reminder') && !DAY_RE.test(item.day)) throw new ValidationError('A date is needed');
  if (item.type !== 'journal' && item.type !== 'reminder') item.day = '';
  if (item.type === 'folder' || item.type === 'file') item.body = '';
  if (item.type === 'settings') {
    if (item.body.length > 20_000) throw new ValidationError('Settings are too long');
    try { JSON.parse(item.body || '{}'); } catch { throw new ValidationError('Settings must be JSON'); }
    item.title = '';
  }
  if (item.type === 'file') item.url = '';
  if (item.type === 'link') {
    let u;
    try { u = new URL(item.url); } catch { throw new ValidationError('Link needs a valid URL'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ValidationError('Only http and https links are allowed');
  } else {
    item.url = '';
  }
  return item;
}

class Store {
  constructor(db) {
    this.db = db;
    this.q = {
      get: db.prepare('SELECT * FROM items WHERE id = ?'),
      nextSeq: db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'seq' RETURNING CAST(value AS INTEGER) AS seq"),
      curSeq: db.prepare("SELECT CAST(value AS INTEGER) AS seq FROM meta WHERE key = 'seq'"),
      insert: db.prepare(`INSERT INTO items (id, type, title, body, url, day, meta, parent, created_at, updated_at, version, deleted, seq)
                          VALUES (:id, :type, :title, :body, :url, :day, :meta, :parent, :created_at, :updated_at, :version, 0, :seq)`),
      update: db.prepare(`UPDATE items SET type = :type, title = :title, body = :body, url = :url, day = :day, meta = :meta, parent = :parent,
                          updated_at = :updated_at, version = :version, deleted = 0, seq = :seq WHERE id = :id`),
      trashPut: db.prepare('INSERT OR REPLACE INTO trash (id, type, data, deleted_at) VALUES (:id, :type, :data, :deleted_at)'),
      trashGet: db.prepare('SELECT * FROM trash WHERE id = ?'),
      trashList: db.prepare('SELECT t.* FROM trash t JOIN items i ON i.id = t.id AND i.deleted = 1 ORDER BY t.deleted_at DESC'),
      trashDel: db.prepare('DELETE FROM trash WHERE id = ?'),
      trashOld: db.prepare('SELECT id, type FROM trash WHERE deleted_at < ?'),
      trashAll: db.prepare('SELECT id, type FROM trash'),
      tombstone: db.prepare(`UPDATE items SET title = '', body = '', url = '', meta = '', parent = '', deleted = 1,
                             updated_at = :updated_at, version = :version, seq = :seq WHERE id = :id`),
      changes: db.prepare('SELECT * FROM items WHERE seq > ? ORDER BY seq LIMIT ?'),
      live: db.prepare('SELECT * FROM items WHERE deleted = 0 ORDER BY type, created_at'),
      counts: db.prepare('SELECT type, COUNT(*) AS n FROM items WHERE deleted = 0 GROUP BY type'),
      itemCount: db.prepare('SELECT COUNT(*) AS n FROM items'),
      metaGet: db.prepare('SELECT value FROM meta WHERE key = ?'),
      metaSet: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
      sentGet: db.prepare('SELECT 1 FROM reminder_sent WHERE id = ? AND occurrence = ?'),
      sentAdd: db.prepare('INSERT OR IGNORE INTO reminder_sent (id, occurrence, sent_at) VALUES (?, ?, ?)'),
      sentPrune: db.prepare('DELETE FROM reminder_sent WHERE sent_at < ?'),
      sessionAdd: db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)'),
      sessionGet: db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?'),
      sessionDel: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
      sessionDelOthers: db.prepare('DELETE FROM sessions WHERE token_hash != ?'),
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

  curSeq() {
    return this.q.curSeq.get().seq;
  }

  // Items ever stored, deleted ones included. 0 = a new, empty database.
  itemCount() {
    return this.q.itemCount.get().n;
  }

  // The sync "epoch": devices download everything again when it changes (see server.js, checkRestore).
  epoch() {
    return this.q.metaGet.get('epoch')?.value || '';
  }

  newEpoch() {
    const epoch = crypto.randomUUID();
    this.q.metaSet.run('epoch', epoch);
    return epoch;
  }

  // Called after every write with the new change number (server.js keeps it outside the database).
  changed() {
    this.onChange?.(this.curSeq());
  }

  // Create or update. baseVersion is the version the client edited; a mismatch is a conflict.
  // fileMeta: only from the upload (files.js). A file's size and type can't be changed from the browser.
  put(id, input, baseVersion, fileMeta = null) {
    if (!ID_RE.test(id)) throw new ValidationError('Bad id');
    const item = validate(input);
    if (item.parent === id) throw new ValidationError('An item cannot be inside itself');
    const out = this.transaction(() => {
      const existing = this.q.get.get(id);
      const now = Date.now();
      if (existing) {
        if (existing.version !== Number(baseVersion)) return { conflict: toClient(existing) };
        if (existing.type !== item.type) throw new ValidationError('Item type cannot change');
      }
      if (item.type === 'file') {
        if (fileMeta) item.meta = JSON.stringify(fileMeta);
        else if (existing && !existing.deleted) item.meta = existing.meta;
        else throw new ValidationError('Upload the file first');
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
    if (!out.conflict) this.changed();
    return out;
  }

  remove(id, baseVersion) {
    if (!ID_RE.test(id)) throw new ValidationError('Bad id');
    const out = this.transaction(() => {
      const existing = this.q.get.get(id);
      if (!existing) return { item: null };
      if (existing.deleted) return { item: toClient(existing) };
      if (existing.version !== Number(baseVersion)) return { conflict: toClient(existing) };
      const seq = this.q.nextSeq.get().seq;
      const now = Date.now();
      if (existing.type !== 'vault') {
        const { title, body, url, day, meta, parent } = existing;
        this.q.trashPut.run({ id, type: existing.type, data: JSON.stringify({ title, body, url, day, meta, parent }), deleted_at: now });
      }
      this.q.tombstone.run({ id, updated_at: now, version: existing.version + 1, seq });
      return { item: toClient(this.q.get.get(id)), wrote: true };
    });
    if (out.wrote) {
      delete out.wrote;
      this.changed();
    }
    return out;
  }

  // ---------- trash ----------

  // Deleted items that can still be restored, newest first. Long text is cut (the list only needs a
  // glimpse); secrets keep their (encrypted) body so the app can show their name.
  trashList() {
    return this.q.trashList.all().map((t) => {
      const d = JSON.parse(t.data);
      const body = t.type === 'secret' ? d.body : (d.body || '').slice(0, 300);
      return { id: t.id, type: t.type, title: d.title, url: d.url, day: d.day, parent: d.parent, meta: parseMeta(d.meta), body, deletedAt: t.deleted_at };
    });
  }

  trashItem(id) {
    const t = this.q.trashGet.get(id);
    return t ? { id: t.id, type: t.type, deletedAt: t.deleted_at } : null;
  }

  // Brings a deleted item back as it was (a new version, so every device gets it on its next sync).
  restore(id) {
    const out = this.transaction(() => {
      const t = this.q.trashGet.get(id);
      if (!t) return { item: null };
      const cur = this.q.get.get(id);
      this.q.trashDel.run(id);
      if (!cur) return { item: null };
      if (!cur.deleted) return { item: toClient(cur) }; // already back (e.g. edited on a device that missed the delete)
      const d = JSON.parse(t.data);
      const seq = this.q.nextSeq.get().seq;
      this.q.update.run({ id, type: cur.type, title: d.title || '', body: d.body || '', url: d.url || '', day: d.day || '', meta: d.meta || '', parent: d.parent || '', updated_at: Date.now(), version: cur.version + 1, seq });
      return { item: toClient(this.q.get.get(id)), wrote: true };
    });
    if (out.wrote) {
      delete out.wrote;
      this.changed();
    }
    return out;
  }

  // Removes items from the trash for good. Returns [{ id, type }] of what was removed (for file bytes).
  dropTrash(id = null) {
    return this.transaction(() => {
      const rows = id ? [this.q.trashGet.get(id)].filter(Boolean) : this.q.trashAll.all();
      for (const r of rows) this.q.trashDel.run(r.id);
      return rows.map((r) => ({ id: r.id, type: r.type }));
    });
  }

  pruneTrash(before) {
    const rows = this.q.trashOld.all(before);
    for (const r of rows) this.q.trashDel.run(r.id);
    return rows.length;
  }

  changes(since, limit = 500) {
    since = Math.max(Number(since) || 0, 0);
    const cur = this.curSeq();
    // A device that has seen more changes than exist here is out of step (the database went back): it must start over.
    if (since > cur) return { items: [], seq: 0, more: false, behind: true };
    const rows = this.q.changes.all(since, limit + 1);
    const more = rows.length > limit;
    const items = rows.slice(0, limit).map(toClient);
    const seq = items.length ? items[items.length - 1].seq : since;
    return { items, seq: more ? seq : Math.max(seq, cur), more };
  }

  liveItems() {
    return this.q.live.all().map(toClient);
  }

  // Ids of items of `type` deleted before `before` (ms).
  deletedIds(type, before) {
    return this.db.prepare('SELECT id FROM items WHERE deleted = 1 AND type = ? AND updated_at < ?').all(type, before).map((r) => r.id);
  }

  counts() {
    const out = { note: 0, journal: 0, link: 0, folder: 0 };
    for (const r of this.q.counts.all()) out[r.type] = r.n;
    return out;
  }

  wasSent(id, occurrence) {
    return !!this.q.sentGet.get(id, occurrence);
  }

  markSent(id, occurrence) {
    this.q.sentAdd.run(id, occurrence, Date.now());
    this.q.sentPrune.run(Date.now() - 400 * 24 * 3600 * 1000);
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

  // Signs out every other device; returns how many sessions were removed.
  removeOtherSessions(hash) {
    return Number(this.q.sessionDelOthers.run(hash).changes);
  }

  snapshot(file) {
    this.db.prepare('VACUUM INTO ?').run(file);
  }
}
