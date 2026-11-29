// Files page in three sections: Audio (track list + the player), Documents (PDFs and everything else)
// and Photos & videos (a grid with a full-screen viewer). Upload by button or drop, folders, search,
// download, rename, move, delete.
// The bytes stay on the server (/api/files/<id>); only the list syncs and works offline.
import { searchBox } from './app.js';
import { newId, state, sync } from './core.js';
import { folderMenu, moveItem, newFolder } from './folders.js';
import { enqueue, isPlaying, nowPlaying, playerEvents, playList, togglePlay } from './player.js';
import { bottomOrder } from './reorder.js';
import { thumbFromFile, thumbImage, thumbVideo } from './thumbs.js';
import { dataTable, shortDate, sorted, viewBar, viewOf } from './views.js';
import { devlog, mb, secs } from './devlog.js';
import { ancestors, byPosition, foldersIn, inFolder, liveFilter, openSet, parentId, pathLabel, pathOrNone, setOpen } from './tree.js';
import { $, actionSheet, ago, askName, confirmDialog, el, fill, icon, listHeader, matches, toast, withStyle } from './ui.js';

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
  const where = liveFilter(state.fileFolder || '', 'files');
  state.fileFolder = where === 'all' ? '' : where; // a folder deleted meanwhile: back to the top
  const picker = el('input', { type: 'file', multiple: true, hidden: true, id: 'filePicker', onchange: (e) => { uploadFiles([...e.target.files]); e.target.value = ''; } });
  // A whole folder with its sub-folders (the browser lets you pick one folder at a time; drop several at once).
  const folderPicker = el('input', { type: 'file', multiple: true, hidden: true, id: 'folderPicker', onchange: (e) => {
    uploadFiles([...e.target.files].map((file) => ({ file, dirs: (file.webkitRelativePath || '').split('/').slice(0, -1) })));
    e.target.value = '';
  } });
  folderPicker.webkitdirectory = true;
  const canPickFolder = 'webkitdirectory' in folderPicker && !/iPhone|iPad|iPod/.test(navigator.userAgent);
  const counts = { audio: 0, docs: 0, media: 0 };
  for (const f of sync.list('file')) if (under(f, state.fileFolder)) counts[sectionOf(f)]++; // here and in the folders inside
  const tabs = el('div', { class: 'file-tabs', role: 'tablist', 'aria-label': 'Kind of file' },
    SECTIONS.map(([k, label, ic]) => el('a', {
      role: 'tab', href: `#/files/${k}`,
      class: `file-tab${state.fileSection === k ? ' on' : ''}`,
      'aria-selected': String(state.fileSection === k),
      onclick: () => { state.query.files = ''; },
    }, icon(ic), el('span', { text: label }), el('span', { class: 'file-tab-n', text: String(counts[k]) }))));
  const into = state.fileFolder;
  fill($('#detail'),
    el('div', { class: 'links-page files-page' },
      listHeader(SECTIONS.find(([k]) => k === state.fileSection)[1], el('div', { class: 'head-actions' },
        canPickFolder ? el('button', { class: 'btn small', type: 'button', title: 'Upload a folder with everything in it', onclick: () => $('#folderPicker').click() }, icon('folder-plus'), 'Upload folder') : null,
        el('button', { class: 'btn primary small', type: 'button', onclick: () => $('#filePicker').click() }, icon('upload'), 'Upload'))),
      picker,
      folderPicker,
      el('p', { class: 'muted small files-hint' },
        `PDFs, audio, video, pictures or any other file, up to ${maxMb} MB each. Drop files or folders (several at once) anywhere on this page; folders keep their sub-folders. `,
        `New files go to ${into ? `“${sync.get(into)?.title || 'Untitled'}”` : 'no folder'} (the folder you are in). Videos are kept on your server only, not copied to Google Drive.`),
      el('div', { id: 'uploadList', class: 'upload-list' }),
      tabs,
      el('div', { id: 'fileCrumbsSlot' }),
      el('div', { class: 'links-tools' }, searchBox('files', { audio: 'Search audio', docs: 'Search documents', media: 'Search photos and videos' }[state.fileSection]), el('div', { id: 'viewSlot' })),
      el('div', { id: 'fileItems', class: 'file-list' }),
    ),
  );
  renderUploads();
  renderFileItems();
}

// List / Grid / Table and the order, chosen per section (views.js).
const fileViews = (section) => ({
  views: [['list', 'List', 'list'], ['grid', 'Grid', 'grid'], ['table', 'Table', 'table']],
  sorts: {
    name: { label: 'Name', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (f) => f.title },
    date: { label: 'Added', desc: 'newest first', asc: 'oldest first', first: 'desc', get: (f) => f.createdAt },
    size: { label: 'Size', desc: 'largest first', asc: 'smallest first', first: 'desc', get: (f) => f.meta?.size || 0 },
    kind: { label: 'Type', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (f) => (f.meta?.ext || kindOf(f)).toUpperCase() },
    folder: { label: 'Folder', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (f) => pathLabel(f) },
  },
  view: section === 'media' ? 'grid' : 'list',
  sort: section === 'audio' ? 'name' : 'date',
});

// Files are browsed like folders on a computer: where you are (state.fileFolder: '' = the top) shows
// its folders first, then the files directly in it. Click a folder to go in; in the List view a folder
// can also be opened in place (▸). Search looks through all folders. Each section shows the folders
// that hold its kind of file, and empty folders (so a new folder never seems to vanish).
const filesOf = (section) => sync.list('file').filter((f) => sectionOf(f) === section);
const under = (f, fid) => !fid || inFolder(f, fid); // in folder fid or any folder inside it ('' = everywhere)
const childFolders = (pid) => foldersIn('files').filter((x) => parentId(x) === pid).sort(byPosition);

function folderStats(fid, sectionFiles) {
  const n = sectionFiles.filter((f) => inFolder(f, fid)).length;
  const any = n || sync.list('file').some((f) => inFolder(f, fid));
  return { n, show: n > 0 || !any };
}

export function enterFolder(id) {
  state.fileFolder = id || '';
  state.fileOpen = null;
  state.query.files = '';
  renderFiles();
  window.scrollTo?.(0, 0);
}

// Files › Trip 2026 › Day 1, with New folder and the current folder's options.
function crumbs() {
  const here = state.fileFolder ? sync.get(state.fileFolder) : null;
  const path = here ? [...ancestors(here), here] : [];
  return el('nav', { class: 'file-crumbs', 'aria-label': 'Folder' },
    here ? el('button', { class: 'icon-btn', type: 'button', title: 'Up one folder', 'aria-label': 'Up one folder', onclick: () => enterFolder(parentId(here)) }, icon('back')) : null,
    el('button', { class: `crumb${here ? '' : ' current'}`, type: 'button', onclick: () => enterFolder('') }, icon('home'), 'Files'),
    ...path.flatMap((f, i) => [
      el('span', { class: 'crumb-sep', 'aria-hidden': 'true', text: '›' }),
      el('button', { class: `crumb${i === path.length - 1 ? ' current' : ''}`, type: 'button', 'aria-current': i === path.length - 1 ? 'location' : null, onclick: () => enterFolder(f.id) }, f.title || 'Untitled'),
    ]),
    el('button', { class: 'icon-btn', type: 'button', title: 'New folder here', 'aria-label': 'New folder here', onclick: async () => { if (await newFolder(state.fileFolder || '', 'files')) renderFiles(); } }, icon('folder-plus')),
    here ? el('button', { class: 'icon-btn', type: 'button', title: 'Folder options', 'aria-label': `Options for folder ${here.title}`, onclick: () => folderMenu(here.id) }, icon('menu')) : null);
}

const countText = (n) => `${n} ${n === 1 ? 'file' : 'files'}`;

function folderRow(f, depth, stats, draw) {
  const open = openSet.has(f.id);
  return withStyle(el('div', { class: 'file-row folder-row', 'data-id': f.id },
    el('button', { class: 'tree-chev', type: 'button', 'aria-expanded': String(open), 'aria-label': `${open ? 'Close' : 'Open'} ${f.title} here`, title: open ? 'Close' : 'Show what is inside here', onclick: () => { setOpen(f.id, !open); draw(); } }, icon(open ? 'chev-down' : 'chev-right')),
    el('span', { class: 'file-icon kind-folder' }, icon(open ? 'folder-open' : 'folder')),
    el('div', { class: 'file-main' },
      el('button', { class: 'file-name', type: 'button', title: `Go into ${f.title}`, onclick: () => enterFolder(f.id) }, f.title || 'Untitled'),
      el('span', { class: 'file-meta', text: stats.n ? countText(stats.n) : 'Empty' })),
    el('div', { class: 'file-actions' },
      el('button', { class: 'icon-btn', type: 'button', title: 'Folder options', 'aria-label': `Options for folder ${f.title}`, onclick: () => folderMenu(f.id) }, icon('menu')))), { '--depth': depth });
}

function folderTile(f, stats) {
  return el('div', { class: 'media-tile folder-tile', 'data-id': f.id },
    el('button', { class: 'media-open', type: 'button', title: f.title, 'aria-label': `Open folder ${f.title}`, onclick: () => enterFolder(f.id) },
      el('span', { class: 'media-icon kind-folder' }, icon('folder'), el('span', { class: 'small', text: stats.n ? countText(stats.n) : 'Empty' }))),
    el('div', { class: 'media-caption' },
      el('span', { class: 'media-name', text: f.title || 'Untitled' }),
      el('button', { class: 'icon-btn media-more', type: 'button', title: 'Folder options', 'aria-label': `Options for folder ${f.title}`, onclick: () => folderMenu(f.id) }, icon('menu'))));
}

export function renderFileItems() {
  const box = $('#fileItems');
  if (!box) return;
  const q = (state.query.files || '').trim().toLowerCase();
  const section = state.fileSection;
  const page = `files.${section}`;
  const cfg = fileViews(section);
  const { view } = viewOf(page, cfg);
  const here = state.fileFolder || '';
  fill($('#viewSlot'), viewBar(page, cfg, renderFileItems));
  fill($('#fileCrumbsSlot'), crumbs());
  const all = filesOf(section);
  // Searching looks everywhere (inside the folder you are in, and its folders); otherwise: this folder only.
  const files = sorted(q ? all.filter((f) => under(f, here) && matches(q, f.title)) : all.filter((f) => parentId(f) === here), page, cfg);
  const folders = q ? [] : childFolders(here).map((f) => ({ f, stats: folderStats(f.id, all) })).filter((x) => x.stats.show);
  box.className = { list: 'file-list', grid: 'media-grid', table: 'file-table' }[view];
  if (!files.length && !folders.length) {
    const none = { audio: 'No audio yet. Upload music, recordings or podcasts.', docs: 'No documents yet. Upload PDFs or any other files.', media: 'No photos or videos yet. Upload some, or drop them here.' }[section];
    fill(box, el('p', { class: 'empty', text: q ? 'Nothing matches.' : here ? 'This folder is empty. Upload files or drop them here.' : all.length ? 'Nothing here.' : none }));
    return;
  }
  // Play all / Shuffle: the tracks here and in the folders inside, folder by folder, in the chosen order.
  const deep = q ? files : sorted(all.filter((f) => under(f, here)), page, cfg).sort((a, b) => pathLabel(a).localeCompare(pathLabel(b), undefined, { numeric: true }));
  const tracks = deep.filter(isTrack).map((f) => f.id);
  const inside = !q && tracks.some((id) => parentId(sync.get(id)) !== here);
  const bar = tracks.length
    ? el('div', { class: 'audio-actions' },
        el('button', { class: 'btn small', type: 'button', onclick: () => playList(tracks, 0, { shuffle: false }) }, icon('play-solid'), 'Play all'),
        el('button', { class: 'btn small', type: 'button', onclick: () => playList(tracks, 0, { shuffle: true }) }, icon('shuffle'), 'Shuffle'),
        el('span', { class: 'muted small', text: `${tracks.length} track${tracks.length === 1 ? '' : 's'}${inside ? ', with the folders inside' : q ? ' found' : ''}` }))
    : null;
  if (view === 'grid') {
    return fill(box, bar, ...folders.map(({ f, stats }) => folderTile(f, stats)), ...files.map((f) => mediaTile(f, files, tracks)));
  }
  if (view === 'table') {
    const playing = (f) => nowPlaying() === f.id && isPlaying();
    const rows = [...folders.map(({ f, stats }) => ({ ...f, stats })), ...files];
    const isFolder = (x) => x.type === 'folder';
    return fill(box, bar, dataTable(page, cfg, rows, [
      { key: 'name', label: 'Name', cls: 'col-name', cell: (x) => (isFolder(x)
        ? el('span', { class: 'cell-name' }, el('span', { class: 'file-icon small kind-folder' }, icon('folder')), el('button', { class: 'file-name', type: 'button', title: `Go into ${x.title}`, onclick: () => enterFolder(x.id) }, x.title || 'Untitled'))
        : el('span', { class: 'cell-name' }, el('span', { class: `file-icon small kind-${kindOf(x)}` }, icon(ICON[kindOf(x)])), fileName(x, files, tracks, 'viewer'))) },
      { key: 'kind', label: 'Type', cls: 'col-opt', cell: (x) => (isFolder(x) ? 'Folder' : (x.meta?.ext || kindOf(x)).toUpperCase()) },
      { key: 'size', label: 'Size', cls: 'col-num', cell: (x) => (isFolder(x) ? (x.stats.n ? countText(x.stats.n) : 'Empty') : fileSize(x.meta?.size)) },
      { key: 'folder', label: 'Folder', cls: 'col-opt', cell: (x) => pathLabel(x) || '—' },
      { key: 'date', label: 'Added', cls: 'col-date', cell: (x) => shortDate(x.createdAt) },
    ], renderFileItems, {
      rowAttrs: (x) => ({ class: isFolder(x) ? 'folder-row' : nowPlaying() === x.id ? 'now-playing' : '' }),
      actions: (x) => (isFolder(x)
        ? el('span', { class: 'row-btns' }, el('button', { class: 'icon-btn', type: 'button', title: 'Folder options', 'aria-label': `Options for folder ${x.title}`, onclick: () => folderMenu(x.id) }, icon('menu')))
        : el('span', { class: 'row-btns' },
          isTrack(x) ? el('button', { class: 'icon-btn', type: 'button', title: playing(x) ? 'Pause' : 'Play', 'aria-label': `${playing(x) ? 'Pause' : 'Play'} ${x.title}`, onclick: () => playTrack(x.id, tracks) }, icon(playing(x) ? 'pause' : 'play-solid')) : null,
          el('a', { class: 'icon-btn', href: fileUrl(x.id, true), download: x.title, title: 'Download', 'aria-label': `Download ${x.title}` }, icon('import')),
          el('button', { class: 'icon-btn', type: 'button', title: 'More', 'aria-label': `More for ${x.title}`, onclick: () => fileMenu(x.id) }, icon('menu')))),
    }));
  }
  // List: folders (each can be opened in place, with what is inside it indented), then the files.
  const out = [];
  const addLevel = (levelFolders, levelFiles, depth) => {
    for (const { f, stats } of levelFolders) {
      out.push(folderRow(f, depth, stats, renderFileItems));
      if (!openSet.has(f.id)) continue;
      const kids = childFolders(f.id).map((x) => ({ f: x, stats: folderStats(x.id, all) })).filter((x) => x.stats.show);
      const kidFiles = sorted(all.filter((x) => parentId(x) === f.id), page, cfg);
      if (!kids.length && !kidFiles.length) out.push(withStyle(el('p', { class: 'muted small folder-empty', text: 'Empty' }), { '--depth': depth + 1 }));
      addLevel(kids, kidFiles, depth + 1);
    }
    for (const x of levelFiles) out.push(withStyle(fileRow(x, tracks, levelFiles), { '--depth': depth }));
  };
  addLevel(folders, files, 0);
  fill(box, bar, ...out);
}

// The name of a file as something to click: play (audio), open (PDF), show (picture/video: inside the
// row in the list, in the full-screen viewer in the table), or download.
function fileName(f, shown, tracks, mode = 'row') {
  const kind = kindOf(f);
  const open = state.fileOpen === f.id;
  const playable = (kind === 'video' || kind === 'image') && f.meta?.view !== false; // e.g. SVG, HEIC, MKV: download only
  if (isTrack(f)) {
    const playing = nowPlaying() === f.id && isPlaying();
    return el('button', { class: 'file-name', type: 'button', title: playing ? 'Pause' : 'Play', onclick: () => playTrack(f.id, tracks) }, f.title);
  }
  if (kind === 'pdf' && f.meta?.view !== false) return el('a', { class: 'file-name', href: fileUrl(f.id), target: '_blank', rel: 'noopener', title: 'Open in a new tab' }, f.title);
  if (playable && mode === 'viewer') return el('button', { class: 'file-name', type: 'button', title: kind === 'image' ? 'Show' : 'Play', onclick: () => openViewer(shown.filter((x) => viewable(x) && ['image', 'video'].includes(kindOf(x))), f.id) }, f.title);
  if (playable) return el('button', { class: 'file-name', type: 'button', 'aria-expanded': String(open), title: open ? 'Close' : kind === 'image' ? 'Show' : 'Play', onclick: () => toggleOpen(f.id) }, f.title);
  return el('a', { class: 'file-name', href: fileUrl(f.id, true), download: f.title, title: 'Download' }, f.title);
}

const isTrack = (f) => kindOf(f) === 'audio' && f.meta?.view !== false;

function playTrack(id, tracks) {
  if (nowPlaying() === id) return togglePlay();
  playList(tracks, tracks.indexOf(id));
}

function fileRow(f, tracks, shown) {
  const kind = kindOf(f);
  const open = state.fileOpen === f.id;
  const track = isTrack(f);
  const current = nowPlaying() === f.id;
  const playing = current && isPlaying();
  const playable = (kind === 'video' || kind === 'image') && f.meta?.view !== false; // e.g. SVG, HEIC, MKV: download only
  const name = fileName(f, shown, tracks);
  return el('div', { class: `file-row${open ? ' open' : ''}${current ? ' now-playing' : ''}`, 'data-id': f.id },
    el('span', { class: `file-icon kind-${kind}` }, icon(ICON[kind])),
    el('div', { class: 'file-main' },
      name,
      el('span', { class: 'file-meta' }, `${fileSize(f.meta?.size)} · ${ago(f.createdAt)}`, kind === 'video' ? ' · server only' : '', ' ', (state.query.files || '').trim() ? pathOrNone(f) : null), // the folder only in search results (otherwise you are in it)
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
  const usedIn = notesUsing(id);
  const used = usedIn.length ? ` It is shown in ${usedIn.length === 1 ? `"${usedIn[0]}"` : `${usedIn.length} notes`}; there it will say "File not found".` : '';
  if (!(await confirmDialog('Delete this file?', `"${f.title}" will be deleted on all your devices.${used} You can restore it from ⋯ Settings → Tools → Trash for 30 days.`))) return;
  await sync.remove(id);
  if (state.fileOpen === id) state.fileOpen = null;
  renderFileItems();
  toast('Deleted');
}

// Titles of the notes and journal days that show this file.
export function notesUsing(id) {
  const ref = `/api/files/${id}`;
  return [...sync.list('note'), ...sync.list('journal')].filter((n) => n.body?.includes(ref)).map((n) => (n.type === 'journal' ? n.day : n.title || 'Untitled'));
}

// ---------- uploading ----------
// Files, a picked folder, or several folders dropped at once. Folders keep their structure: matching
// folders are made (or reused) inside the folder picked on the page. Three files go up at a time.

const PARALLEL = 3;
const JUNK = /^(\.ds_store|thumbs\.db|desktop\.ini|\.localized)$|^\._/i;
const queue = []; // keys of uploads waiting their turn
const batch = { total: 0, done: 0, failed: 0, folders: 0 };
let active = 0;

function renderUploads() {
  const box = $('#uploadList');
  if (!box) return;
  const rows = [...uploads.entries()].filter(([, u]) => u.state !== 'waiting');
  const waiting = queue.length;
  const summary = batch.total > 1
    ? el('div', { class: 'upload-summary' },
        el('span', { text: `Uploading ${batch.done} of ${batch.total} done${batch.failed ? ` · ${batch.failed} failed` : ''}${waiting ? ` · ${waiting} waiting` : ''}` }),
        el('progress', { max: batch.total, value: batch.done + batch.failed, 'aria-label': 'Upload progress' }),
        el('button', { class: 'linkish', type: 'button', text: active || waiting ? 'Cancel all' : 'Dismiss', onclick: cancelAll }))
    : null;
  fill(box, summary, ...rows.map(([key, u]) => {
    const pct = u.size ? Math.floor((u.loaded / u.size) * 100) : 0;
    return el('div', { class: `upload-row${u.error ? ' failed' : ''}` },
      el('span', { class: 'upload-name', text: u.path ? `${u.path} / ${u.name}` : u.name, title: u.name }),
      u.error
        ? el('span', { class: 'error small', text: u.error })
        : el('progress', { max: 100, value: pct, 'aria-label': `Uploading ${u.name}` }),
      el('span', { class: 'muted small', text: u.error ? '' : `${pct}%` }),
      el('button', { class: 'icon-btn', type: 'button', title: u.error ? 'Dismiss' : 'Cancel', 'aria-label': `${u.error ? 'Dismiss' : 'Cancel'} ${u.name}`, onclick: () => { u.xhr?.abort(); uploads.delete(key); renderUploads(); } }, icon('close')),
    );
  }));
}

function cancelAll() {
  for (const key of queue.splice(0)) uploads.delete(key);
  for (const [key, u] of uploads) { u.xhr?.abort(); uploads.delete(key); }
  Object.assign(batch, { total: 0, done: 0, failed: 0, folders: 0 });
  renderUploads();
}

// Find (or make) each folder of the upload inside `base`. Returns path ("A/B") -> folder id.
async function makeFolders(paths, base) {
  const ids = new Map([['', base]]);
  for (const path of [...paths].sort((a, b) => a.split('/').length - b.split('/').length)) {
    const names = path.split('/');
    let parent = base;
    let key = '';
    for (const name of names) {
      key = key ? `${key}/${name}` : name;
      if (ids.has(key)) { parent = ids.get(key); continue; }
      const same = foldersIn('files').find((f) => parentId(f) === parent && f.title.trim().toLowerCase() === name.trim().toLowerCase());
      if (same) parent = same.id;
      else {
        const order = bottomOrder(parent, null, 'files');
        parent = (await sync.save({ type: 'folder', title: name.slice(0, 300), parent, meta: { space: 'files', ...(order !== null ? { order } : {}) } })).id;
        batch.folders++;
      }
      ids.set(key, parent);
    }
  }
  return ids;
}

// entries: [{ file, dirs: ['Music', 'Album'] }]
export async function uploadFiles(entries) {
  entries = entries.map((e) => (e instanceof File ? { file: e, dirs: [] } : e)).filter((e) => !JUNK.test(e.file.name));
  if (!entries.length) return;
  if (!navigator.onLine) return toast('You are offline: uploading needs the server.');
  const base = state.fileFolder || '';
  const folders = await makeFolders(new Set(entries.map((e) => e.dirs.join('/')).filter(Boolean)), base);
  if (!active && !queue.length) Object.assign(batch, { total: 0, done: 0, failed: 0, folders: batch.folders });
  for (const { file, dirs } of entries) {
    const key = newId();
    const path = dirs.join('/');
    const u = { name: file.name, path, size: file.size, loaded: 0, xhr: null, error: '', state: 'waiting', file, parent: folders.get(path) ?? base };
    uploads.set(key, u);
    batch.total++;
    if (file.size > maxMb * 1048576) fail(u, `Larger than ${maxMb} MB`);
    else if (!file.size) fail(u, 'The file is empty');
    else queue.push(key);
  }
  pump();
  renderUploads();
  if (folders.size > 1 && state.route.tab === 'files') renderFiles();
}

function fail(u, msg) {
  u.error = msg;
  u.state = 'failed';
  batch.failed++;
}

function pump() {
  while (active < PARALLEL && queue.length) {
    const key = queue.shift();
    const u = uploads.get(key);
    if (!u) continue;
    active++;
    send(key, u).finally(() => {
      active--;
      pump();
      if (!active && !queue.length) finished();
    });
  }
}

function finished() {
  if (batch.total > 1) {
    const ok = batch.done;
    toast(`Uploaded ${ok} file${ok === 1 ? '' : 's'}${batch.folders ? `, ${batch.folders} new folder${batch.folders === 1 ? '' : 's'}` : ''}${batch.failed ? `; ${batch.failed} failed (see the list)` : ''}`);
  }
  if (!batch.failed) Object.assign(batch, { total: 0, done: 0, failed: 0, folders: 0 });
  else batch.folders = 0;
  renderUploads();
  if (state.route.tab === 'files') renderFiles();
}

// Files up to PART go up in one request; bigger ones in parts of PART, because Cloudflare (free plan)
// refuses any request over 100 MB. A part that fails (dropped connection, proxy timeout) is tried again
// up to 5 times, after asking the server how far it got; going offline waits for the connection.
const PART = 48 * 1048576;
const RETRY_WAIT = [2, 5, 10, 20, 30]; // seconds before try 2…6 of a part

// One request with the file (or a part of it). Resolves { status, data } (status 0 = no answer);
// rejects only when cancelled.
function sendBody(url, body, { onProgress, onSent, setXhr }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    setXhr(xhr);
    xhr.open('PUT', url);
    xhr.setRequestHeader('X-Notes-App', '1');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.upload.onload = onSent;
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON (a proxy's error page) */ }
      resolve({ status: xhr.status, data });
    };
    xhr.onerror = () => resolve({ status: 0, data: null });
    xhr.onabort = () => reject(Object.assign(new Error('Cancelled'), { aborted: true }));
    xhr.send(body);
  });
}

const failText = (status, data) => (status === 413 ? (data?.error || 'Too large for the server or its proxy (see docs/troubleshooting.md, or ⋯ Settings → Tools → Logs)') : data?.error || (status ? `Upload failed (${status})` : 'Upload failed: no connection to the server'));

// One file to the server. Resolves with the new file item (already on this device); rejects with an Error
// whose message can be shown (err.aborted when cancelled). Used by the Files page and by notes (attach.js).
// onXhr gets an object whose abort() cancels the upload (all parts).
export async function putFile(file, parent = '', onProgress = null, onXhr = null) {
  if (file.size > maxMb * 1048576) throw new Error(`Larger than ${maxMb} MB`);
  if (!file.size) throw new Error('The file is empty');
  const id = newId();
  const of = file.size > PART ? Math.ceil(file.size / PART) : 1;
  let current = null;
  let cancelled = false;
  let wake = null; // ends a wait between tries early (cancel)
  onXhr?.({ abort() { cancelled = true; current?.abort(); wake?.(); } });
  const stopIfCancelled = () => { if (cancelled) throw Object.assign(new Error('Cancelled'), { aborted: true }); };

  // The log (⋯ Settings → Tools → Logs): big uploads from start to end, a stall (no progress for 30 s), a long wait for the
  // server's answer after a request was all sent (a proxy holding it), tries again, and every failure.
  const big = file.size >= 10 * 1048576;
  const t0 = Date.now();
  let done = 0; // bytes of the parts that arrived
  let loaded = 0; // bytes sent so far, in all
  let lastMove = t0;
  let sentAt = 0;
  let stalled = false;
  let waited = false;
  const pct = () => Math.floor((loaded / file.size) * 100);
  if (big) devlog('info', `Upload started: ${file.name} (${mb(file.size)}${of > 1 ? `, in ${of} parts of ${mb(PART)}` : ''})`);
  const watch = setInterval(() => {
    const now = Date.now();
    if (!sentAt && !stalled && now - lastMove >= 30_000) {
      stalled = true;
      devlog('warn', `Upload of ${file.name} has not moved for ${secs(now - lastMove)}, at ${pct()} % (${mb(loaded)} of ${mb(file.size)})${navigator.onLine ? '' : '; this device is offline'}`);
    }
    if (sentAt && !waited && now - sentAt >= 30_000) {
      waited = true;
      devlog('warn', `Upload of ${file.name}: ${of > 1 ? 'a part' : 'everything'} was sent ${secs(now - sentAt)} ago, still waiting for the server's answer (a proxy may be holding it before passing it on)`);
    }
  }, 5000);
  const hooks = {
    onProgress: (n) => {
      loaded = done + n;
      lastMove = Date.now();
      if (stalled) { stalled = false; devlog('info', `Upload of ${file.name} is moving again, at ${pct()} %`); }
      onProgress?.(loaded);
    },
    onSent: () => { sentAt = Date.now(); waited = false; },
    setXhr: (x) => { current = x; sentAt = 0; },
  };
  const fail = (status, data) => {
    const msg = failText(status, data);
    const hint = status === 0 ? ' — the connection closed before the server answered (network dropped, or a proxy closed it)'
      : status === 413 ? ' — the server or its proxy refused the size (Nginx Proxy Manager: client_max_body_size; Cloudflare refuses over 100 MB)'
        : status === 502 || status === 504 ? ' — the proxy got no answer from the app in time (proxy timeout, or the app restarted)'
          : '';
    devlog('error', `Upload of ${file.name} (${mb(file.size)}) failed at ${pct()} % after ${secs(Date.now() - t0)}: ${msg}${status ? ` (HTTP ${status})` : ''}${hint}`);
    return new Error(msg);
  };
  const finish = async (item) => {
    await sync.storeServer(item);
    sync.emit('change', { ids: [item.id], remote: true });
    sync.schedulePush(500);
    const { kind, view } = item.meta || {};
    if (view && (kind === 'image' || kind === 'video')) thumbFromFile(item.id, file, kind); // in the background
    if (big) devlog('info', `Uploaded ${file.name} (${mb(file.size)}) in ${secs(Date.now() - t0)}${of > 1 ? ` (${of} parts)` : ''}`);
    return item;
  };
  const q = `name=${encodeURIComponent(file.name)}&parent=${encodeURIComponent(parent)}`;

  try {
    if (of === 1) {
      const { status, data } = await sendBody(`/api/files/${id}?${q}`, file, hooks);
      if (status === 200 && data?.item) return await finish(data.item);
      throw fail(status, data);
    }
    let n = 0;
    let tries = 0;
    while (n < of) {
      stopIfCancelled();
      const body = file.slice(n * PART, Math.min(file.size, (n + 1) * PART));
      const { status, data } = await sendBody(`/api/files/${id}/part?n=${n}&of=${of}&size=${file.size}&${q}`, body, hooks);
      if (status === 200 && data?.item) return await finish(data.item);
      if (status === 200 && Number.isInteger(data?.next)) {
        n = data.next;
        done = data.bytes ?? n * PART;
        loaded = done;
        tries = 0;
        continue;
      }
      // Worth another try: no answer, a proxy error, or "send part N first" (409).
      const retry = status === 0 || status === 409 || status === 408 || status === 429 || status >= 500;
      if (!retry || tries >= RETRY_WAIT.length) throw fail(status, data);
      const wait = RETRY_WAIT[tries++];
      devlog('warn', `Upload of ${file.name}: part ${n + 1} of ${of} did not get through (${status ? `HTTP ${status}` : 'no answer'}${data?.error ? `: ${data.error}` : ''}); trying again in ${wait} s (try ${tries + 1} of ${RETRY_WAIT.length + 1})`);
      await new Promise((resolve) => {
        const t = setTimeout(resolve, wait * 1000);
        wake = () => { clearTimeout(t); resolve(); };
      });
      wake = null;
      stopIfCancelled();
      if (!navigator.onLine) { // wait for the connection (or a cancel)
        devlog('info', `Upload of ${file.name}: waiting for the connection to come back`);
        await new Promise((resolve) => {
          const on = () => { window.removeEventListener('online', on); resolve(); };
          window.addEventListener('online', on);
          wake = on;
        });
        wake = null;
        stopIfCancelled();
      }
      // Where should it carry on? The part may have arrived even though its answer was lost.
      try {
        const r = await fetch(`/api/files/${encodeURIComponent(id)}/part`, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Notes-App': '1' } });
        const st = r.ok ? await r.json() : null;
        if (st?.done && st.item) return await finish(st.item);
        if (Number.isInteger(st?.next)) { n = st.next; done = st.bytes ?? n * PART; loaded = done; }
      } catch { /* no answer: try the same part again */ }
    }
    throw fail(0, null);
  } catch (err) {
    if (err.aborted) {
      devlog('info', `Upload of ${file.name} cancelled at ${pct()} %`);
      // The parts that already arrived are removed on the server now (else after a day).
      if (of > 1) fetch(`/api/files/${encodeURIComponent(id)}/part`, { method: 'DELETE', credentials: 'same-origin', headers: { 'X-Notes-App': '1' } }).catch(() => {});
    }
    throw err;
  } finally {
    clearInterval(watch);
  }
}

async function send(key, u) {
  u.state = 'sending';
  let last = 0;
  try {
    const item = await putFile(u.file, u.parent, (loaded) => {
      u.loaded = loaded;
      if (Date.now() - last > 250) { last = Date.now(); renderUploads(); }
    }, (xhr) => { u.xhr = xhr; });
    uploads.delete(key);
    batch.done++;
    if (batch.total <= 1) {
      const sec = sectionOf(item);
      const label = SECTIONS.find(([k]) => k === sec)[1];
      toast(sec === state.fileSection ? `Uploaded ${u.file.name}` : `Uploaded ${u.file.name} to ${label} (Files → ${label})`);
    }
  } catch (err) {
    if (err.aborted) return;
    fail(u, err.message);
  }
  renderUploads();
}

// Everything dropped: files, and folders read with all their sub-folders.
async function droppedEntries(roots, files) {
  if (!roots.length) return [...files].map((file) => ({ file, dirs: [] }));
  const out = [];
  const walk = async (entry, dirs) => {
    if (entry.isFile) {
      try { out.push({ file: await new Promise((res, rej) => entry.file(res, rej)), dirs }); } catch { /* unreadable: skip */ }
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const part = await new Promise((res, rej) => reader.readEntries(res, rej)).catch(() => []);
        if (!part.length) break; // readEntries gives at most ~100 at a time
        for (const e of part) await walk(e, [...dirs, entry.name]);
      }
    }
  };
  for (const r of roots) await walk(r, []);
  return out;
}

// ---------- photos & videos ----------

const viewable = (f) => f.meta?.view !== false; // HEIC, MKV, SVG… can only be downloaded

// A tile in the grid: a thumbnail for pictures and videos, a big icon for everything else.
function mediaTile(f, list, tracks = []) {
  const kind = kindOf(f);
  const media = kind === 'image' || kind === 'video';
  const failed = (node) => node.replaceWith(el('span', { class: 'media-icon' }, icon(ICON[kind])));
  const thumb = !viewable(f) || !media
    ? el('span', { class: `media-icon kind-${kind}` }, icon(ICON[kind]), el('span', { class: 'small', text: (f.meta?.ext || '').toUpperCase() }))
    : kind === 'image' ? thumbImage(f.id, '', failed) : thumbVideo(f.id, failed);
  const open = () => {
    if (isTrack(f)) return playTrack(f.id, tracks);
    if (media && viewable(f)) return openViewer(list.filter((x) => viewable(x) && ['image', 'video'].includes(kindOf(x))), f.id);
    if (kind === 'pdf' && viewable(f)) return window.open(fileUrl(f.id), '_blank', 'noopener');
    downloadFile(f);
  };
  const verb = isTrack(f) ? 'Play' : (media || kind === 'pdf') && viewable(f) ? 'Open' : 'Download';
  const playingNow = nowPlaying() === f.id && isPlaying();
  return el('div', { class: `media-tile kind-${kind}${nowPlaying() === f.id ? ' now-playing' : ''}`, 'data-id': f.id },
    el('button', { class: 'media-open', type: 'button', title: f.title, 'aria-label': `${verb} ${f.title}`, onclick: open },
      thumb, kind === 'video' || isTrack(f) ? el('span', { class: 'media-badge' }, icon(playingNow ? 'pause' : 'play-solid')) : null),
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

export function openViewer(list, id) {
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
document.addEventListener('drop', async (e) => {
  $('#detail')?.classList.remove('drop-files');
  if (state.route.tab !== 'files' || !e.dataTransfer?.files?.length) return;
  e.preventDefault();
  // The entries must be taken now: the drop data is gone after the first await.
  const roots = [...e.dataTransfer.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const files = [...e.dataTransfer.files];
  if (roots.some((r) => r.isDirectory)) toast('Reading the folders…');
  uploadFiles(await droppedEntries(roots, files));
});
