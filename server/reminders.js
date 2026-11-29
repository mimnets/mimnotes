// Reminder emails through Resend (resend.com), set up from the app (⋯ → Email reminders), and
// notifications to devices that turned them on (push.js). Every minute the server checks reminders and,
// for each time one goes off, sends one notification to each device and (with "Email me" on) one email. Settings live in DATA_DIR/email.json (not in the database, so the API key is
// never part of the backups copied to Google Drive). RESEND_API_KEY, REMINDER_EMAIL_TO and
// REMINDER_EMAIL_FROM in .env are used when nothing was saved in the app.
import fs from 'node:fs';
import path from 'node:path';
import { lastOccurrence, validTz } from '../public/js/remind.js';

const CATCH_UP = 6 * 3600 * 1000; // after the server was down, still send reminder emails up to 6 hours late
const PUSH_CATCH_UP = 3600 * 1000; // notifications are only useful close to the time: up to 1 hour late
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export class Reminders {
  constructor(store, { dataDir, push = null, env = process.env, log = console.log }) {
    this.store = store;
    this.push = push;
    this.file = path.join(dataDir, 'email.json');
    this.env = env;
    this.log = log;
  }

  settings() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* not set up */ }
    return {
      apiKey: s.apiKey || this.env.RESEND_API_KEY || '',
      to: s.to || this.env.REMINDER_EMAIL_TO || '',
      from: s.from || this.env.REMINDER_EMAIL_FROM || 'mimnotes <onboarding@resend.dev>',
      appUrl: s.appUrl || this.env.APP_URL || '',
      lastError: s.lastError || null,
      lastSent: s.lastSent || null,
    };
  }

  // What the app may see: never the key itself.
  status() {
    const s = this.settings();
    return {
      ready: !!(s.apiKey && s.to),
      hasKey: !!s.apiKey,
      keyHint: s.apiKey ? `${s.apiKey.slice(0, 3)}…${s.apiKey.slice(-4)}` : '',
      to: s.to,
      from: s.from,
      lastSent: s.lastSent,
      lastError: s.lastError,
    };
  }

  save(input, appUrl) {
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* new */ }
    const next = { ...cur };
    if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      const key = input.apiKey.trim();
      if (!/^re_[A-Za-z0-9_]{10,200}$/.test(key)) throw new Error('That does not look like a Resend API key (it starts with re_).');
      next.apiKey = key;
    }
    if (input.clearKey === true) delete next.apiKey;
    if (typeof input.to === 'string') {
      const to = input.to.trim();
      if (to && !EMAIL_RE.test(to)) throw new Error('Check the email address to send to.');
      next.to = to;
    }
    if (typeof input.from === 'string') {
      const from = input.from.trim().slice(0, 200);
      if (from && !EMAIL_RE.test(from.replace(/^.*<([^>]+)>\s*$/, '$1'))) throw new Error('Check the "from" address, e.g. mimnotes <reminders@your-domain.com>.');
      next.from = from;
    }
    if (appUrl) next.appUrl = appUrl;
    this.write(next);
    return this.status();
  }

  write(obj) {
    fs.writeFileSync(this.file, JSON.stringify(obj, null, 2), { mode: 0o600 });
  }

  note(fields) {
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* new */ }
    this.write({ ...cur, ...fields });
  }

  async send(subject, text) {
    const s = this.settings();
    if (!s.apiKey || !s.to) throw new Error('Email is not set up yet.');
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${s.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: s.from, to: [s.to], subject: subject.slice(0, 200), text }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      let msg = `Resend error ${res.status}`;
      try { msg = (await res.json()).message || msg; } catch { /* keep */ }
      this.note({ lastError: msg });
      throw new Error(msg);
    }
    this.note({ lastError: null, lastSent: new Date().toISOString() });
  }

  test() {
    return this.send('mimnotes: test email', 'Email reminders are working. You will get an email like this when a reminder with "Email me" goes off.');
  }

  async tick() {
    const s = this.settings();
    const emailOn = !!(s.apiKey && s.to);
    const pushOn = !!this.push?.hasDevices();
    if (!emailOn && !pushOn) return;
    const now = Date.now();
    for (const r of this.store.liveItems()) {
      if (r.type !== 'reminder' || r.meta?.done) continue;
      const when = lastOccurrence(r, now);
      if (!when) continue;
      const late = now - when;
      const key = when.toISOString();
      // Written in the reminder's own time zone (where it was set), not the server's.
      const zone = validTz(r.meta?.tz) ? { timeZone: r.meta.tz } : {};
      const time = when.toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', ...zone });

      // Push: every reminder, to every device that turned notifications on.
      if (pushOn && late <= PUSH_CATCH_UP && !this.store.wasSent(r.id, `push@${key}`)) {
        this.store.markSent(r.id, `push@${key}`);
        const result = await this.push.send(
          { title: r.title || 'Reminder', body: (r.body || time).slice(0, 1000), tag: `rem-${r.id}`, url: '/#/journal' },
          { ttl: Math.max(60, Math.round((PUSH_CATCH_UP - late) / 1000)) },
        );
        this.log(`Reminder push: ${r.id} (${result.sent} sent${result.failed ? `, ${result.failed} failed` : ''})`);
      }

      // Email: only reminders with "Email me" on.
      if (!emailOn || !r.meta?.email || late > CATCH_UP || this.store.wasSent(r.id, key)) continue;
      this.store.markSent(r.id, key); // first, so a failing send is not retried every minute
      const lines = [r.title || 'Reminder', '', time];
      if (r.body) lines.push('', r.body);
      if (s.appUrl) lines.push('', `Open mimnotes: ${s.appUrl}/#/journal`);
      try {
        await this.send(`Reminder: ${r.title || 'mimnotes'}`, lines.join('\n'));
        this.log(`Reminder email sent: ${r.id}`);
      } catch (err) {
        this.log(`Reminder email failed: ${err.message}`);
      }
    }
  }

  start() {
    const loop = () => this.tick().catch((err) => this.log(`Reminder check failed: ${err.message}`));
    this.timer = setInterval(loop, 60_000);
    this.timer.unref?.();
    setTimeout(loop, 5000).unref?.();
  }
}
