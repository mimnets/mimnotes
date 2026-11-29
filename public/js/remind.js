// When does a reminder go off? Shared by the app (alerts on the device) and the server (push, emails).
// A reminder is { day: 'YYYY-MM-DD', meta: { time: 'HH:MM', repeat, done, tz } }: day and time are clock
// time in the time zone tz (e.g. 'Asia/Dhaka', taken from the device that saved it), so 09:00 goes off at
// 09:00 there whatever the server's TZ is. Reminders saved before tz existed use the clock of whoever
// computes (the device; TZ on the server).
//
// How: the calendar math (next day, next month, weekdays) is done on "clock times" written as UTC dates
// (no daylight-saving jumps there), and only turned into a real moment at the end.

export const REPEATS = { none: 'Does not repeat', daily: 'Every day', weekdays: 'Every weekday (Mon–Fri)', weekly: 'Every week', monthly: 'Every month', yearly: 'Every year' };

const DAY = 86_400_000;

// Is `tz` a time zone this JavaScript knows?
export function validTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// The device's (or server's) own time zone.
export const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

const fmtCache = new Map();
function parts(t, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    fmtCache.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(t)) p[x.type] = Number(x.value);
  return p;
}

// Real moment (ms) → clock time there, as a UTC date.
function toClock(t, tz) {
  if (!tz) {
    const d = new Date(t);
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()));
  }
  const p = parts(t, tz);
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second, t % 1000));
}

// Clock time there (UTC date) → real moment (Date). A time skipped by daylight saving comes out an hour
// later; a time that happens twice, the first one.
function toReal(c, tz) {
  if (!tz) return new Date(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate(), c.getUTCHours(), c.getUTCMinutes(), c.getUTCSeconds());
  const w = +c;
  const offset = (x) => +toClock(x, tz) - x;
  const a = w - offset(w);
  const b = w - offset(a);
  const ok = [a, b].filter((x) => +toClock(x, tz) === w);
  return new Date(ok.length ? Math.min(...ok) : Math.max(a, b));
}

const tzOf = (r) => (validTz(r.meta?.tz) ? r.meta.tz : '');

function base(r) {
  const [y, m, d] = (r.day || '').split('-').map(Number);
  const [hh, mm] = (r.meta?.time || '09:00').split(':').map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d, hh || 0, mm || 0, 0, 0));
}

function addDays(b, n) {
  const x = new Date(b);
  x.setUTCDate(x.getUTCDate() + n);
  return x;
}

// Same day of month, or the month's last day (Jan 31 → Feb 28).
function addMonths(b, n) {
  const x = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() + n, 1, b.getUTCHours(), b.getUTCMinutes()));
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(b.getUTCDate(), last));
  return x;
}

const isWeekday = (d) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6;
const atTimeOf = (day, b) => new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), b.getUTCHours(), b.getUTCMinutes()));

// k-th time it goes off (k = 0 is the first), or null when there is none.
function occurrence(r, b, k) {
  if (k < 0) return null;
  switch (r.meta?.repeat) {
    case 'daily': return addDays(b, k);
    case 'weekly': return addDays(b, 7 * k);
    case 'monthly': return addMonths(b, k);
    case 'yearly': return addMonths(b, 12 * k);
    default: return k === 0 ? b : null;
  }
}

// Rough k for clock time t, corrected afterwards (months make it inexact).
function estimate(r, b, t) {
  const days = (t - b) / DAY;
  switch (r.meta?.repeat) {
    case 'daily': return Math.floor(days);
    case 'weekly': return Math.floor(days / 7);
    case 'monthly': return Math.floor(days / 30.44);
    case 'yearly': return Math.floor(days / 365.25);
    default: return 0;
  }
}

// On clock times: latest at or before t.
function lastClock(r, b, t) {
  if (t < b) return null;
  if (r.meta?.repeat === 'weekdays') {
    let d = atTimeOf(t, b);
    if (d > t) d = addDays(d, -1);
    while (d >= b && !isWeekday(d)) d = addDays(d, -1);
    return d >= b ? d : null;
  }
  let k = Math.max(0, estimate(r, b, t));
  while (k > 0 && occurrence(r, b, k) > t) k--;
  for (;;) {
    const next = occurrence(r, b, k + 1);
    if (!next || next > t) break;
    k++;
  }
  const o = occurrence(r, b, k);
  return o && o <= t ? o : null;
}

// On clock times: next at or after t.
function nextClock(r, b, t) {
  if (r.meta?.repeat === 'weekdays') {
    let d = t <= b ? b : atTimeOf(t, b);
    if (d < t) d = addDays(d, 1);
    while (!isWeekday(d)) d = addDays(d, 1);
    return d;
  }
  if (t <= b) return b;
  const last = lastClock(r, b, t);
  if (last && +last === +t) return last;
  let k = Math.max(0, estimate(r, b, t));
  while (k > 0 && occurrence(r, b, k - 1) >= t) k--;
  for (let i = 0; i < 400; i++, k++) {
    const o = occurrence(r, b, k);
    if (!o) return null;
    if (o >= t) return o;
  }
  return null;
}

// Latest time it went off at or before t (ms), as a Date, or null.
export function lastOccurrence(r, t = Date.now()) {
  const b = base(r);
  if (!b) return null;
  const tz = tzOf(r);
  const c = lastClock(r, b, toClock(+t, tz));
  return c ? toReal(c, tz) : null;
}

// Next time it goes off at or after t (ms), as a Date, or null.
export function nextOccurrence(r, t = Date.now()) {
  const b = base(r);
  if (!b) return null;
  const tz = tzOf(r);
  const c = nextClock(r, b, toClock(+t, tz));
  return c ? toReal(c, tz) : null;
}
