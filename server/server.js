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

const log = (...a) => console.log(new Date().toISOString(), ...a);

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
pw = loadPassword();
// rclone looks for its settings here.
process.env.RCLONE_CONFIG = path.join(RCLONE_DIR, 'rclone.conf');
const store = openDb(path.join(DATA_DIR, 'notes.sqlite'));
const backup = new Backup(store, { dir: BACKUP_DIR, time: env.BACKUP_TIME, keepLocal: env.BACKUP_KEEP_LOCAL, log });
const reminders = new Reminders(store, { dataDir: DATA_DIR, log });
const drive = new Drive({
  configDir: RCLONE_DIR,
  backupDir: BACKUP_DIR,
  remote: env.RCLONE_REMOTE,
  dest: env.RCLONE_DEST,
  keepDays: env.BACKUP_KEEP_DAYS,
  every: env.UPLOAD_EVERY,
  log,
});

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
    if (sid) store.removeSession(hashToken(sid));
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (!authed(req)) return fail(res, 401, 'Please sign in');
  if (method !== 'GET' && !sameOrigin(req)) return fail(res, 403, 'Forbidden');

  if (route === '/me' && method === 'GET') {
    return send(res, 200, { ok: true, counts: store.counts(), backup: backup.status(), drive: drive.status() });
  }

  if (route === '/changes' && method === 'GET') {
    return send(res, 200, store.changes(url.searchParams.get('since')));
  }

  const m = route.match(/^\/items\/([^/]+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (method === 'PUT') {
      const body = await readJson(req);
      const result = store.put(id, body.item, body.baseVersion);
      return result.conflict ? send(res, 409, { error: 'Changed on another device', item: result.conflict }) : send(res, 200, result);
    }
    if (method === 'DELETE') {
      const result = store.remove(id, url.searchParams.get('baseVersion'));
      return result.conflict ? send(res, 409, { error: 'Changed on another device', item: result.conflict }) : send(res, 200, result);
    }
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
    if (err instanceof ValidationError) return fail(res, 400, err.message);
    if (err.status) return fail(res, err.status, err.message);
    log('Error', req.method, url.pathname, err);
    if (!res.headersSent) fail(res, 500, 'Server error');
  }
});

server.listen(PORT, () => {
  log(`mimnotes listening on port ${PORT} (data: ${DATA_DIR}, backups: ${BACKUP_DIR})`);
  if (!pw) log(`First start: open the app in your browser within ${SETUP_WINDOW / 60_000} minutes to make your sign-in password.`);
  backup.start();
  drive.start();
  reminders.start();
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log(`Received ${sig}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
