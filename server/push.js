// Web Push: reminder notifications that arrive even when mimnotes is closed. No dependencies:
// VAPID (RFC 8292) signs each request, and the message is encrypted for the device (RFC 8291, aes128gcm),
// so the push service (Google, Mozilla, Apple, Microsoft) only carries scrambled bytes.
// Keys and device subscriptions live in DATA_DIR/push.json (not in the database, so not in backups).
// Each subscription remembers the sign-in session that made it: signing out (or "sign out other devices")
// stops notifications to that device.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');

// Only real push services, so a subscription can never make the server call another address.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];
const MAX_DEVICES = 20;

const hkdf = (ikm, salt, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// RFC 8291 message encryption for one subscription. Returns the request body.
export function encryptPayload(p256dh, auth, plaintext, { salt = crypto.randomBytes(16), ecdh = null } = {}) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  const local = ecdh || crypto.createECDH('prime256v1');
  if (!ecdh) local.generateKeys();
  const asPublic = local.getPublicKey(); // 65 bytes, uncompressed
  const shared = local.computeSecret(uaPublic);
  const ikm = hkdf(shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16); // record size
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, sealed]);
}

export class Push {
  constructor({ dataDir, store, env = process.env, log = console.log }) {
    this.file = path.join(dataDir, 'push.json');
    this.store = store;
    this.env = env;
    this.log = log;
    this.data = this.load();
  }

  load() {
    let d = {};
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first start */ }
    if (!Array.isArray(d.subs)) d.subs = [];
    if (!d.vapid?.privateJwk || !d.vapid?.publicKey) {
      const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const jwk = privateKey.export({ format: 'jwk' });
      d.vapid = { privateJwk: jwk, publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])) };
      this.data = d;
      this.save();
    }
    return d;
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 });
  }

  get publicKey() {
    return this.data.vapid.publicKey;
  }

  // Drops devices whose sign-in session is gone (signed out, expired, or signed out from another device).
  prune() {
    const before = this.data.subs.length;
    this.data.subs = this.data.subs.filter((s) => this.store.hasSession(s.session));
    if (this.data.subs.length !== before) this.save();
  }

  hasDevices() {
    this.prune();
    return this.data.subs.length > 0;
  }

  status() {
    this.prune();
    return { publicKey: this.publicKey, devices: this.data.subs.length, lastError: this.data.lastError || null, lastSent: this.data.lastSent || null };
  }

  subscribe(sub, session, origin) {
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
    let u;
    try { u = new URL(endpoint); } catch { throw new Error('Bad push subscription'); }
    if (u.protocol !== 'https:' || endpoint.length > 2048 || !PUSH_HOSTS.some((re) => re.test(u.hostname))) {
      throw new Error('This browser uses a push service mimnotes does not know.');
    }
    const p256dh = unb64u(sub.keys?.p256dh);
    const auth = unb64u(sub.keys?.auth);
    if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length < 16 || auth.length > 64) throw new Error('Bad push subscription keys');
    const rec = { endpoint, keys: { p256dh: b64u(p256dh), auth: b64u(auth) }, session, origin: origin || '', at: new Date().toISOString() };
    this.data.subs = [rec, ...this.data.subs.filter((s) => s.endpoint !== endpoint)].slice(0, MAX_DEVICES);
    this.save();
    return this.status();
  }

  unsubscribe(endpoint) {
    this.data.subs = this.data.subs.filter((s) => s.endpoint !== endpoint);
    this.save();
    return this.status();
  }

  dropSession(session) {
    this.data.subs = this.data.subs.filter((s) => s.session !== session);
    this.save();
  }

  // VAPID "sub" claim: who runs this server. Apple requires a mailto: or https: address.
  contact(sub) {
    if (this.env.PUSH_CONTACT) return this.env.PUSH_CONTACT;
    if (/^https:\/\//.test(sub.origin)) return sub.origin;
    return 'mailto:mimnotes@example.com';
  }

  vapidHeader(sub) {
    const aud = new URL(sub.endpoint).origin;
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: this.contact(sub) }));
    const key = crypto.createPrivateKey({ key: this.data.vapid.privateJwk, format: 'jwk' });
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${claims}.${b64u(sig)}, k=${this.publicKey}`;
  }

  // Sends to one device. Returns 'ok', 'gone' (the device unsubscribed) or throws.
  async sendTo(sub, message, { ttl = 3600 } = {}) {
    const body = encryptPayload(sub.keys.p256dh, sub.keys.auth, JSON.stringify(message));
    const headers = {
      Authorization: this.vapidHeader(sub),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'high',
    };
    // Same topic replaces an older undelivered message for the same reminder.
    if (message.tag) headers.Topic = crypto.createHash('sha256').update(message.tag).digest('base64url').slice(0, 32);
    const res = await fetch(sub.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch { /* none */ }
      throw new Error(`Push service answered ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    return 'ok';
  }

  // message: { title, body, tag, url }. Sends to every device (or only to `endpoint`).
  async send(message, { endpoint = null, ttl } = {}) {
    this.prune();
    const targets = this.data.subs.filter((s) => !endpoint || s.endpoint === endpoint);
    let sent = 0;
    let lastError = null;
    const gone = new Set();
    for (const sub of targets) {
      try {
        if ((await this.sendTo(sub, message, { ttl })) === 'gone') gone.add(sub.endpoint);
        else sent++;
      } catch (err) {
        lastError = err.message;
        this.log(`Push failed (${new URL(sub.endpoint).hostname}): ${err.message}`);
      }
    }
    if (gone.size) this.data.subs = this.data.subs.filter((s) => !gone.has(s.endpoint));
    if (sent) this.data.lastSent = new Date().toISOString();
    this.data.lastError = lastError;
    this.save();
    return { sent, failed: targets.length - sent - gone.size, gone: gone.size, lastError };
  }
}
