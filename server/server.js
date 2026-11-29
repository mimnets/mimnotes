// mimnotes server: serves the PWA, the sync API and runs the nightly backup. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, ValidationError } from './db.js';
import { Backup } from './backup.js';
import { getPreview, getImage } from './preview.js';
import { Drive } from './drive.js';
import { Reminders } from './reminders.js';
import { Push } from './push.js';
import { Files } from './files.js';
import { LEVELS, Logs, splitLevel } from './logs.js';
import { applyPendingRestore, Restore } from './restore.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const PORT = Number(env.PORT || 3000);
const DATA_DIR = path.resolve(env.DATA_DIR || path.join(here, '..', 'data'));
const BACKUP_DIR = path.resolve(env.BACKUP_DIR || path.join(here, '..', 'backups'));
const PUBLIC_DIR = path.resolve(env.PUBLIC_DIR || path.join(here, '..', 'public'));
const RCLONE_DIR = path.resolve(env.RCLONE_CONFIG_DIR || path.join(DATA_DIR, 'rclone'));
const COOKIE_SECURE = env.COOKIE_SECURE !== 'false';
const TRUST_PROXY = env.TRUST_PROXY !== 'false';
const SESSION_DAYS = Math.max(1, Number(env.SESSION_DAYS || 90));
const SESSION_TTL = SESSION_DAYS * 24 * 3600 * 1000;

// Everything logged also goes to the app's own log (⋯ → Logs), once DATA_DIR can be written.
let appLog = null;
const fmt = (a) => a.map((x) => (x instanceof Error ? x.stack || x.message : typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ');
const log = (...a) => {
  console.log(new Date().toISOString(), ...a);
  if (appLog) {
    const [level, msg] = splitLevel(fmt(a));
    appLog.add(level, msg);
  }
};

// In Docker the server starts as root so it can take ownership of the mounted data folders
// (Docker creates missing bind-mount folders as root), then it runs as the unprivileged 'node' user.
function dropRoot() {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const uid = Number(env.RUN_UID || 1000);
  const gid = Number(env.RUN_GID || 1000);
  const own = (dir, depth) => {
    fs.chownSync(dir, uid, gid);
    if (depth === 0) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) own(p, depth - 1);
      else fs.chownSync(p, uid, gid);
    }
  };
  own(DATA_DIR, 1);
  own(BACKUP_DIR, 3);
  own(RCLONE_DIR, 0);
  for (const f of fs.readdirSync(RCLONE_DIR)) fs.chownSync(path.join(RCLONE_DIR, f), uid, gid);
  process.setgroups?.([]);
  process.setgid(gid);
  process.setuid(uid);
}

// Sign-in password: APP_PASSWORD from .env, or else the one made on the first-run screen (DATA_DIR/auth.json,
// stored as a scrypt hash). With neither, the app shows the first-run screen to the first visitor, but only
// for SETUP_WINDOW_MINUTES after the server starts, so an unclaimed server cannot be claimed later by someone else.
if (env.APP_PASSWORD && env.APP_PASSWORD.length < 8) {
  console.error('APP_PASSWORD must be at least 8 characters long (or leave it out to choose one in the app).');
  process.exit(1);
}
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const SETUP_WINDOW = Math.max(5, Number(env.SETUP_WINDOW_MINUTES || 60)) * 60_000;
const startedAt = Date.now();
let pw = null; // { salt, hash, fromEnv }

function loadPassword() {
  if (env.APP_PASSWORD) {
    const salt = crypto.randomBytes(16);
    return { salt, hash: crypto.scryptSync(env.APP_PASSWORD, salt, 32), fromEnv: true };
  }
  try {
    const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    return { salt: Buffer.from(a.salt, 'base64'), hash: Buffer.from(a.hash, 'base64'), fromEnv: false };
  } catch {
    return null;
  }
}

function savePassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  fs.writeFileSync(AUTH_FILE, JSON.stringify({ salt: salt.toString('base64'), hash: hash.toString('base64'), at: new Date().toISOString() }, null, 2), { mode: 0o600 });
  pw = { salt, hash, fromEnv: false };
}

const checkPassword = (input) =>
  !!pw && typeof input === 'string' && input.length <= 1024 && crypto.timingSafeEqual(crypto.scryptSync(input, pw.salt, 32), pw.hash);
const setupOpen = () => !pw && Date.now() - startedAt < SETUP_WINDOW;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.mkdirSync(RCLONE_DIR, { recursive: true });
dropRoot();
appLog = new Logs(path.join(DATA_DIR, 'logs.jsonl'));
log('Server starting');
pw = loadPassword();
// rclone looks for its settings here.
process.env.RCLONE_CONFIG = path.join(RCLONE_DIR, 'rclone.conf');
// A restore chosen in the app (restore.js) is put in place here, before the database is opened.
const restored = applyPendingRestore(DATA_DIR, log);
const store = openDb(path.join(DATA_DIR, 'notes.sqlite'));

// Restored or swapped database? data/sync-state.json remembers the newest change number this server
// handed out, outside the database. If the database is now behind it (an older snapshot was put back),
// or is a different database, a new sync epoch makes every device download everything again.
// Without this, devices skip the next changes until the number catches up (see HANDOFF.md).
const SYNC_STATE = path.join(DATA_DIR, 'sync-state.json');
let syncEpoch = store.epoch();
{
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(SYNC_STATE, 'utf8')); } catch { /* first start with this version, or a new server */ }
  const seq = store.curSeq();
  const why = restored ? `a backup was restored (${restored.name || 'from the app'})`
    : !syncEpoch ? 'no sync epoch yet'
    : !saved ? 'no sync-state.json (new server, or first start of this version)'
    : saved.epoch !== syncEpoch ? 'a different database file'
    : seq < saved.seq ? `the database went back from change ${saved.seq} to ${seq}`
    : '';
  if (why) {
    syncEpoch = store.newEpoch();
    if (store.itemCount() > 0) log(`Sync epoch renewed (${why}): devices will download everything again on their next sync.`);
  }
}
const saveSyncState = (seq) => {
  try { fs.writeFileSync(SYNC_STATE, JSON.stringify({ epoch: syncEpoch, seq })); } catch (err) { log(`Could not write sync-state.json: ${err.message}`); }
};
saveSyncState(store.curSeq());
store.onChange = saveSyncState;
const backup = new Backup(store, { dir: BACKUP_DIR, time: env.BACKUP_TIME, keepLocal: env.BACKUP_KEEP_LOCAL, log });
const push = new Push({ dataDir: DATA_DIR, store, log });
const reminders = new Reminders(store, { dataDir: DATA_DIR, push, log });
const MAX_FILE_MB = Math.max(1, Number(env.MAX_FILE_MB) || 500);
const files = new Files({ dataDir: DATA_DIR, store, maxBytes: MAX_FILE_MB * 1024 * 1024, log });
const drive = new Drive({
  configDir: RCLONE_DIR,
  backupDir: BACKUP_DIR,
  remote: env.RCLONE_REMOTE,
  dest: env.RCLONE_DEST,
  keepDays: env.BACKUP_KEEP_DAYS,
  every: env.UPLOAD_EVERY,
  hasData: () => store.itemCount() > 0,
  filesDir: files.dir,
  fileList: () => files.driveList(),
  removedFileList: () => files.driveRemovedList(),
  log,
});
const restore = new Restore({ dataDir: DATA_DIR, backupDir: BACKUP_DIR, store, drive, log });
// In Docker (restart: unless-stopped) the server can restart itself to finish a restore.
const CAN_RESTART = fs.existsSync('/.dockerenv') || env.RESTART_ON_RESTORE === '1';

// ---------- helpers ----------

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: https://i.ytimg.com",
    'frame-src https://www.youtube-nocookie.com',
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  // YouTube embeds need the site origin as referrer to play.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  const data = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...(isJson ? { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } : {}),
    ...headers,
  });
  res.end(data);
}

const fail = (res, status, error) => send(res, status, { error });

function readJson(req, limit = 3 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request is too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
const sessionCookie = (value, maxAge) =>
  `sid=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;

function authed(req) {
  const sid = cookies(req).sid;
  return typeof sid === 'string' && sid.length > 20 && store.hasSession(hashToken(sid));
}

// Blocks cross-site requests: the app always sends this header, browsers will not on a plain form post.
function sameOrigin(req) {
  if (req.headers['x-notes-app'] !== '1') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Login throttle: 10 failures per IP per 15 minutes, 100 overall.
const failures = new Map();
const WINDOW = 15 * 60 * 1000;
function throttled(ip) {
  const now = Date.now();
  for (const [k, v] of failures) if (now - v.start > WINDOW) failures.delete(k);
  const total = [...failures.values()].reduce((s, v) => s + v.count, 0);
  return (failures.get(ip)?.count || 0) >= 10 || total >= 100;
}
function recordFailure(ip) {
  const f = failures.get(ip) || { count: 0, start: Date.now() };
  f.count++;
  failures.set(ip, f);
}


// ---------- API ----------

async function api(req, res, url) {
  const route = url.pathname.slice('/api'.length);
  const method = req.method;

  if (route === '/health') return send(res, 200, { ok: true });

  // First run: no password yet. The browser makes the password and sends it once over HTTPS.
  if (route === '/setup' && method === 'GET') return send(res, 200, { needed: !pw, open: setupOpen() });
  if (route === '/setup' && method === 'POST') {
    if (!sameOrigin(req)) return fail(res, 403, 'Forbidden');
    if (pw) return fail(res, 409, 'This app is already set up. Sign in instead.');
    if (!setupOpen()) return fail(res, 403, 'First-run setup closed for safety after an hour. Restart the server (docker compose restart mimnotes) and open the app again.');
    const { password } = await readJson(req, 4096);
    if (typeof password !== 'string' || password.length < 10 || password.length > 1024) return fail(res, 422, 'Use at least 10 characters.');
    savePassword(password);
    log('First-run setup done: sign-in password saved');
    const token = crypto.randomBytes(32).toString('base64url');
    store.addSession(hashToken(token), SESSION_TTL);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, SESSION_TTL / 1000) });
  }

  if (route === '/login' && method === 'POST') {
    if (!sameOrigin(req)) return fail(res, 403, 'Forbidden');
    const ip = clientIp(req);
    if (throttled(ip)) return fail(res, 429, 'Too many attempts. Try again in 15 minutes.');
    const { password } = await readJson(req, 4096);
    if (!pw) return fail(res, 409, 'This app is not set up yet. Reload the page.');
    if (!checkPassword(password)) {
      recordFailure(ip);
      log(`Failed login from ${ip}`);
      return fail(res, 401, 'Wrong password');
    }
    failures.delete(ip);
    const token = crypto.randomBytes(32).toString('base64url');
    store.addSession(hashToken(token), SESSION_TTL);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, SESSION_TTL / 1000) });
  }

  if (route === '/logout' && method === 'POST') {
    const sid = cookies(req).sid;
    if (sid) {
      store.removeSession(hashToken(sid));
      push.dropSession(hashToken(sid)); // a signed-out device gets no more notifications
    }
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (!authed(req)) return fail(res, 401, 'Please sign in');
  if (method !== 'GET' && !sameOrigin(req)) return fail(res, 403, 'Forbidden');

  if (route === '/me' && method === 'GET') {
    return send(res, 200, { ok: true, counts: store.counts(), backup: backup.status(), drive: drive.status(), passwordFromEnv: !!pw?.fromEnv });
  }

  // Change the sign-in password. Needs the current one; other devices are signed out unless asked not to.
  if (route === '/password' && method === 'POST') {
    if (pw?.fromEnv) return fail(res, 409, 'The password is set as APP_PASSWORD in .env on the server. Change it there and restart (docker compose up -d).');
    const ip = clientIp(req);
    if (throttled(ip)) return fail(res, 429, 'Too many attempts. Try again in 15 minutes.');
    const { current, password, signOutOthers } = await readJson(req, 4096);
    if (!checkPassword(current)) {
      recordFailure(ip);
      log(`Wrong current password on password change from ${ip}`);
      return fail(res, 403, 'The current password is wrong.');
    }
    if (typeof password !== 'string' || password.length < 10 || password.length > 1024) return fail(res, 422, 'Use at least 10 characters.');
    if (password === current) return fail(res, 422, 'The new password is the same as the current one.');
    savePassword(password);
    const signedOut = signOutOthers === false ? 0 : store.removeOtherSessions(hashToken(cookies(req).sid));
    log(`Sign-in password changed${signedOut ? `; ${signedOut} other session(s) signed out` : ''}`);
    return send(res, 200, { ok: true, signedOut });
  }

  // Notifications when the app is closed (Web Push). The subscription is tied to this device's session.
  if (route.startsWith('/push')) {
    try {
      if (route === '/push' && method === 'GET') return send(res, 200, push.status());
      const body = method === 'POST' ? await readJson(req, 16384) : {};
      if (route === '/push/subscribe' && method === 'POST') {
        if (typeof body.replaces === 'string') push.unsubscribe(body.replaces);
        const origin = req.headers.origin && /^https?:\/\/[^/]+$/.test(req.headers.origin) ? req.headers.origin : '';
        return send(res, 200, push.subscribe(body.subscription, hashToken(cookies(req).sid), origin));
      }
      if (route === '/push/unsubscribe' && method === 'POST') return send(res, 200, push.unsubscribe(String(body.endpoint || '')));
      if (route === '/push/test' && method === 'POST') {
        const r = await push.send({ title: 'mimnotes', body: 'Notifications are on for this device.', tag: 'mimnotes-test', url: '/#/journal' }, { endpoint: String(body.endpoint || ''), ttl: 300 });
        if (!r.sent) throw new Error(r.lastError || (r.gone ? 'This device is no longer subscribed. Turn notifications off and on again.' : 'This device is not subscribed on the server.'));
        return send(res, 200, push.status());
      }
    } catch (err) {
      return fail(res, 422, err.message);
    }
  }

  if (route === '/changes' && method === 'GET') {
    return send(res, 200, { ...store.changes(url.searchParams.get('since')), epoch: syncEpoch });
  }

  // Files: upload (raw body, streamed to disk) and download (with Range for audio/video).
  const fm = route.match(/^\/files\/([^/]+)$/);
  if (fm) {
    const id = decodeURIComponent(fm[1]);
    if (method === 'PUT') {
      const result = await files.receive(req, id, { name: url.searchParams.get('name'), parent: url.searchParams.get('parent') || '' });
      return send(res, 200, result);
    }
    if (method === 'GET' || method === 'HEAD') return files.serve(req, res, id, { download: url.searchParams.has('dl'), securityHeaders: SECURITY_HEADERS });
  }
  // Big files in parts (Cloudflare refuses requests over 100 MB): see files.js receivePart.
  const pm = route.match(/^\/files\/([^/]+)\/part$/);
  if (pm) {
    const id = decodeURIComponent(pm[1]);
    if (method === 'PUT') return send(res, 200, await files.receivePart(req, id, url.searchParams));
    if (method === 'GET') return send(res, 200, files.partStatus(id));
    if (method === 'DELETE') { // cancelled: the parts that arrived are removed now
      if (/^[A-Za-z0-9_-]{8,64}$/.test(id)) files.dropParts(id);
      return send(res, 200, { ok: true });
    }
  }
  const tm = route.match(/^\/files\/([^/]+)\/thumb$/);
  if (tm) {
    const id = decodeURIComponent(tm[1]);
    if (method === 'PUT') return send(res, 200, await files.receiveThumb(req, id));
    if (method === 'GET' || method === 'HEAD') return files.serveThumb(req, res, id, SECURITY_HEADERS);
  }
  if (route === '/files' && method === 'GET') return send(res, 200, { maxMb: MAX_FILE_MB });

  // Trash: deleted items, kept 30 days. Restore brings one back on every device (a normal change).
  // The app's log: server lines plus what devices report (uploads, errors in the page).
  if (route === '/logs' && method === 'GET') return send(res, 200, { entries: appLog.list(url.searchParams.get('limit')) });
  if (route === '/logs' && method === 'DELETE') {
    appLog.clear();
    log('Log cleared from the app');
    return send(res, 200, { ok: true });
  }
  if (route === '/logs' && method === 'POST') {
    const { device, entries } = await readJson(req, 64 * 1024);
    const source = `device: ${String(device || 'unknown').slice(0, 60)}`;
    const now = Date.now();
    for (const e of (Array.isArray(entries) ? entries : []).slice(0, 50)) {
      if (!e || typeof e.msg !== 'string') continue;
      const t = Number(e.t);
      appLog.add(LEVELS.has(e.level) ? e.level : 'info', e.msg, source, Number.isFinite(t) && Math.abs(now - t) < 7 * 86400_000 ? t : now);
    }
    return send(res, 200, { ok: true });
  }

  if (route === '/trash' && method === 'GET') return send(res, 200, { items: store.trashList(), days: 30 });
  if (route === '/trash' && method === 'DELETE') {
    const gone = store.dropTrash();
    for (const g of gone) if (g.type === 'file') files.removeNow(g.id);
    return send(res, 200, { removed: gone.length });
  }
  const trm = route.match(/^\/trash\/([^/]+)(\/restore)?$/);
  if (trm) {
    const id = decodeURIComponent(trm[1]);
    const t = store.trashItem(id);
    if (!t) return fail(res, 404, 'Not in the trash any more');
    if (trm[2] && method === 'POST') {
      if (t.type === 'file' && !files.hasBytes(id)) return fail(res, 409, 'The file itself is no longer on the server, so it cannot be restored.');
      const result = store.restore(id);
      return result.item ? send(res, 200, result) : fail(res, 404, 'Not in the trash any more');
    }
    if (!trm[2] && method === 'DELETE') {
      store.dropTrash(id);
      if (t.type === 'file') files.removeNow(id);
      return send(res, 200, { ok: true });
    }
  }

  const m = route.match(/^\/items\/([^/]+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (method === 'PUT') {
      const body = await readJson(req);
      const result = store.put(id, body.item, body.baseVersion); // a new file item is refused here: it comes from an upload
      return result.conflict ? send(res, 409, { error: 'Changed on another device', item: result.conflict }) : send(res, 200, result);
    }
    if (method === 'DELETE') {
      const result = store.remove(id, url.searchParams.get('baseVersion'));
      return result.conflict ? send(res, 409, { error: 'Changed on another device', item: result.conflict }) : send(res, 200, result);
    }
  }

  // Restore a backup from the app: list what can be restored, or prepare one and restart (restore.js).
  if (route === '/restore' && method === 'GET') {
    try { return send(res, 200, { ...(await restore.list()), canRestart: CAN_RESTART }); } catch (err) { return fail(res, 500, err.message); }
  }
  if (route === '/restore' && method === 'POST') {
    let result;
    try {
      const body = await readJson(req, 4096);
      result = await restore.prepare(String(body.source || ''), String(body.name || ''));
    } catch (err) {
      return fail(res, 422, err.message);
    }
    send(res, 200, { ok: true, ...result, restarting: CAN_RESTART });
    if (CAN_RESTART) setTimeout(() => { log('Restarting to apply the restore'); process.exit(0); }, 500);
    return;
  }

  if (route === '/backup' && method === 'POST') {
    try {
      const status = backup.run();
      drive.uploadSoon(3000);
      return send(res, 200, { ok: true, backup: status, drive: drive.status() });
    } catch (err) {
      return fail(res, 500, err.message);
    }
  }

  // Reminder emails (Resend): settings and a test email. The API key is never sent back.
  if (route === '/email' && method === 'GET') return send(res, 200, reminders.status());
  if (route === '/email' && method === 'POST') {
    try {
      const body = await readJson(req, 8192);
      const origin = req.headers.origin && /^https?:\/\/[^/]+$/.test(req.headers.origin) ? req.headers.origin : '';
      return send(res, 200, reminders.save(body || {}, origin));
    } catch (err) {
      return fail(res, 422, err.message);
    }
  }
  if (route === '/email/test' && method === 'POST') {
    try {
      await reminders.test();
      return send(res, 200, reminders.status());
    } catch (err) {
      return fail(res, 422, err.message);
    }
  }

  // Google Drive backup: connect, finish, upload now, disconnect.
  if (route.startsWith('/drive')) {
    try {
      if (route === '/drive' && method === 'GET') return send(res, 200, drive.status());
      if (route === '/drive/connect' && method === 'POST') return send(res, 200, { url: await drive.startConnect() });
      if (route === '/drive/finish' && method === 'POST') {
        const body = await readJson(req);
        return send(res, 200, await drive.finishConnect(body.url));
      }
      if (route === '/drive/cancel' && method === 'POST') { drive.cancelConnect(); return send(res, 200, drive.status()); }
      if (route === '/drive/upload' && method === 'POST') return send(res, 200, await drive.upload());
      if (route === '/drive/disconnect' && method === 'POST') return send(res, 200, drive.disconnect());
    } catch (err) {
      return fail(res, 422, err.message);
    }
  }

  // Link preview (title, description, image, site). Signed-in users only; private addresses are refused.
  if (route === '/preview' && method === 'GET') {
    try {
      return send(res, 200, await getPreview(url.searchParams.get('url') || ''));
    } catch (err) {
      return fail(res, 422, err.code === 'EBLOCKED' ? 'That address is not allowed' : err.message || 'No preview available');
    }
  }

  // Preview images go through the server, so linked sites never see the viewer's device.
  if (route === '/img' && method === 'GET') {
    try {
      const img = await getImage(url.searchParams.get('url') || '');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': img.type,
        'Content-Length': img.body.length,
        'Cache-Control': 'private, max-age=604800',
        'Content-Security-Policy': "default-src 'none'",
      });
      return res.end(img.body);
    } catch {
      return fail(res, 404, 'Image not available');
    }
  }

  return fail(res, 404, 'Not found');
}

// ---------- static files ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    return fail(res, 400, 'Bad path');
  }
  let file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) return fail(res, 404, 'Not found');
  let stat;
  try {
    stat = fs.statSync(file);
    if (stat.isDirectory()) {
      file = path.join(file, 'index.html');
      stat = fs.statSync(file);
    }
  } catch {
    if (path.extname(rel)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    file = path.join(PUBLIC_DIR, 'index.html'); // app routes
    stat = fs.statSync(file);
  }
  const etag = `"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
  const headers = {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    ETag: etag,
  };
  if (path.basename(file) === 'sw.js') headers['Service-Worker-Allowed'] = '/';
  if (req.headers['if-none-match'] === etag) return send(res, 304, '', headers);
  headers['Content-Length'] = stat.size;
  res.writeHead(200, { ...SECURITY_HEADERS, ...headers });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// ---------- server ----------

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return fail(res, 400, 'Bad request');
  }
  try {
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await api(req, res, url);
    return serveStatic(req, res, url);
  } catch (err) {
    if (err instanceof ValidationError || err.status) {
      // Refused requests are worth seeing in the log too (a too-large or cut-off upload, a bad item).
      if ((!/^\/api\/(items|changes)/.test(url.pathname) || err.status >= 413) && !(err.status === 409 && /\/part$/.test(url.pathname))) log(`${req.method} ${url.pathname.slice(0, 160)} refused (${err.status || 400}): ${err.message}`);
      return fail(res, err.status || 400, err.message);
    }
    // A request the other side closed (a cancelled or dropped upload) is already in the log, in words.
    if (/^(aborted|ECONNRESET|EPIPE)$/.test(err.code || err.message)) return;
    log('Error', req.method, url.pathname, err);
    if (!res.headersSent) fail(res, 500, 'Server error');
  }
});

// Big uploads on a slow phone connection can take a while (Node's default stops a request after 5 minutes).
server.requestTimeout = 2 * 3600 * 1000;

server.listen(PORT, () => {
  log(`mimnotes listening on port ${PORT} (data: ${DATA_DIR}, backups: ${BACKUP_DIR})`);
  if (!pw) log(`First start: open the app in your browser within ${SETUP_WINDOW / 60_000} minutes to make your sign-in password.`);
  backup.start();
  drive.start();
  reminders.start();
  files.start();
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log(`Received ${sig}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
