// What this device notices (uploads, errors in the page, sync trouble): kept here and sent to the server's
// log, so ⋯ → Logs shows the device's side next to the server's. Lines wait here while offline.
// Imports only sync.js's API helper, so any module can use it.
import { apiCall } from './sync.js';

const recent = []; // this device's lines, newest last (also shown when the server can't be reached)
const queue = []; // not sent yet
let timer = null;

export function deviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const app = matchMedia('(display-mode: standalone)').matches ? ' (installed app)' : '';
  return `${browser}${os ? ` on ${os}` : ''}${app}`;
}

export function devlog(level, msg) {
  const e = { t: Date.now(), level, msg: String(msg).slice(0, 1000) };
  recent.push(e);
  if (recent.length > 300) recent.shift();
  queue.push(e);
  if (queue.length > 300) queue.shift();
  clearTimeout(timer);
  timer = setTimeout(flush, level === 'error' ? 500 : 3000);
  return e;
}

export const deviceLines = () => recent.map((e) => ({ ...e, source: `this device: ${deviceName()}`, local: true }));

export async function flush() {
  if (!queue.length || !navigator.onLine) return;
  const batch = queue.splice(0, 50);
  try {
    await apiCall('POST', '/api/logs', { device: deviceName(), entries: batch });
  } catch {
    queue.unshift(...batch); // try again later
    return;
  }
  if (queue.length) flush();
}

window.addEventListener('online', () => flush());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

// Errors in the page itself.
window.addEventListener('error', (e) => {
  if (!e.message) return; // a picture or script that did not load: not a bug here
  devlog('error', `Page error: ${e.message}${e.filename ? ` (${e.filename.split('/').pop()}:${e.lineno})` : ''}`);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  devlog('error', `Page error: ${r?.message || String(r)}`);
});

// Sizes and times for upload lines.
export const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
export const secs = (ms) => (ms >= 90_000 ? `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s` : `${Math.round(ms / 1000)} s`);
