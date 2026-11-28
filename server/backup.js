// Nightly backup: a full SQLite snapshot plus a readable Markdown copy of every note.
// Secrets stay encrypted: they are only in the SQLite snapshot, never written as Markdown.
// The rclone container uploads the BACKUP_DIR folder to Google Drive.
import fs from 'node:fs';
import path from 'node:path';

const pad = (n) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function safeName(name, fallback) {
  const cleaned = (name || '')
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function uniqueName(used, base) {
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})`;
  used.add(name.toLowerCase());
  return name;
}

// Updates the folder in place: writes changed files, removes files of deleted notes.
function writeMarkdown(store, dir) {
  const wanted = new Map(); // relative path -> content
  const usedNotes = new Set();
  const usedDays = new Set();
  const links = [];
  for (const it of store.liveItems()) {
    if (it.type === 'note') {
      wanted.set(path.join('Notes', `${uniqueName(usedNotes, safeName(it.title, 'Untitled'))}.md`), it.body);
    } else if (it.type === 'journal') {
      wanted.set(path.join('Journal', `${uniqueName(usedDays, it.day)}.md`), it.body);
    } else if (it.type === 'link') {
      links.push(it);
    }
  }
  const lines = links
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((l) => {
      const title = (l.title || l.url).replace(/[[\]]/g, '');
      const note = l.body ? ` — ${l.body.replace(/\s+/g, ' ')}` : '';
      return `- [${title}](${l.url})${note} · ${localDay(new Date(l.createdAt))}`;
    });
  wanted.set('Links.md', `# Links\n\n${lines.join('\n')}\n`);

  for (const sub of ['Notes', 'Journal']) {
    const d = path.join(dir, sub);
    fs.mkdirSync(d, { recursive: true });
    for (const f of fs.readdirSync(d)) {
      if (!wanted.has(path.join(sub, f))) fs.rmSync(path.join(d, f), { recursive: true, force: true });
    }
  }
  for (const [rel, content] of wanted) {
    const file = path.join(dir, rel);
    let same = false;
    try { same = fs.readFileSync(file, 'utf8') === content; } catch { /* new file */ }
    if (!same) fs.writeFileSync(file, content);
  }
  return { notes: usedNotes.size, journal: usedDays.size, links: links.length };
}

export class Backup {
  constructor(store, { dir, time = '02:00', keepLocal = 7, log = console.log }) {
    this.store = store;
    this.dir = dir;
    this.time = /^\d{1,2}:\d{2}$/.test(time) ? time : '02:00';
    this.keepLocal = Math.max(1, Number(keepLocal) || 7);
    this.log = log;
    this.statusFile = path.join(dir, 'last-backup.json');
    this.timer = null;
    this.running = false;
  }

  status() {
    try {
      return JSON.parse(fs.readFileSync(this.statusFile, 'utf8'));
    } catch {
      return null;
    }
  }

  run() {
    if (this.running) throw new Error('A backup is already running');
    this.running = true;
    try {
      const day = localDay();
      const dbDir = path.join(this.dir, 'db');
      fs.mkdirSync(dbDir, { recursive: true });
      const file = path.join(dbDir, `notes-${day}.sqlite`);
      const tmp = `${file}.tmp`;
      fs.rmSync(tmp, { force: true });
      this.store.snapshot(tmp);
      fs.renameSync(tmp, file);

      const snapshots = fs.readdirSync(dbDir).filter((f) => /^notes-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort();
      for (const old of snapshots.slice(0, Math.max(0, snapshots.length - this.keepLocal))) {
        fs.rmSync(path.join(dbDir, old), { force: true });
      }

      const counts = writeMarkdown(this.store, path.join(this.dir, 'markdown'));
      const status = { at: new Date().toISOString(), file: path.basename(file), ...counts };
      fs.writeFileSync(this.statusFile, JSON.stringify(status, null, 2));
      this.log(`Backup written: ${status.file} (${counts.notes} notes, ${counts.journal} journal, ${counts.links} links)`);
      return status;
    } finally {
      this.running = false;
    }
  }

  safeRun() {
    try {
      this.run();
    } catch (err) {
      this.log(`Backup failed: ${err.message}`);
    }
  }

  msUntilNext() {
    const [h, m] = this.time.split(':').map(Number);
    const now = new Date();
    const next = new Date(now);
    next.setHours(h, m, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next - now;
  }

  start() {
    const last = this.status();
    if (!last || Date.now() - Date.parse(last.at) > 24 * 3600 * 1000) this.safeRun();
    const schedule = () => {
      this.timer = setTimeout(() => {
        this.safeRun();
        schedule();
      }, this.msUntilNext());
      this.timer.unref?.();
    };
    schedule();
    this.log(`Nightly backup scheduled at ${this.time} (container time zone)`);
  }
}
