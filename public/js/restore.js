// ⋯ → Backup → Restore…: put back a backup from this server or from Google Drive (server/restore.js).
// The server keeps a copy of the current data first; it is listed here too, so a restore can be undone.
import { api } from './sync.js';
import { sync } from './core.js';
import { flushEditor } from './editor.js';
import { $, confirmDialog, el, fill, icon, toast } from './ui.js';

const mb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`);

// notes-2026-11-28.sqlite → "Sat, 28 Nov 2026"; before-restore-20261129-153000 → "29 Nov 2026, 15:30".
function labelOf(name) {
  let m = name.match(/^notes-(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], 12).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  m = name.match(/^before-restore-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return name;
}

export async function openRestore() {
  const d = el('dialog', { class: 'sheet wide-sheet dismissable restore-sheet' });
  const body = el('div', { class: 'restore-list' }, el('p', { class: 'muted small', text: 'Looking for backups… (Google Drive can take a few seconds)' }));
  d.append(el('form', { method: 'dialog' },
    el('h2', { text: 'Restore a backup' }),
    el('p', { class: 'warn', text: 'Everything (notes, journal, links, files list, secrets, reminders, settings) goes back to how it was then, on all devices. The current data is saved first and listed under "Saved before a restore", so you can undo it.' }),
    body,
    el('div', { class: 'row end' }, el('button', { class: 'btn', value: 'close', text: 'Close' }))));
  document.body.append(d);
  d.addEventListener('close', () => d.remove(), { once: true });
  d.showModal();

  let list;
  try {
    list = (await api.restoreList()).data;
  } catch (err) {
    return fill(body, el('p', { class: 'error', text: err.message }));
  }
  const row = (source, f) => el('div', { class: 'restore-row' },
    icon(source === 'drive' ? 'upload' : source === 'safety' ? 'repeat' : 'folder'),
    el('div', { class: 'restore-what' }, el('strong', { text: labelOf(f.name) }), el('span', { class: 'muted small', text: mb(f.size) })),
    el('button', { class: 'btn small', type: 'button', text: 'Restore', onclick: () => start(d, body, source, f, list.canRestart) }));
  const section = (title, items, empty) => [
    el('h3', { class: 'group', text: title }),
    ...(items?.length ? items.map((f) => row(title === 'Google Drive' ? 'drive' : title === 'On this server' ? 'server' : 'safety', f)) : [el('p', { class: 'muted small', text: empty })]),
  ];
  fill(body,
    list.pending ? el('p', { class: 'warn', text: 'A restore is waiting for the server to restart.' }) : null,
    ...section('Google Drive', list.drive, list.driveError || (list.drive === null ? 'Google Drive is not connected (Settings → Backup → Google Drive).' : 'No backups in Drive yet.')),
    ...section('On this server', list.server, 'No backups on the server yet.'),
    ...(list.safety?.length ? section('Saved before a restore', list.safety, '') : []));
}

async function start(d, body, source, f, canRestart) {
  const when = labelOf(f.name);
  const undo = source === 'safety' ? 'This puts back the data from just before that restore.' : 'Anything added or changed since then disappears from every device (a copy of it is kept, so you can undo this).';
  if (!(await confirmDialog(`Restore the backup of ${when}?`, undo, 'Restore'))) return;
  if (!(await confirmDialog('Last check', `All devices will show the data of ${when}. Continue?`, 'Yes, restore'))) return;

  fill(body, el('p', { class: 'muted', text: source === 'drive' ? 'Downloading from Google Drive and checking the backup…' : 'Checking the backup…' }));
  try {
    flushEditor();
    await sync.sync(); // changes this device has not sent yet go into the safety copy, not after the restore
  } catch { /* offline: the server still has everything else */ }
  let res;
  try {
    res = (await api.restoreStart(source, f.name)).data;
  } catch (err) {
    fill(body, el('p', { class: 'error', text: err.message }));
    return;
  }
  if (!res.restarting) {
    fill(body, el('p', { class: 'warn', text: 'Ready. Restart the server to finish (docker compose restart, or stop and start node server/server.js). Then reload this page.' }));
    return;
  }
  fill(body, el('p', { class: 'muted', text: 'Restoring: the server is restarting…' }));
  const until = Date.now() + 3 * 60 * 1000;
  await new Promise((r) => setTimeout(r, 2500));
  while (Date.now() < until) {
    try {
      await api.me();
      toast('Restored. Downloading everything again…');
      setTimeout(() => location.reload(), 800);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  fill(body, el('p', { class: 'error', text: 'The server has not come back yet. Check it (docker compose ps / logs), then reload this page.' }));
  if (!d.open) toast('The server has not come back yet.');
}

$('#restoreBtn')?.addEventListener('click', () => { $('#menu').close(); openRestore(); });
