// Files page in three sections: Audio (track list + the player), Documents (PDFs and everything else)
// and Photos & videos (a grid with a full-screen viewer). Upload by button or drop, folders, search,
// download, rename, move, delete.
// The bytes stay on the server (/api/files/<id>); only the list syncs and works offline.
import { searchBox } from './app.js';
import { newId, state, sync } from './core.js';
import { folderFilter, moveItem } from './folders.js';
import { enqueue, isPlaying, nowPlaying, playerEvents, playList, togglePlay } from './player.js';
import { inFolder, liveFilter, pathOrNone } from './tree.js';
import { $, actionSheet, ago, askName, confirmDialog, el, fill, icon, listHeader, matches, toast } from './ui.js';

const uploads = new Map(); // temp id -> { name, size, loaded, xhr, error }
let maxMb = 500;
fetch('/api/files', { credentials: 'same-origin', headers: { 'X-Notes-App': '1' } })
  .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.maxMb) maxMb = d.maxMb; }).catch(() => {});

const SECTIONS = [['audio', 'Audio', 'audio'], ['docs', 'Documents', 'pdf'], ['media', 'Media', 'image']];
const sectionOf = (f) => { const k = f.meta?.kind || 'other'; return k === 'audio' ? 'audio' : k === 'image' || k === 'video' ? 'media' : 'docs'; };
const ICON = { pdf: 'pdf', audio: 'audio', video: 'video', image: 'image', other: 'file' };
const kindOf = (f) => f.meta?.kind || 'other';
const fileUrl = (id, download = false) => `/api/files/${encodeURIComponent(id)}${download ? '?dl=1' : ''}`;

export function fileSize(n = 0) {
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(1)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function renderFiles() {
  state.editor = null;
  state.fileFolder = liveFilter(state.fileFolder);
  const picker = el('input', { type: 'file', multiple: true, hidden: true, id: 'filePicker', onchange: (e) => { uploadFiles([...e.target.files]); e.target.value = ''; } });
  const counts = { audio: 0, docs: 0, media: 0 };
  for (const f of sync.list('file')) if (state.fileFolder === 'all' || inFolder(f, state.fileFolder)) counts[sectionOf(f)]++;
  const tabs = el('div', { class: 'file-tabs', role: 'tablist', 'aria-label': 'Kind of file' },
    SECTIONS.map(([k, label, ic]) => el('a', {
      role: 'tab', href: `#/files/${k}`,
      class: `file-tab${state.fileSection === k ? ' on' : ''}`,
      'aria-selected': String(state.fileSection === k),
      onclick: () => { state.query.files = ''; },
    }, icon(ic), el('span', { text: label }), el('span', { class: 'file-tab-n', text: String(counts[k]) }))));
  const into = state.fileFolder === 'all' ? '' : state.fileFolder;
  fill($('#detail'),
    el('div', { class: 'links-page files-page' },
      listHeader(SECTIONS.find(([k]) => k === state.fileSection)[1], el('div', { class: 'head-actions' },
        el('button', { class: 'btn primary small', type: 'button', onclick: () => $('#filePicker').click() }, icon('upload'), 'Upload'))),
      picker,
      el('p', { class: 'muted small files-hint' },
        `PDFs, audio, video, pictures or any other file, up to ${maxMb} MB each. Drop files anywhere on this page. `,
        `New files go to ${into ? `“${sync.get(into)?.title || 'Untitled'}”` : 'no folder'} (the folder picked below). Videos are kept on your server only, not copied to Google Drive.`),
      el('div', { id: 'uploadList', class: 'upload-list' }),
      tabs,
      el('div', { class: 'links-tools' }, folderFilter(state.fileFolder, (v) => { state.fileFolder = v; renderFiles(); }), searchBox('files', { audio: 'Search audio', docs: 'Search documents', media: 'Search photos and videos' }[state.fileSection])),
      el('div', { id: 'fileItems', class: 'file-list' }),
    ),
  );
  renderUploads();
  renderFileItems();
}

export function renderFileItems() {
  const box = $('#fileItems');
  if (!box) return;
  const q = (state.query.files || '').trim().toLowerCase();
  const section = state.fileSection;
  const all = sync.list('file').filter((f) => sectionOf(f) === section);
  const files = all
    .filter((f) => state.fileFolder === 'all' || inFolder(f, state.fileFolder))
    .filter((f) => matches(q, f.title))
    .sort((a, b) => (section === 'audio' ? a.title.localeCompare(b.title, undefined, { numeric: true }) : b.createdAt - a.createdAt));
  box.className = section === 'media' ? 'media-grid' : 'file-list';
  if (!files.length) {
    const none = { audio: 'No audio yet. Upload music, recordings or podcasts.', docs: 'No documents yet. Upload PDFs or any other files.', media: 'No photos or videos yet. Upload some, or drop them here.' }[section];
    fill(box, el('p', { class: 'empty', text: all.length ? 'Nothing matches.' : none }));
    return;
  }
  if (section === 'media') {
    fill(box, ...files.map((f, i) => mediaTile(f, files, i)));
    return;
  }
  // The tracks shown, in the order shown: what Play all / Shuffle / tapping a track puts in the queue.
  const tracks = files.filter(isTrack).map((f) => f.id);
  const bar = tracks.length
    ? el('div', { class: 'audio-actions' },
        el('button', { class: 'btn small', type: 'button', onclick: () => playList(tracks, 0, { shuffle: false }) }, icon('play-solid'), 'Play all'),
        el('button', { class: 'btn small', type: 'button', onclick: () => playList(tracks, 0, { shuffle: true }) }, icon('shuffle'), 'Shuffle'),
        el('span', { class: 'muted small', text: `${tracks.length} track${tracks.length === 1 ? '' : 's'}${state.fileFolder !== 'all' || q ? ' shown' : ''}` }))
    : null;
  fill(box, bar, ...files.map((f) => fileRow(f, tracks)));
}

const isTrack = (f) => kindOf(f) === 'audio' && f.meta?.view !== false;

function playTrack(id, tracks) {
  if (nowPlaying() === id) return togglePlay();
  playList(tracks, tracks.indexOf(id));
}

function fileRow(f, tracks) {
  const kind = kindOf(f);
  const open = state.fileOpen === f.id;
  const track = isTrack(f);
  const current = nowPlaying() === f.id;
  const playing = current && isPlaying();
  const playable = (kind === 'video' || kind === 'image') && f.meta?.view !== false; // e.g. SVG, HEIC, MKV: download only
  const name = track
    ? el('button', { class: 'file-name', type: 'button', title: playing ? 'Pause' : 'Play', onclick: () => playTrack(f.id, tracks) }, f.title)
    : kind === 'pdf' && f.meta?.view !== false
    ? el('a', { class: 'file-name', href: fileUrl(f.id), target: '_blank', rel: 'noopener', title: 'Open in a new tab' }, f.title)
    : playable
      ? el('button', { class: 'file-name', type: 'button', 'aria-expanded': String(open), title: open ? 'Close' : kind === 'image' ? 'Show' : 'Play', onclick: () => toggleOpen(f.id) }, f.title)
      : el('a', { class: 'file-name', href: fileUrl(f.id, true), download: f.title, title: 'Download' }, f.title);
  return el('div', { class: `file-row${open ? ' open' : ''}${current ? ' now-playing' : ''}`, 'data-id': f.id },
    el('span', { class: `file-icon kind-${kind}` }, icon(ICON[kind])),
    el('div', { class: 'file-main' },
      name,
      el('span', { class: 'file-meta' }, `${fileSize(f.meta?.size)} · ${ago(f.createdAt)}`, kind === 'video' ? ' · server only' : '', ' ', pathOrNone(f)),
    ),
    el('div', { class: 'file-actions' },
      track ? el('button', { class: 'icon-btn', type: 'button', title: playing ? 'Pause' : 'Play', 'aria-label': `${playing ? 'Pause' : 'Play'} ${f.title}`, onclick: () => playTrack(f.id, tracks) }, icon(playing ? 'pause' : 'play-solid')) : null,
      track ? el('button', { class: 'icon-btn', type: 'button', title: 'Add to the queue', 'aria-label': `Add ${f.title} to the queue`, onclick: () => enqueue(f.id) }, icon('queue-add')) : null,
      playable ? el('button', { class: 'icon-btn', type: 'button', title: open ? 'Close' : kind === 'image' ? 'Show' : 'Play', 'aria-label': `${open ? 'Close' : kind === 'image' ? 'Show' : 'Play'} ${f.title}`, onclick: () => toggleOpen(f.id) }, icon(open ? 'collapse' : kind === 'image' ? 'eye' : 'play')) : null,
      kind === 'pdf' && f.meta?.view !== false ? el('a', { class: 'icon-btn', href: fileUrl(f.id), target: '_blank', rel: 'noopener', title: 'Open', 'aria-label': `Open ${f.title}` }, icon('expand')) : null,
      el('a', { class: 'icon-btn', href: fileUrl(f.id, true), download: f.title, title: 'Download', 'aria-label': `Download ${f.title}` }, icon('import')),
      el('button', { class: 'icon-btn', type: 'button', title: 'Rename', 'aria-label': `Rename ${f.title}`, onclick: () => renameFile(f.id) }, icon('edit')),
      el('button', { class: 'icon-btn', type: 'button', title: 'Move to a folder', 'aria-label': `Move ${f.title} to a folder`, onclick: () => moveItem(f.id) }, icon('move')),
      el('button', { class: 'icon-btn', type: 'button', title: 'Delete', 'aria-label': `Delete ${f.title}`, onclick: () => deleteFile(f.id) }, icon('trash')),
    ),
    open ? viewer(f, kind) : null,
  );
}

function viewer(f, kind) {
  const src = fileUrl(f.id);
  const media = kind === 'video'
      ? el('video', { controls: true, src, preload: 'metadata', playsinline: true })
      : el('img', { src, alt: f.title, decoding: 'async' });
  media.addEventListener('error', () => {
    if (navigator.onLine) toast(kind === 'video' ? 'This video cannot be played here. Download it instead.' : 'This file cannot be shown here. Download it instead.');
    else toast('You are offline: files need the server.');
  }, { once: true });
  return el('div', { class: `file-viewer kind-${kind}` }, media);
}

function toggleOpen(id) {
  state.fileOpen = state.fileOpen === id ? null : id;
  renderFileItems();
  if (state.fileOpen) $(`.file-row[data-id="${id}"] audio, .file-row[data-id="${id}"] video`)?.play?.().catch(() => {});
}

async function renameFile(id) {
  const f = sync.get(id);
  if (!f) return;
  const name = await askName('Rename file', f.title, 'Rename');
  if (!name || name === f.title) return;
  await sync.save({ id, type: 'file', title: name });
  renderFileItems();
}

async function deleteFile(id) {
  const f = sync.get(id);
  if (!f) return;
  if (!(await confirmDialog('Delete this file?', `"${f.title}" will be deleted on all your devices. The server keeps it 30 more days, then removes it.`))) return;
  await sync.remove(id);
  if (state.fileOpen === id) state.fileOpen = null;
  renderFileItems();
  toast('Deleted');
}

// ---------- uploading ----------

function renderUploads() {
  const box = $('#uploadList');
  if (!box) return;
  fill(box, ...[...uploads.entries()].map(([key, u]) => {
    const pct = u.size ? Math.floor((u.loaded / u.size) * 100) : 0;
    return el('div', { class: `upload-row${u.error ? ' failed' : ''}` },
      el('span', { class: 'upload-name', text: u.name }),
      u.error
        ? el('span', { class: 'error small', text: u.error })
        : el('progress', { max: 100, value: pct, 'aria-label': `Uploading ${u.name}` }),
      el('span', { class: 'muted small', text: u.error ? '' : `${pct}%` }),
      el('button', { class: 'icon-btn', type: 'button', title: u.error ? 'Dismiss' : 'Cancel', 'aria-label': `${u.error ? 'Dismiss' : 'Cancel'} ${u.name}`, onclick: () => { u.xhr?.abort(); uploads.delete(key); renderUploads(); } }, icon('close')),
    );
  }));
}

export function uploadFiles(list) {
  if (!list.length) return;
  if (!navigator.onLine) return toast('You are offline: uploading needs the server.');
  const parent = state.fileFolder === 'all' ? '' : state.fileFolder;
  for (const file of list) {
    const key = newId();
    const u = { name: file.name, size: file.size, loaded: 0, xhr: null, error: '' };
    uploads.set(key, u);
    if (file.size > maxMb * 1048576) u.error = `Larger than ${maxMb} MB`;
    else if (!file.size) u.error = 'The file is empty';
    else send(key, u, file, parent);
  }
  renderUploads();
}

function send(key, u, file, parent) {
  const id = newId();
  const xhr = new XMLHttpRequest();
  u.xhr = xhr;
  xhr.open('PUT', `/api/files/${id}?name=${encodeURIComponent(file.name)}&parent=${encodeURIComponent(parent)}`);
  xhr.setRequestHeader('X-Notes-App', '1');
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  let last = 0;
  xhr.upload.onprogress = (e) => {
    u.loaded = e.loaded;
    if (Date.now() - last > 200) { last = Date.now(); renderUploads(); }
  };
  xhr.onload = async () => {
    let data = null;
    try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
    if (xhr.status === 200 && data?.item) {
      uploads.delete(key);
      await sync.storeServer(data.item);
      sync.emit('change', { ids: [data.item.id], remote: true });
      sync.sync();
      renderUploads();
      const sec = sectionOf(data.item);
      toast(sec === state.fileSection ? `Uploaded ${file.name}` : `Uploaded ${file.name} to ${SECTIONS.find(([k]) => k === sec)[1]} (Files → ${SECTIONS.find(([k]) => k === sec)[1]})`);
      if (state.route.tab === 'files') renderFiles();
    } else {
      u.error = xhr.status === 413 ? (data?.error || 'Too large for the server or its proxy (see README: Files)') : data?.error || `Upload failed (${xhr.status})`;
      renderUploads();
    }
  };
  xhr.onerror = () => { u.error = 'Upload failed: no connection to the server'; renderUploads(); };
  xhr.send(file);
}

// ---------- photos & videos ----------

const viewable = (f) => f.meta?.view !== false; // HEIC, MKV, SVG… can only be downloaded

function mediaTile(f, list, i) {
  const kind = kindOf(f);
  const thumb = !viewable(f)
    ? el('span', { class: 'media-icon' }, icon(ICON[kind]), el('span', { class: 'small', text: (f.meta?.ext || '').toUpperCase() }))
    : kind === 'image'
      ? el('img', { src: fileUrl(f.id), alt: '', loading: 'lazy', decoding: 'async' })
      : el('video', { src: `${fileUrl(f.id)}#t=0.5`, preload: 'metadata', muted: true, playsinline: true, tabindex: '-1' });
  if (thumb.tagName !== 'SPAN') thumb.addEventListener('error', () => thumb.replaceWith(el('span', { class: 'media-icon' }, icon(ICON[kind]))), { once: true });
  return el('div', { class: `media-tile kind-${kind}`, 'data-id': f.id },
    el('button', {
      class: 'media-open', type: 'button', title: f.title, 'aria-label': `${viewable(f) ? 'Open' : 'Download'} ${f.title}`,
      onclick: () => (viewable(f) ? openViewer(list.filter(viewable), f.id) : downloadFile(f)),
    }, thumb, kind === 'video' ? el('span', { class: 'media-badge' }, icon('play-solid')) : null),
    el('div', { class: 'media-caption' },
      el('span', { class: 'media-name', text: f.title }),
      el('button', { class: 'icon-btn media-more', type: 'button', title: 'More', 'aria-label': `More for ${f.title}`, onclick: () => fileMenu(f.id) }, icon('menu')),
    ),
  );
}

function downloadFile(f) {
  const a = el('a', { href: fileUrl(f.id, true), download: f.title });
  document.body.append(a);
  a.click();
  a.remove();
}

async function fileMenu(id) {
  const f = sync.get(id);
  if (!f) return;
  const act = await actionSheet(f.title, `${fileSize(f.meta?.size)} · ${ago(f.createdAt)}`, [
    { value: 'download', label: 'Download', icon: 'import' },
    { value: 'rename', label: 'Rename', icon: 'edit' },
    { value: 'move', label: 'Move to a folder…', icon: 'move' },
    { value: 'delete', label: 'Delete', icon: 'trash', danger: true },
  ]);
  if (act === 'download') downloadFile(f);
  else if (act === 'rename') renameFile(id);
  else if (act === 'move') moveItem(id);
  else if (act === 'delete') deleteFile(id);
}

// Full-screen viewer: previous / next (buttons, arrow keys, swipe), download, Esc to close.
const viewerState = { list: [], i: 0 };
let viewerDialog = null;

function openViewer(list, id) {
  viewerState.list = list.map((f) => f.id);
  viewerState.i = Math.max(0, viewerState.list.indexOf(id));
  if (!viewerDialog) {
    viewerDialog = el('dialog', { class: 'media-viewer', 'aria-label': 'Photo and video viewer' });
    viewerDialog.addEventListener('close', () => { viewerDialog.querySelector('video')?.pause(); fill(viewerDialog); });
    viewerDialog.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepViewer(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); stepViewer(1); }
    });
    let x0 = null;
    viewerDialog.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' && !e.target.closest('video')) x0 = e.clientX; });
    viewerDialog.addEventListener('pointerup', (e) => {
      if (x0 === null) return;
      const dx = e.clientX - x0;
      x0 = null;
      if (Math.abs(dx) > 60) stepViewer(dx < 0 ? 1 : -1);
    });
    document.body.append(viewerDialog);
  }
  drawViewer();
  if (!viewerDialog.open) viewerDialog.showModal();
}

function stepViewer(d) {
  const n = viewerState.list.length;
  if (n < 2) return;
  viewerState.i = (viewerState.i + d + n) % n;
  drawViewer();
}

function drawViewer() {
  viewerDialog.querySelector('video')?.pause();
  const f = sync.get(viewerState.list[viewerState.i]);
  if (!f) return viewerDialog.close();
  const n = viewerState.list.length;
  const media = kindOf(f) === 'video'
    ? el('video', { src: fileUrl(f.id), controls: true, autoplay: true, playsinline: true, preload: 'metadata' })
    : el('img', { src: fileUrl(f.id), alt: f.title, decoding: 'async' });
  media.addEventListener('error', () => toast(navigator.onLine ? 'This file cannot be shown here. Download it instead.' : 'You are offline: files need the server.'), { once: true });
  fill(viewerDialog,
    el('div', { class: 'mv-bar' },
      el('span', { class: 'mv-name', text: f.title }),
      el('span', { class: 'mv-n', text: n > 1 ? `${viewerState.i + 1} / ${n}` : '' }),
      el('a', { class: 'icon-btn', href: fileUrl(f.id, true), download: f.title, title: 'Download', 'aria-label': `Download ${f.title}` }, icon('import')),
      el('button', { class: 'icon-btn', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => viewerDialog.close() }, icon('close')),
    ),
    el('div', { class: 'mv-stage' },
      n > 1 ? el('button', { class: 'icon-btn mv-prev', type: 'button', title: 'Previous (←)', 'aria-label': 'Previous', onclick: () => stepViewer(-1) }, icon('back')) : null,
      media,
      n > 1 ? el('button', { class: 'icon-btn mv-next', type: 'button', title: 'Next (→)', 'aria-label': 'Next', onclick: () => stepViewer(1) }, icon('chev-right')) : null,
    ),
  );
  // Load the next picture early so stepping feels instant.
  const nxt = sync.get(viewerState.list[(viewerState.i + 1) % n]);
  if (nxt && kindOf(nxt) === 'image') new Image().src = fileUrl(nxt.id);
}

// Show which track is playing.
playerEvents.addEventListener('track', () => { if (state.route.tab === 'files') renderFileItems(); });

// Drop files anywhere on the Files page.
document.addEventListener('dragover', (e) => {
  if (state.route.tab !== 'files' || !e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  $('#detail').classList.add('drop-files');
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) $('#detail')?.classList.remove('drop-files');
});
document.addEventListener('drop', (e) => {
  $('#detail')?.classList.remove('drop-files');
  if (state.route.tab !== 'files' || !e.dataTransfer?.files?.length) return;
  e.preventDefault();
  uploadFiles([...e.dataTransfer.files]);
});
