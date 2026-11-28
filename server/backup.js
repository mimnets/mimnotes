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

// Folder path of an item: its folders (and parent notes, for sub-notes), outermost first.
// Missing parents and loops (possible after moves on two offline devices) fall back to the top level.
function makePathOf(byId) {
  const cache = new Map();
  return (it) => {
    if (cache.has(it.id)) return cache.get(it.id);
    const parts = [];
    const seen = new Set([it.id]);
    let cur = byId.get(it.parent);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      parts.unshift(cur);
      cur = byId.get(cur.parent);
    }
    if (cur) parts.length = 0; // loop: treat as top level
    cache.set(it.id, parts);
    return parts;
  };
}

function listFiles(dir, rel) {
  let out = [];
  let entries = [];
  try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out = out.concat(listFiles(dir, r), [{ dir: true, rel: r }]);
    else out.push({ dir: false, rel: r });
  }
  return out;
}

// Updates the folder in place: writes changed files, removes files of deleted or moved notes.
// Notes keep their folders (Notes/Docker/Setup.md); sub-notes go in a folder named after their note.
function writeMarkdown(store, dir) {
  const wanted = new Map(); // relative path -> content
  const dirs = new Set(['Notes', 'Journal']);
  const usedIn = new Map(); // directory -> names taken
  const usedDays = new Set();
  const links = [];
  const items = store.liveItems();
  const byId = new Map(items.filter((i) => i.type === 'note' || i.type === 'folder').map((i) => [i.id, i]));
  const pathOf = makePathOf(byId);
  const dirName = new Map(); // folder or note id -> directory holding its contents
  const take = (d, base) => {
    if (!usedIn.has(d)) usedIn.set(d, new Set());
    return uniqueName(usedIn.get(d), base);
  };
  const dirOf = (node) => {
    if (dirName.has(node.id)) return dirName.get(node.id);
    const parents = pathOf(node);
    const parentDir = parents.length ? dirOf(parents[parents.length - 1]) : 'Notes';
    const base = safeName(node.title, 'Untitled');
    // A note's sub-notes go in a folder with the note's name, next to it (like Obsidian's folder notes).
    const d = path.join(parentDir, node.type === 'folder' ? take(parentDir, base) : base);
    dirName.set(node.id, d);
    return d;
  };
  // Outermost first, oldest first, so names stay the same from night to night.
  const sorted = [...byId.values()].sort((a, b) => pathOf(a).length - pathOf(b).length || a.createdAt - b.createdAt);
  for (const it of sorted) if (it.type === 'folder') dirs.add(dirOf(it));
  let notes = 0;
  for (const it of sorted) {
    if (it.type !== 'note') continue;
    const parents = pathOf(it);
    const d = parents.length ? dirOf(parents[parents.length - 1]) : 'Notes';
    dirs.add(d);
    wanted.set(path.join(d, `${take(d, safeName(it.title, 'Untitled'))}.md`), it.body);
    notes++;
  }
  for (const it of items) {
    if (it.type === 'journal') wanted.set(path.join('Journal', `${uniqueName(usedDays, it.day)}.md`), it.body);
    else if (it.type === 'link') links.push(it);
  }

  // Links.md: unfiled links first, then a section per folder.
  const line = (l) => {
    const title = (l.title || l.url).replace(/[[\]]/g, '');
    const note = l.body ? ` — ${l.body.replace(/\s+/g, ' ')}` : '';
    const tags = l.meta?.tags?.length ? ` ${l.meta.tags.map((t) => `#${t}`).join(' ')}` : '';
    return `- [${title}](${l.url})${note}${tags} · ${localDay(new Date(l.createdAt))}`;
  };
  const groups = new Map();
  for (const l of links.sort((a, b) => b.createdAt - a.createdAt)) {
    const f = byId.get(l.parent);
    const label = f && f.type === 'folder' ? [...pathOf(f), f].map((p) => p.title || 'Untitled').join(' / ') : '';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(line(l));
  }
  const sections = [...groups.entries()]
    .sort((a, b) => (a[0] === '' ? -1 : b[0] === '' ? 1 : a[0].localeCompare(b[0])))
    .map(([label, ls]) => (label ? `## ${label}\n\n${ls.join('\n')}` : ls.join('\n')));
  wanted.set('Links.md', `# Links\n\n${sections.join('\n\n')}\n`);

  for (const d of dirs) fs.mkdirSync(path.join(dir, d), { recursive: true });
  for (const sub of ['Notes', 'Journal']) {
    for (const f of listFiles(dir, sub)) {
      if (!f.dir && !wanted.has(f.rel)) fs.rmSync(path.join(dir, f.rel), { force: true });
      else if (f.dir && !dirs.has(f.rel)) {
        try { fs.rmdirSync(path.join(dir, f.rel)); } catch { /* still has files */ }
      }
    }
  }
  for (const [rel, content] of wanted) {
    const file = path.join(dir, rel);
    let same = false;
    try { same = fs.readFileSync(file, 'utf8') === content; } catch { /* new file */ }
    if (!same) fs.writeFileSync(file, content);
  }
  return { notes, journal: usedDays.size, links: links.length };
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
