// Google Drive backup, set up from the app. rclone is installed in the image; this runs it.
//
// Connecting (no terminal needed):
//   1. The server starts `rclone authorize drive` (scope drive.file: rclone only sees files it made).
//      rclone waits on http://127.0.0.1:53682 inside the container and gives a sign-in link.
//   2. The user signs in to Google in their own browser. Google then sends the browser to
//      http://127.0.0.1:53682/?state=…&code=…, which cannot load on their device (that address is
//      the container, not their device). They copy that address and paste it into the app.
//   3. The server passes the code on to the waiting rclone, which turns it into a token,
//      and writes rclone.conf. Uploads then run every UPLOAD_EVERY seconds.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const AUTH_PORT = 53682;
const CONNECT_TIMEOUT = 10 * 60 * 1000;

// rclone wants the options as unpadded base64url JSON.
const blob = Buffer.from(JSON.stringify({ scope: 'drive.file' })).toString('base64url');

function run(args, { timeout = 30 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('rclone', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, out: err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

const lastLines = (s, n = 3) => s.trim().split('\n').slice(-n).join(' ').replace(/\s+/g, ' ').slice(0, 400);

export class Drive {
  constructor({ configDir, backupDir, remote = 'gdrive', dest = 'mimnotes backup', keepDays = 30, every = 3600, hasData = () => true, filesDir = null, fileList = () => [], removedFileList = () => [], log = console.log }) {
    this.hasData = hasData;
    this.filesDir = filesDir;
    this.removedFileList = removedFileList;
    this.fileList = fileList;
    this.configDir = configDir;
    this.conf = path.join(configDir, 'rclone.conf');
    this.statusFile = path.join(configDir, 'mimnotes-upload.json');
    this.backupDir = backupDir;
    this.remote = /^[A-Za-z0-9_-]+$/.test(remote) ? remote : 'gdrive';
    this.dest = dest.replace(/^\/+|\/+$/g, '') || 'mimnotes backup';
    this.keepDays = Math.max(1, Number(keepDays) || 30);
    this.every = Math.max(300, Number(every) || 3600) * 1000;
    this.log = log;
    this.auth = null; // { child, output, state, startedAt }
    this.uploading = null;
    this.available = spawnSync('rclone', ['version'], { stdio: 'ignore' }).status === 0;
  }

  connected() {
    try {
      return new RegExp(`^\\[${this.remote}\\]`, 'm').test(fs.readFileSync(this.conf, 'utf8'));
    } catch {
      return false;
    }
  }

  readStatus() {
    try { return JSON.parse(fs.readFileSync(this.statusFile, 'utf8')); } catch { return {}; }
  }

  writeStatus(s) {
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.writeFileSync(this.statusFile, JSON.stringify({ ...this.readStatus(), ...s }, null, 2));
  }

  // The nightly snapshots in Drive (db/notes-YYYY-MM-DD.sqlite), newest first; null if not connected.
  async listSnapshots() {
    if (!this.available || !this.connected()) return null;
    const r = await run(['lsjson', '--files-only', `${this.remote}:${this.dest}/db`], { timeout: 2 * 60 * 1000 });
    if (r.code !== 0) throw new Error(`Could not list the backups in Google Drive: ${lastLines(r.out)}`);
    let list;
    try { list = JSON.parse(r.out); } catch { throw new Error('Google Drive gave an answer that could not be read.'); }
    return list
      .filter((f) => /^notes-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f.Name))
      .map((f) => ({ name: f.Name, size: f.Size, at: f.ModTime }))
      .sort((a, b) => b.name.localeCompare(a.name));
  }

  // Downloads one snapshot from Drive to `toFile`.
  async fetchSnapshot(name, toFile) {
    if (!/^notes-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)) throw new Error('Pick a backup from the list.');
    if (!this.available || !this.connected()) throw new Error('Google Drive is not connected.');
    const r = await run(['copyto', `${this.remote}:${this.dest}/db/${name}`, toFile], { timeout: 30 * 60 * 1000 });
    if (r.code !== 0 || !fs.existsSync(toFile)) throw new Error(`Could not download ${name} from Google Drive: ${lastLines(r.out)}`);
  }

  status() {
    const s = this.readStatus();
    return {
      available: this.available,
      connected: this.connected(),
      connecting: !!this.auth,
      uploading: !!this.uploading,
      folder: this.dest,
      lastUpload: s.lastUpload || null,
      lastError: s.lastError || null,
      lastErrorAt: s.lastErrorAt || null,
    };
  }

  // Step 1: start rclone and return the Google sign-in link.
  async startConnect() {
    if (!this.available) throw new Error('rclone is not installed in this server image. Rebuild with the latest Dockerfile.');
    this.cancelConnect();
    const child = spawn('rclone', ['authorize', 'drive', blob, '--auth-no-open-browser'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const auth = { child, output: '', startedAt: Date.now() };
    this.auth = auth;
    const onData = (d) => { auth.output += d; };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', () => { auth.done = true; });
    child.on('error', (err) => { auth.output += err.message; auth.done = true; });
    auth.timer = setTimeout(() => { if (this.auth === auth) this.cancelConnect(); }, CONNECT_TIMEOUT);

    // rclone prints a local link that redirects to Google: follow it here to get Google's address.
    const started = Date.now();
    let local = null;
    while (!local && Date.now() - started < 15000) {
      local = auth.output.match(/http:\/\/127\.0\.0\.1:53682\/auth\?state=([A-Za-z0-9_-]+)/);
      if (!local) {
        if (auth.done) break;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    if (!local) {
      this.cancelConnect();
      throw new Error(`rclone did not start the sign-in: ${lastLines(auth.output) || 'no output'}`);
    }
    auth.state = local[1];
    const res = await fetch(local[0], { redirect: 'manual' });
    const google = res.headers.get('location');
    if (!google || !/^https:\/\/accounts\.google\.com\//.test(google)) {
      this.cancelConnect();
      throw new Error('Could not get the Google sign-in link from rclone.');
    }
    return google;
  }

  // Step 2: the address Google sent the browser to, pasted by the user.
  async finishConnect(pasted) {
    const auth = this.auth;
    if (!auth || auth.done) throw new Error('The sign-in expired. Start again with "Connect Google Drive".');
    let u;
    try { u = new URL(String(pasted || '').trim()); } catch { throw new Error('Paste the whole address from the browser, starting with http://127.0.0.1:53682/'); }
    const code = u.searchParams.get('code');
    const state = u.searchParams.get('state');
    if (u.searchParams.get('error')) throw new Error(`Google said: ${u.searchParams.get('error')}. Start again and press Allow.`);
    if (!code || !state) throw new Error('That address has no sign-in code in it. Copy the address of the page you landed on after pressing Allow.');
    if (state !== auth.state) throw new Error('That address is from an older sign-in. Use the newest one, or start again.');
    // Only the code and state go to rclone, at a fixed local address.
    const forward = new URL(`http://127.0.0.1:${AUTH_PORT}/`);
    forward.searchParams.set('state', state);
    forward.searchParams.set('code', code);
    const scope = u.searchParams.get('scope');
    if (scope) forward.searchParams.set('scope', scope);
    await fetch(forward).catch(() => null);

    const started = Date.now();
    while (!auth.done && Date.now() - started < 30000) await new Promise((r) => setTimeout(r, 200));
    const m = auth.output.match(/--->\s*([\s\S]*?)\s*<---End paste/);
    this.cancelConnect();
    if (!m) throw new Error(`Google did not accept the sign-in: ${lastLines(auth.output) || 'no answer'}`);
    const token = parseToken(m[1]);
    if (!token) throw new Error('rclone returned a token this app could not read.');

    fs.mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
    let conf = '';
    try { conf = fs.readFileSync(this.conf, 'utf8'); } catch { /* new */ }
    conf = removeSection(conf, this.remote);
    conf += `${conf && !conf.endsWith('\n') ? '\n' : ''}[${this.remote}]\ntype = drive\nscope = drive.file\ntoken = ${token}\n`;
    fs.writeFileSync(this.conf, conf, { mode: 0o600 });

    const check = await run(['lsd', `${this.remote}:`, '--max-depth', '1'], { timeout: 60000 });
    if (check.code !== 0) throw new Error(`Saved, but Google Drive could not be reached: ${lastLines(check.out)}`);
    this.writeStatus({ lastError: null, connectedAt: new Date().toISOString() });
    this.log('Google Drive connected');
    this.uploadSoon(5000);
    return this.status();
  }

  cancelConnect() {
    const auth = this.auth;
    if (!auth) return;
    clearTimeout(auth.timer);
    if (!auth.done) auth.child.kill('SIGTERM');
    this.auth = null;
  }

  disconnect() {
    this.cancelConnect();
    let conf = '';
    try { conf = fs.readFileSync(this.conf, 'utf8'); } catch { return this.status(); }
    fs.writeFileSync(this.conf, removeSection(conf, this.remote), { mode: 0o600 });
    this.log('Google Drive disconnected (files already in Drive stay there)');
    return this.status();
  }

  // Same steps as the old backup container: copy snapshots, mirror Markdown, prune old snapshots.
  upload() {
    // A run that has been going for over 45 minutes is stuck (each step stops after 10): don't wait on it.
    if (this.uploading && Date.now() - this.uploadStartedAt < 45 * 60 * 1000) return this.uploading;
    this.uploadStartedAt = Date.now();
    const token = {};
    this.uploadToken = token;
    this.uploading = (async () => {
      // Let the assignment above finish first: an early return would otherwise clear the "uploading"
      // mark before it is set, and the mark would then stay forever and block every later upload.
      await null;
      try {
        if (!this.available || !this.connected()) return this.status();
        if (!this.hasData()) {
          // A new, empty server must not touch the copies in Drive (the Markdown mirror would be emptied).
          const msg = 'The database on the server is empty, so nothing was uploaded (your Drive copies are untouched).';
          this.writeStatus({ lastError: msg, lastErrorAt: new Date().toISOString() });
          this.log(`Google Drive upload skipped: ${msg}`);
          return this.status();
        }
        if (!fs.existsSync(path.join(this.backupDir, 'db'))) {
          const msg = 'No backup on the server yet. Tap ⋯ → Back up now.';
          this.writeStatus({ lastError: msg, lastErrorAt: new Date().toISOString() });
          this.log(`Google Drive upload skipped: ${msg}`);
          return this.status();
        }
        const dest = `${this.remote}:${this.dest}`;
        this.log(`Uploading to Google Drive: ${dest}`);
        // Markdown files that the mirror would delete or overwrite are moved to markdown-removed/<date>/
        // instead, and only cleared after keepDays. So a mistake (or an older database) never wipes them.
        const stamp = new Date().toISOString().slice(0, 10);
        // Files (not videos: those stay on the server only), named by id; Files.md in the Markdown copy
        // says which is which. A file deleted in the app stays in Drive for 30 days (the server keeps its
        // bytes as long), then it is removed from Drive too. Only ids the database knows as deleted are
        // removed: anything else in Drive's files/ is left alone.
        const ids = this.filesDir ? this.fileList() : [];
        const removed = this.filesDir ? this.removedFileList() : [];
        const listFile = path.join(this.backupDir, 'drive-files.txt');
        const removedFile = path.join(this.backupDir, 'drive-files-removed.txt');
        fs.writeFileSync(listFile, ids.map((id) => `${id}\n`).join(''));
        fs.writeFileSync(removedFile, removed.map((id) => `${id}\n`).join(''));
        const steps = [
          ...(ids.length ? [['copy', this.filesDir, `${dest}/files`, '--files-from', listFile]] : []),
          ...(removed.length ? [['delete', `${dest}/files`, '--files-from', removedFile]] : []),
          ['copy', path.join(this.backupDir, 'db'), `${dest}/db`, '--include', 'notes-*.sqlite'],
          ['sync', path.join(this.backupDir, 'markdown'), `${dest}/markdown`, '--backup-dir', `${dest}/markdown-removed/${stamp}`],
          ['copyto', path.join(this.backupDir, 'last-backup.json'), `${dest}/last-backup.json`],
          ['delete', `${dest}/db`, '--min-age', `${this.keepDays}d`, '--include', 'notes-*.sqlite'],
          // Old removed copies, then the empty date folders. Exit code 3 = folder not there yet: nothing to clean.
          ['delete', `${dest}/markdown-removed`, '--min-age', `${this.keepDays}d`],
          ['rmdirs', `${dest}/markdown-removed`, '--leave-root'],
        ];
        const names = { copy: 'snapshots or files', sync: 'Markdown copy', copyto: 'backup info', delete: 'removing old copies', rmdirs: 'removing empty folders' };
        for (const args of steps) {
          if (args[0] !== 'delete' && args[0] !== 'rmdirs' && !fs.existsSync(args[1])) continue;
          const r = await run([...args, '--contimeout', '30s', '--timeout', '2m', '--retries', '2'], { timeout: 10 * 60 * 1000 });
          if (r.code === 3 && /\/(markdown-removed|files)$/.test(String(args[1]))) continue; // folder not there yet
          if (r.code !== 0) throw new Error(`${names[args[0]]}: ${r.code === null ? 'took over 10 minutes, stopped' : lastLines(r.out)}`);
        }
        this.writeStatus({ lastUpload: new Date().toISOString(), lastError: null });
        this.log('Upload to Google Drive finished');
      } catch (err) {
        this.writeStatus({ lastError: err.message, lastErrorAt: new Date().toISOString() });
        this.log(`Upload to Google Drive failed: ${err.message}`);
      } finally {
        if (this.uploadToken === token) this.uploading = null;
      }
      return this.status();
    })();
    return this.uploading;
  }

  uploadSoon(delay = 60000) {
    clearTimeout(this.soonTimer);
    this.soonTimer = setTimeout(() => this.upload(), delay);
    this.soonTimer.unref?.();
  }

  start() {
    if (!this.available) {
      this.log('rclone not found: Google Drive upload is off');
      return;
    }
    this.uploadSoon(30000);
    this.timer = setInterval(() => this.upload(), this.every);
    this.timer.unref?.();
  }
}

// rclone prints the token as JSON, or (newer versions) as base64 JSON that may wrap it.
function parseToken(text) {
  const tryJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
  let v = tryJson(text.trim());
  if (!v) {
    try { v = tryJson(Buffer.from(text.trim(), 'base64url').toString('utf8')); } catch { v = null; }
  }
  if (v && typeof v.token === 'string') v = tryJson(v.token);
  if (!v || typeof v.access_token !== 'string' || !v.refresh_token) return null;
  return JSON.stringify(v);
}

function removeSection(conf, name) {
  const lines = conf.split('\n');
  const out = [];
  let skip = false;
  for (const line of lines) {
    const head = line.match(/^\[(.+)\]\s*$/);
    if (head) skip = head[1] === name;
    if (!skip) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
}
