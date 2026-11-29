// Trash (⋯ → Trash): notes, journal days, links, files, secrets, folders and reminders deleted in the
// last 30 days, kept by the server. Restore brings one back on every device; "Delete forever" removes it
// now. The list comes from the server (it is not kept on the device), so it needs a connection.
import { apiCall } from './sync.js';
import { decrypt } from './vault.js';
import { render } from './app.js';
import { sync, vault } from './core.js';
import { ago, confirmDialog, el, fill, icon, longDay, noteTitle, snippet, toast, $ } from './ui.js';

const ICON = { note: 'note', journal: 'journal', link: 'link', file: 'file', secret: 'key', folder: 'folder', reminder: 'bell' };
const KIND = { note: 'Note', journal: 'Journal', link: 'Link', file: 'File', secret: 'Secret', folder: 'Folder', reminder: 'Reminder' };
const DAY = 86_400_000;

let dialog = null;
let items = [];
let days = 30;

async function nameOf(t) {
  if (t.type === 'journal') return t.day ? longDay(t.day) : 'Journal entry';
  if (t.type === 'link') return t.title || t.url || 'Link';
  if (t.type === 'secret') {
    if (!vault.key) return 'A secret (unlock Secrets to see its name)';
    try { return (await decrypt(vault.key, t.body)).name || 'Secret'; } catch { return 'A secret (saved with another passphrase)'; }
  }
  return noteTitle({ type: t.type, title: t.title }); // folders: Secrets folder names stay encrypted unless unlocked
}

function ensureDialog() {
  if (dialog) return dialog;
  dialog = el('dialog', { class: 'sheet wide-sheet trash-dialog', 'aria-labelledby': 'trashTitle' },
    el('div', { class: 'attach-head' },
      el('h2', { id: 'trashTitle', text: 'Trash' }),
      el('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => dialog.close() }, icon('close'))),
    el('p', { class: 'muted small', id: 'trashInfo' }),
    el('div', { class: 'attach-list', id: 'trashList' }),
    el('div', { class: 'row end' },
      el('button', { class: 'btn danger-text', type: 'button', id: 'trashEmpty', onclick: emptyTrash }, icon('trash'), 'Empty trash')));
  document.body.append(dialog);
  return dialog;
}

async function load() {
  const list = $('#trashList');
  fill(list, el('p', { class: 'muted small', text: 'Loading…' }));
  try {
    const { data } = await apiCall('GET', '/api/trash');
    items = data.items || [];
    days = data.days || 30;
  } catch (err) {
    fill(list, el('p', { class: 'error small', text: navigator.onLine ? err.message : 'You are offline: the trash is kept on the server.' }));
    return;
  }
  await draw();
}

async function draw() {
  $('#trashInfo').textContent = `Deleted items are kept here for ${days} days, then removed for good. Restoring brings one back on all your devices.`;
  $('#trashEmpty').hidden = !items.length;
  if (!items.length) return fill($('#trashList'), el('p', { class: 'empty', text: 'The trash is empty.' }));
  const rows = [];
  for (const t of items) {
    const left = Math.max(0, Math.ceil((t.deletedAt + days * DAY - Date.now()) / DAY));
    const name = await nameOf(t);
    const glimpse = t.type === 'note' || t.type === 'journal' ? snippet(t.body || '', 90) : t.type === 'file' && t.meta?.size ? `${Math.max(1, Math.round(t.meta.size / 1024))} KB` : '';
    rows.push(el('div', { class: 'trash-row' },
      el('span', { class: 'file-icon' }, icon(ICON[t.type] || 'file')),
      el('span', { class: 'attach-main' },
        el('span', { class: 'attach-name', text: name }),
        el('span', { class: 'muted small', text: [KIND[t.type] || t.type, `deleted ${ago(t.deletedAt)}`, left <= 1 ? 'gone tomorrow' : `${left} days left`, glimpse].filter(Boolean).join(' · ') })),
      el('button', { class: 'btn small', type: 'button', onclick: () => restore(t, name) }, 'Restore'),
      el('button', { class: 'icon-btn', type: 'button', title: 'Delete forever', 'aria-label': `Delete ${name} forever`, onclick: () => forever(t, name) }, icon('trash')),
    ));
  }
  fill($('#trashList'), ...rows);
}

async function restore(t, name) {
  try {
    const { status, data } = await apiCall('POST', `/api/trash/${encodeURIComponent(t.id)}/restore`);
    if (status === 409) return toast(data?.error || 'Could not restore it.');
    if (data?.item) await sync.storeServer(data.item); // on this device now; others get it on their next sync
    sync.emit('change', { ids: [t.id], remote: true });
    items = items.filter((x) => x.id !== t.id);
    await draw();
    render();
    toast(`Restored "${name}"${t.parent && !sync.get(t.parent) ? ' (its folder is gone, so it is at the top level)' : ''}`);
  } catch (err) {
    toast(err.message);
  }
}

async function forever(t, name) {
  if (!(await confirmDialog('Delete forever?', `"${name}" will be removed for good${t.type === 'file' ? ', with the file itself' : ''}. This cannot be undone (older nightly backups may still have it).`, 'Delete forever'))) return;
  try {
    await apiCall('DELETE', `/api/trash/${encodeURIComponent(t.id)}`);
    items = items.filter((x) => x.id !== t.id);
    await draw();
  } catch (err) {
    toast(err.message);
  }
}

async function emptyTrash() {
  if (!(await confirmDialog('Empty the trash?', `All ${items.length} item${items.length === 1 ? '' : 's'} in the trash will be removed for good, files included. This cannot be undone (older nightly backups may still have them).`, 'Empty trash'))) return;
  try {
    await apiCall('DELETE', '/api/trash');
    items = [];
    await draw();
    toast('Trash emptied');
  } catch (err) {
    toast(err.message);
  }
}

export function openTrash() {
  ensureDialog();
  dialog.showModal();
  load();
}

$('#trashBtn')?.addEventListener('click', () => {
  $('#menu').close();
  openTrash();
});
