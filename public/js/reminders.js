// Reminders: list in the Journal, the reminder dialog, in-app alerts and email settings.
import { lastOccurrence, localTz, nextOccurrence, REPEATS, validTz } from './remind.js';
import { api } from './sync.js';
import { state, sync } from './core.js';
import { refreshList } from './editor.js';
import { renderJournalList } from './journal.js';
import { pushState } from './notifications.js';
import { $, confirmDialog, el, fill, icon, matches, pad, toast, today } from './ui.js';

const remState = { showAll: false, email: null };

function dayKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function whenText(d) {
  const key = dayKey(d);
  const tomorrow = dayKey(new Date(Date.now() + 86_400_000));
  const label = key === today() ? 'Today' : key === tomorrow ? 'Tomorrow'
    : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  return `${label}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

// Upcoming reminders, plus one-time reminders that went off and are not ticked off yet.
function reminderList(q = '') {
  const now = Date.now();
  return sync.list('reminder')
    .filter((r) => !r.meta?.done && matches(q, r.title, r.body))
    .map((r) => {
      const next = nextOccurrence(r, now);
      const last = next ? null : lastOccurrence(r, now);
      return { r, next, last };
    })
    .filter((x) => x.next || x.last)
    .sort((a, b) => (a.last && !b.last ? -1 : b.last && !a.last ? 1 : (a.next || a.last) - (b.next || b.last)));
}

export function reminderSection(q) {
  const list = reminderList(q);
  if (!list.length) return null;
  const shown = remState.showAll ? list : list.slice(0, 4);
  return el('section', { class: 'rem-section', 'aria-label': 'Reminders' },
    el('h2', { class: 'group' }, 'Reminders'),
    shown.map(({ r, next, last }) => {
      const repeating = (r.meta?.repeat || 'none') !== 'none';
      return el('div', { class: `rem-row${last ? ' past' : ''}` },
        repeating
          ? el('span', { class: 'rem-icon', title: REPEATS[r.meta.repeat] }, icon('repeat'))
          : el('button', { class: 'rem-check', type: 'button', title: 'Mark as done', 'aria-label': `Mark "${r.title}" as done`, onclick: () => markReminderDone(r.id) }),
        el('button', { class: 'rem-main', type: 'button', onclick: () => openReminder(r.id) },
          el('span', { class: 'rem-title', text: r.title || 'Reminder' }),
          el('span', { class: 'rem-time' },
            last ? `Went off ${whenText(last)}` : whenText(next),
            repeating ? ` · ${REPEATS[r.meta.repeat].replace('Every ', 'every ')}` : '',
            r.meta?.email ? el('span', { class: 'rem-mail', title: 'Email too' }, icon('mail')) : null)),
      );
    }),
    list.length > 4
      ? el('button', { class: 'linkish', type: 'button', text: remState.showAll ? 'Show fewer' : `Show all ${list.length}`, onclick: () => { remState.showAll = !remState.showAll; renderJournalList(); } })
      : null,
  );
}

async function markReminderDone(id) {
  const r = sync.get(id);
  if (!r) return;
  await sync.save({ id, type: 'reminder', meta: { ...r.meta, done: true } });
  refreshList();
  toast('Done');
}

async function loadEmailStatus() {
  try {
    remState.email = (await api.email()).data;
  } catch { /* offline: keep what we knew */ }
  return remState.email;
}

function nextHour() {
  return `${pad((new Date().getHours() + 1) % 24)}:00`;
}

export async function openReminder(id = null, day = today()) {
  const r = id ? sync.get(id) : null;
  const d = $('#reminderDialog');
  $('#reminderHead').textContent = r ? 'Edit reminder' : 'New reminder';
  $('#remTitle').value = r?.title || '';
  $('#remDay').value = r?.day || day;
  $('#remTime').value = r?.meta?.time || nextHour();
  fill($('#remRepeat'), ...Object.entries(REPEATS).map(([v, label]) => el('option', { value: v, text: label, selected: (r?.meta?.repeat || 'none') === v })));
  $('#remNote').value = r?.body || '';
  const email = remState.email || (await loadEmailStatus());
  $('#remEmail').checked = r ? !!r.meta?.email : !!email?.ready;
  const hint = $('#remEmailHint');
  hint.hidden = !!email?.ready;
  hint.textContent = 'Email is not set up yet: ⋯ Settings → Reminders. The reminder still alerts you in the app.';
  $('#remPushHint').textContent = pushState.on
    ? 'This device also gets a notification, even when mimnotes is closed.'
    : 'You also get an alert on this device while mimnotes is open. For alerts when it is closed: ⋯ Settings → Reminders.';
  // The time is clock time where the reminder was set (its tz); new ones use this device's time zone.
  const tz = validTz(r?.meta?.tz) ? r.meta.tz : validTz(localTz()) ? localTz() : '';
  const tzHint = $('#remTzHint');
  tzHint.hidden = !tz || tz === localTz();
  tzHint.textContent = `The time is in ${tz.replace(/_/g, ' ')} time, where this reminder was set (this device is on ${localTz().replace(/_/g, ' ')} time).`;
  const del = $('#remDelete');
  del.hidden = !r;
  del.onclick = async () => {
    d.close('cancel');
    if (!(await confirmDialog('Delete reminder?', `"${r.title}" will be deleted on all your devices. You can restore it from ⋯ Settings → Tools → Trash for 30 days.`))) return;
    await sync.remove(r.id);
    refreshList();
    toast('Reminder deleted');
  };
  d.returnValue = '';
  d.showModal();
  $('#remTitle').focus();
  const result = await new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue), { once: true }));
  if (result !== 'save') return;
  const title = $('#remTitle').value.trim();
  if (!title || !$('#remDay').value) return toast('A reminder needs some text and a date.');
  const saved = await sync.save({
    ...(r ? { id: r.id } : {}),
    type: 'reminder',
    title: title.slice(0, 300),
    body: $('#remNote').value.trim(),
    day: $('#remDay').value,
    meta: { time: $('#remTime').value || '09:00', repeat: $('#remRepeat').value, email: $('#remEmail').checked, done: false, ...(tz ? { tz } : {}) },
  });
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  refreshList();
  const next = nextOccurrence(saved);
  toast(next ? `Reminder set for ${whenText(next)}` : 'Reminder saved (that time has passed)');
}

// Enter in the reminder form saves (instead of pressing its first button, Cancel).
$('#reminderForm').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
  e.preventDefault();
  if (e.currentTarget.reportValidity()) $('#reminderDialog').close('save');
});

// Alerts on this device while the app is open (or alive in the background).
let alerted;

try { alerted = new Set(JSON.parse(localStorage.getItem('mimnotes.alerted') || '[]')); } catch { alerted = new Set(); }

async function alertReminder(r, when) {
  toast(`Reminder: ${r.title}`);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = { body: r.body || whenText(when), tag: `rem-${r.id}`, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', renotify: true };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(r.title || 'Reminder', opts);
    else new Notification(r.title || 'Reminder', opts);
  } catch { /* the toast was shown */ }
}

// Reminders saved before they had a time zone: they meant this device's clock, so they get its time zone
// (once). Then the server sends their push and email at the right time even if its own TZ differs.
const zoned = new Set();
function addTimeZones() {
  const tz = localTz();
  if (!validTz(tz) || !navigator.onLine) return;
  for (const r of sync.list('reminder')) {
    if (r.meta?.done || validTz(r.meta?.tz) || zoned.has(r.id)) continue;
    zoned.add(r.id);
    sync.save({ id: r.id, type: 'reminder', meta: { ...r.meta, tz } });
  }
}

export function checkReminders() {
  addTimeZones();
  const now = Date.now();
  let fired = false;
  for (const r of sync.list('reminder')) {
    if (r.meta?.done) continue;
    const last = lastOccurrence(r, now);
    if (!last || now - last > 15 * 60_000) continue; // only alert for the last 15 minutes
    const key = `${r.id}@${last.getTime()}`;
    if (alerted.has(key)) continue;
    alerted.add(key);
    fired = true;
    alertReminder(r, last);
  }
  if (fired) {
    localStorage.setItem('mimnotes.alerted', JSON.stringify([...alerted].slice(-300)));
    if (state.route.tab === 'journal') renderJournalList();
  }
}

setInterval(checkReminders, 20_000);

// Email settings (Resend). The key is typed by you and only kept on your server.
function showEmailInfo(e) {
  $('#emailInfo').textContent = !e ? 'Server not reachable' : e.ready ? `On · to ${e.to}` : 'Not set up';
  $('#emailBtn').textContent = e?.ready ? 'Change' : 'Set up';
}

$('#menuBtn').addEventListener('click', async () => showEmailInfo(await loadEmailStatus()));

function emailMessage(ok, error) {
  $('#emailOk').textContent = ok || '';
  $('#emailOk').hidden = !ok;
  $('#emailError').textContent = error || '';
  $('#emailError').hidden = !error;
}

function fillEmail(e) {
  $('#emailKey').value = '';
  $('#emailKey').placeholder = e?.hasKey ? 'Saved. Paste a new key to replace it' : 're_…';
  $('#emailKeyHint').hidden = !e?.hasKey;
  $('#emailKeyHint').textContent = e?.hasKey ? `Saved key: ${e.keyHint}` : '';
  $('#emailTo').value = e?.to || '';
  $('#emailFrom').value = e?.from || '';
}

$('#emailBtn').addEventListener('click', async () => {
  $('#menu').close();
  emailMessage('', '');
  fillEmail(remState.email);
  $('#emailDialog').showModal();
  fillEmail(await loadEmailStatus());
});

async function saveEmail() {
  const body = { to: $('#emailTo').value, from: $('#emailFrom').value };
  if ($('#emailKey').value.trim()) body.apiKey = $('#emailKey').value.trim();
  const { data } = await api.emailSave(body);
  remState.email = data;
  fillEmail(data);
  return data;
}

$('#emailSave').addEventListener('click', async () => {
  try {
    const e = await saveEmail();
    emailMessage(e.ready ? 'Saved. Reminders with "Email me" will be emailed.' : 'Saved. Add the API key and an address to turn emails on.', '');
  } catch (err) {
    emailMessage('', err.message);
  }
});

$('#emailTest').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
    await saveEmail();
    const { data } = await api.emailTest();
    remState.email = data;
    emailMessage(`Test email sent to ${data.to}. Check your inbox (and spam).`, '');
  } catch (err) {
    emailMessage('', err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send test email';
  }
});
