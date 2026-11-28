// When does a reminder go off? Shared by the app (alerts on the device) and the server (emails).
// A reminder is { day: 'YYYY-MM-DD', meta: { time: 'HH:MM', repeat, done } } in local time
// (the device's time zone in the app, TZ on the server: keep them the same).

export const REPEATS = { none: 'Does not repeat', daily: 'Every day', weekdays: 'Every weekday (Mon–Fri)', weekly: 'Every week', monthly: 'Every month', yearly: 'Every year' };

const DAY = 86_400_000;

function base(r) {
  const [y, m, d] = (r.day || '').split('-').map(Number);
  const [hh, mm] = (r.meta?.time || '09:00').split(':').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);
}

function addDays(b, n) {
  const x = new Date(b);
  x.setDate(x.getDate() + n);
  return x;
}

// Same day of month, or the month's last day (Jan 31 → Feb 28).
function addMonths(b, n) {
  const x = new Date(b.getFullYear(), b.getMonth() + n, 1, b.getHours(), b.getMinutes());
  const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  x.setDate(Math.min(b.getDate(), last));
  return x;
}

const isWeekday = (d) => d.getDay() !== 0 && d.getDay() !== 6;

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

// Rough k for time t, corrected afterwards (months and DST make it inexact).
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

// Latest time it went off at or before t (Date), or null.
export function lastOccurrence(r, t = Date.now()) {
  const b = base(r);
  if (!b || t < b) return null;
  if (r.meta?.repeat === 'weekdays') {
    let d = new Date(Math.max(b, Math.min(t, t)));
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate(), b.getHours(), b.getMinutes());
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

// Next time it goes off at or after t (Date), or null.
export function nextOccurrence(r, t = Date.now()) {
  const b = base(r);
  if (!b) return null;
  if (t <= b) return r.meta?.repeat === 'weekdays' && !isWeekday(b) ? nextOccurrence(r, addDays(b, 1).getTime() - 1) : b;
  if (r.meta?.repeat === 'weekdays') {
    let d = new Date(new Date(t).getFullYear(), new Date(t).getMonth(), new Date(t).getDate(), b.getHours(), b.getMinutes());
    if (d < t) d = addDays(d, 1);
    while (!isWeekday(d)) d = addDays(d, 1);
    return d;
  }
  const last = lastOccurrence(r, t);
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
