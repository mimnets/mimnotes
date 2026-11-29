// Restore a backup snapshot from the app (⋯ → Backup → Restore…), from this server's backups or
// from Google Drive. Two steps, so the database is never swapped while the server is using it:
//   1. prepare(): fetch the snapshot, check it is a sound mimnotes database with data in it, save a
//      safety copy of the current data (listed with the snapshots, so a restore can be undone) and
//      leave the snapshot as data/restore-pending.sqlite. The server then restarts.
//   2. applyPendingRestore(), at start, before the database is opened: put the snapshot in place,
//      keeping today's sign-ins and the record of reminders already sent. A new sync epoch then makes
//      every device download everything again (server.js).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SNAPSHOT_RE = /^notes-\d{4}-\d{2}-\d{2}\.sqlite$/;
const SAFETY_RE = /^before-restore-\d{8}-\d{6}\.sqlite$/;
const KEEP_SAFETY = 5;

const pendingFile = (dataDir) => path.join(dataDir, 'restore-pending.sqlite');
const pendingInfo = (dataDir) => path.join(dataDir, 'restore-pending.json');

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const hasTable = (db, schema, name) =>
  !!db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(name);

// A sound mimnotes database with something in it: { notes, journal, … } counts, or an error.
export function verifySnapshot(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (err) {
    throw new Error(`This file cannot be opened as a database (${err.message}).`);
  }
  try {
    const check = Object.values(db.prepare('PRAGMA integrity_check').get() || {})[0];
    if (check !== 'ok') throw new Error(`This backup is damaged (${String(check).slice(0, 120)}).`);
    if (!hasTable(db, 'main', 'items') || !hasTable(db, 'main', 'meta')) throw new Error('This is not a mimnotes backup.');
    const counts = {};
    for (const r of db.prepare('SELECT type, COUNT(*) AS n FROM items WHERE deleted = 0 GROUP BY type').all()) counts[r.type] = r.n;
    if (!Object.values(counts).some((n) => n > 0)) throw new Error('This backup is empty, so it was not restored.');
    return counts;
  } finally {
    db.close();
  }
}

export class Restore {
  constructor({ dataDir, backupDir, store, drive, log = console.log }) {
    this.dataDir = dataDir;
    this.backupDir = backupDir;
    this.safetyDir = path.join(dataDir, 'restore');
    this.store = store;
    this.drive = drive;
    this.log = log;
    this.busy = false;
  }

  #files(dir, re) {
    try {
      return fs.readdirSync(dir).filter((f) => re.test(f)).map((name) => {
        const st = fs.statSync(path.join(dir, name));
        return { name, size: st.size, at: st.mtime.toISOString() };
      }).sort((a, b) => b.name.localeCompare(a.name));
    } catch {
      return [];
    }
  }

  // What can be restored: this server's nightly snapshots, the safety copies made before earlier
  // restores, and (when connected) the snapshots in Google Drive.
  async list() {
    const out = {
      server: this.#files(path.join(this.backupDir, 'db'), SNAPSHOT_RE),
      safety: this.#files(this.safetyDir, SAFETY_RE),
      drive: null,
      driveError: null,
      pending: fs.existsSync(pendingFile(this.dataDir)),
    };
    try {
      out.drive = await this.drive.listSnapshots();
    } catch (err) {
      out.driveError = err.message;
    }
    return out;
  }

  async prepare(source, name) {
    if (this.busy) throw new Error('A restore is already being prepared.');
    const re = source === 'safety' ? SAFETY_RE : SNAPSHOT_RE;
    if (!['server', 'drive', 'safety'].includes(source) || typeof name !== 'string' || !re.test(name)) throw new Error('Pick a backup from the list.');
    this.busy = true;
    const pending = pendingFile(this.dataDir);
    const tmp = `${pending}.tmp`;
    try {
      fs.rmSync(tmp, { force: true });
      if (source === 'drive') await this.drive.fetchSnapshot(name, tmp);
      else {
        const from = path.join(source === 'safety' ? this.safetyDir : path.join(this.backupDir, 'db'), name);
        if (!fs.existsSync(from)) throw new Error('That backup is no longer on the server.');
        fs.copyFileSync(from, tmp);
      }
      const counts = verifySnapshot(tmp);

      // The current data, kept so this restore can be undone from the same list.
      fs.mkdirSync(this.safetyDir, { recursive: true });
      const safety = `before-restore-${stamp()}.sqlite`;
      this.store.snapshot(path.join(this.safetyDir, safety));
      for (const old of this.#files(this.safetyDir, SAFETY_RE).slice(KEEP_SAFETY)) fs.rmSync(path.join(this.safetyDir, old.name), { force: true });

      fs.renameSync(tmp, pending);
      fs.writeFileSync(pendingInfo(this.dataDir), JSON.stringify({ source, name, at: new Date().toISOString(), counts, safety }, null, 2));
      this.log(`Restore prepared: ${name} (${source === 'drive' ? 'Google Drive' : source === 'safety' ? 'copy from before a restore' : 'server backup'}); current data saved as ${safety}. Restarting to apply it.`);
      return { counts, safety };
    } finally {
      fs.rmSync(tmp, { force: true });
      this.busy = false;
    }
  }
}

// At start, before the database is opened. Returns what was restored, or null.
export function applyPendingRestore(dataDir, log = console.log) {
  const pending = pendingFile(dataDir);
  if (!fs.existsSync(pending)) return null;
  const current = path.join(dataDir, 'notes.sqlite');
  let info = {};
  try { info = JSON.parse(fs.readFileSync(pendingInfo(dataDir), 'utf8')); } catch { /* still restore */ }
  try {
    verifySnapshot(pending);
    if (fs.existsSync(current)) {
      // Keep today's sign-ins (nobody has to sign in again) and the reminders already sent (none twice).
      const db = new DatabaseSync(pending);
      try {
        db.prepare('ATTACH DATABASE ? AS cur').run(current);
        for (const t of ['sessions', 'reminder_sent']) {
          if (!hasTable(db, 'main', t) || !hasTable(db, 'cur', t)) continue;
          try { db.exec(`INSERT OR REPLACE INTO main.${t} SELECT * FROM cur.${t}`); } catch (err) { log(`Restore: could not keep ${t} (${err.message})`); }
        }
        db.exec('DETACH DATABASE cur');
      } finally {
        db.close();
      }
    }
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(current + ext, { force: true });
    fs.renameSync(pending, current);
    fs.rmSync(pendingInfo(dataDir), { force: true });
    log(`Restored ${info.name || 'a backup'}${info.safety ? `; the data from before is in data/restore/${info.safety}` : ''}.`);
    return info;
  } catch (err) {
    log(`Restore could not be applied, so the current data was kept: ${err.message}`);
    fs.rmSync(pending, { force: true });
    fs.rmSync(pendingInfo(dataDir), { force: true });
    return null;
  }
}
