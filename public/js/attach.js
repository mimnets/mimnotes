// Files in notes: the 📎 picker (files from the Files page, or upload new ones), pasting or dropping files
// into the note text, and opening a file shown in a note (viewer, player, new tab, download).
// In the text a file is ![name](/api/files/<id>) (pictures, audio, video) or [name](/api/files/<id>).
// Uploads made from a note go to the Files folder "From notes".
import { sync } from './core.js';
import { openViewer, putFile } from './files.js';
import { playList } from './player.js';
import { fileAction, fileIdOf } from './render.js';
import { foldersIn, pathLabel } from './tree.js';
import { ago, el, fill, icon, matches, toast } from './ui.js';

const ICON = { pdf: 'pdf', audio: 'audio', video: 'video', image: 'image', other: 'file' };
const kindOf = (f) => f.meta?.kind || 'other';
const SECTIONS = [['all', 'All'], ['media', 'Pictures & videos'], ['audio', 'Audio'], ['docs', 'Documents']];
const sectionOf = (f) => { const k = kindOf(f); return k === 'audio' ? 'audio' : k === 'image' || k === 'video' ? 'media' : 'docs'; };
const size = (n = 0) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// The Markdown for a file: shown in place for pictures, audio and video, a link for the rest.
export function fileMarkdown(f) {
  const name = (f.title || 'file').replace(/[[\]\\]/g, '\\$&');
  const shown = ['image', 'audio', 'video'].includes(kindOf(f)) && f.meta?.view !== false;
  return `${shown ? '!' : ''}[${name}](/api/files/${f.id})`;
}

// ---------- the picker ----------

let dialog = null;
const pick = { section: 'all', q: '', resolve: null };

function closeWith(value) {
  const r = pick.resolve;
  pick.resolve = null;
  if (dialog.open) dialog.close();
  r?.(value);
}

function ensureDialog() {
  if (dialog) return dialog;
  const input = el('input', { type: 'file', multiple: true, hidden: true, id: 'attachPicker', onchange: (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) closeWith({ upload: files });
  } });
  dialog = el('dialog', { class: 'sheet wide-sheet attach-dialog','aria-labelledby': 'attachTitle' },
    el('div', { class: 'attach-head' },
      el('h2', { id: 'attachTitle', text: 'Add a file to this note' }),
      el('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => closeWith(null) }, icon('close'))),
    el('div', { class: 'attach-upload' },
      el('button', { class: 'btn primary small', type: 'button', onclick: () => input.click() }, icon('upload'), 'Upload from this device'),
      el('span', { class: 'muted small', text: 'Goes to Files → "From notes". You can also paste or drop files into the text.' }),
      input),
    el('input', { class: 'attach-search', type: 'search', placeholder: 'Search your files', 'aria-label': 'Search your files', oninput: (e) => { pick.q = e.target.value; drawList(); } }),
    el('div', { class: 'chips attach-chips', role: 'group', 'aria-label': 'Kind of file' }),
    el('div', { class: 'attach-list', id: 'attachList' }));
  dialog.addEventListener('close', () => closeWith(null));
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList.contains('attach-search')) {
      e.preventDefault();
      dialog.querySelector('.attach-row')?.click();
    }
  });
  document.body.append(dialog);
  return dialog;
}

function drawList() {
  const chips = dialog.querySelector('.attach-chips');
  fill(chips, ...SECTIONS.map(([k, label]) => el('button', {
    class: `chip${pick.section === k ? ' on' : ''}`, type: 'button', 'aria-pressed': String(pick.section === k), text: label,
    onclick: () => { pick.section = k; drawList(); },
  })));
  const q = pick.q.trim().toLowerCase();
  const all = sync.list('file')
    .filter((f) => (pick.section === 'all' || sectionOf(f) === pick.section) && (!q || matches(q, f.title)))
    .sort((a, b) => b.createdAt - a.createdAt);
  const shown = all.slice(0, 200);
  const list = dialog.querySelector('#attachList');
  if (!shown.length) {
    fill(list, el('p', { class: 'empty', text: q ? 'No files match.' : sync.list('file').length ? 'No files of this kind yet.' : 'No files yet. Upload one above.' }));
    return;
  }
  fill(list, ...shown.map((f) => el('button', { class: 'attach-row', type: 'button', onclick: () => closeWith({ pick: f }) },
    el('span', { class: `file-icon kind-${kindOf(f)}` }, icon(ICON[kindOf(f)] || 'file')),
    el('span', { class: 'attach-main' },
      el('span', { class: 'attach-name', text: f.title }),
      el('span', { class: 'muted small', text: [size(f.meta?.size), ago(f.createdAt), pathLabel(f)].filter(Boolean).join(' · ') })),
  )), all.length > shown.length ? el('p', { class: 'muted small', text: `${all.length - shown.length} more: search to find them.` }) : null);
}

// Resolves with { pick: fileItem }, { upload: [File] } or null.
export function pickFile() {
  ensureDialog();
  pick.q = '';
  dialog.querySelector('.attach-search').value = '';
  drawList();
  dialog.showModal();
  if (matchMedia('(pointer: fine)').matches) dialog.querySelector('.attach-search').focus();
  return new Promise((resolve) => { pick.resolve = resolve; });
}

// ---------- uploading from a note ----------

async function notesFolder() {
  const f = foldersIn('files').find((x) => !x.parent && x.title.trim().toLowerCase() === 'from notes');
  if (f) return f.id;
  return (await sync.save({ type: 'folder', title: 'From notes', parent: '', meta: { space: 'files' } })).id;
}

// Uploads `files` for the note `noteId`. Each one first appears in the text as a placeholder, which is
// replaced by the file when it is up (also if the note was closed meanwhile), or removed if it fails.
// insert(text) puts text at the cursor of the open editor.
export async function uploadIntoNote(files, noteId, insert, replace) {
  files = files.filter((f) => f.size || f.type);
  if (!files.length) return;
  if (!navigator.onLine) return toast('You are offline: uploading a file needs the server.');
  const holders = files.map((file, i) => ({ file, token: `![Uploading ${file.name.replace(/[[\]\\]/g, '')}…](uploading:${Date.now().toString(36)}${i})` }));
  insert(holders.map((h) => h.token).join('\n\n')); // right away, where the cursor is now
  const parent = await notesFolder();
  let ok = 0;
  for (const h of holders) {
    let text = '';
    let last = 0;
    try {
      const item = await putFile(h.file, parent, (loaded) => {
        if (h.file.size < 2e6 || Date.now() - last < 1000) return; // big files: progress once a second
        last = Date.now();
        toast(`Uploading ${h.file.name}: ${Math.floor((loaded / h.file.size) * 100)}%`);
      });
      text = fileMarkdown(item);
      ok++;
    } catch (err) {
      toast(`${h.file.name}: ${err.message}`);
    }
    await replace(noteId, h.token, text);
  }
  if (ok) toast(ok === 1 ? 'File added to the note' : `${ok} files added to the note`);
}

// ---------- opening a file shown in a note ----------

// A click on a file in the read view. Returns true when it was handled here (otherwise the link's
// own href opens a new tab or downloads).
export function openFileFrom(target, container) {
  const node = target.closest('[data-file-id]');
  if (!node) return false;
  const f = sync.get(node.dataset.fileId);
  if (!f) return false;
  const act = fileAction(f);
  const idsHere = (want) => [...new Set([...container.querySelectorAll('[data-file-id], video[src]')]
    .map((n) => n.dataset.fileId || fileIdOf(n.getAttribute('src'))))]
    .map((id) => sync.get(id)).filter((x) => x && fileAction(x) === want);
  if (act === 'view') {
    openViewer(idsHere('view'), f.id);
    return true;
  }
  if (act === 'play') {
    const tracks = idsHere('play').map((x) => x.id);
    playList(tracks, Math.max(0, tracks.indexOf(f.id)));
    return true;
  }
  return false;
}
