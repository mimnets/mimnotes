import { Sync, AuthError, api } from './sync.js';
import { renderMarkdown, youtubeId, youtubePlayer, linkCard } from './render.js';
import { VAULT_ID, createVault, unlockVault, encrypt, decrypt, generatePassphrase } from './vault.js';
import { parseFiles } from './import.js';
import { suggestTags, cleanTag } from './tags.js';
import { REPEATS, nextOccurrence, lastOccurrence } from './remind.js';
import { isBangla, toggleBangla, onBanglaChange } from './bangla.js';

const $ = (sel, root = document) => root.querySelector(sel);
const sync = new Sync();
const newId = () => crypto.randomUUID().replace(/-/g, '');

const state = {
  route: { tab: 'notes', id: null },
  query: { notes: '', journal: '', links: '', secrets: '' },
  linkFilter: 'all',
  linkFolder: 'all', // 'all', '' (not in a folder) or a folder id
  linkTag: '', // show only links with this tag
  currentFolder: localStorage.getItem('mimnotes.folder') || '', // where New puts notes
  notesView: localStorage.getItem('mimnotes.notesView') === 'recent' ? 'recent' : 'tree',
  editor: null, // { id, type, day, draft, dirty, mode }
  fullWindow: localStorage.getItem('mimnotes.fullWindow') === '1',
};

// ---------- small helpers ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'spellcheck' && typeof v === 'boolean') { node.spellcheck = v; continue; } // false must be kept
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'value') node.value = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

// Like node.replaceChildren(), but leaves out null / undefined / false instead of showing "null".
function fill(node, ...kids) {
  node.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const pad = (n) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const dayDate = (day) => new Date(`${day}T12:00:00`);
const longDay = (day) => dayDate(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = (day) => dayDate(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
const monthLabel = (day) => dayDate(day).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function ago(ts) {
  const s = (ts - Date.now()) / 1000;
  const abs = Math.abs(s);
  if (abs < 60) return 'just now';
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 7 * 86400) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function snippet(md, len = 110) {
  return (md || '')
    .replace(/^---[\s\S]*?\n---\n?/, '')
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[[ xX]\]/g, '')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, len);
}

const noteTitle = (n) => n.title?.trim() || 'Untitled';
const matches = (q, ...fields) => !q || fields.some((f) => (f || '').toLowerCase().includes(q));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Inline style attributes are blocked by the Content-Security-Policy; setting them from script is allowed.
function withStyle(node, props) {
  for (const [k, v] of Object.entries(props)) node.style.setProperty(k, v);
  return node;
}

// ---------- folders & sub-notes ----------
// One folder tree holds notes, links and secrets. Folders can hold folders, and a note can hold sub-notes.
// A secret's folder is kept inside its encrypted data. Items whose folder is gone (deleted on another device)
// or that point at each other in a loop are shown at the top level.

const byTitle = (a, b) => noteTitle(a).localeCompare(noteTitle(b), undefined, { numeric: true, sensitivity: 'base' });

function rawParent(item) {
  if (item.type === 'secret') return vault.plain.get(item.id)?.data?.folder || '';
  return item.parent || '';
}

// Only folders hold folders, links and secrets; notes hold folders' notes and sub-notes.
const validParent = (child, p) => !!p && (p.type === 'folder' || (p.type === 'note' && child.type === 'note'));

// The folders (and parent notes) above an item, outermost first. [] means top level.
function ancestors(item) {
  const out = [];
  const seen = new Set([item.id]);
  let child = item;
  let cur = sync.get(rawParent(item));
  while (cur && validParent(child, cur)) {
    if (seen.has(cur.id)) return [];
    seen.add(cur.id);
    out.unshift(cur);
    child = cur;
    cur = sync.get(cur.parent);
  }
  return out;
}

const parentId = (item) => ancestors(item).at(-1)?.id || '';
const pathLabel = (item) => ancestors(item).map(noteTitle).join(' / ');
// fid '' = not in a folder; otherwise the folder or any folder inside it.
const inFolder = (item, fid) => (fid === '' ? parentId(item) === '' : ancestors(item).some((a) => a.id === fid));

function buildTree() {
  const kids = new Map();
  const empty = () => ({ folders: [], notes: [], links: 0, secrets: 0 });
  const slot = (id) => kids.get(id) || kids.set(id, empty()).get(id);
  for (const f of sync.list('folder')) slot(parentId(f)).folders.push(f);
  for (const n of sync.list('note')) slot(parentId(n)).notes.push(n);
  for (const l of sync.list('link')) slot(parentId(l)).links++;
  if (vault.key) for (const s of sync.list('secret')) if (vault.plain.get(s.id)?.data) slot(parentId(s)).secrets++;
  for (const k of kids.values()) {
    k.folders.sort(byTitle);
    k.notes.sort(byTitle);
  }
  const get = (id) => kids.get(id) || empty();
  const count = (id) => {
    const k = get(id);
    return k.notes.length + k.links + k.secrets + k.folders.reduce((n, f) => n + count(f.id), 0)
      + k.notes.reduce((n, x) => n + count(x.id), 0);
  };
  return { get, count };
}

let openSet;
try { openSet = new Set(JSON.parse(localStorage.getItem('mimnotes.open') || '[]')); } catch { openSet = new Set(); }
function setOpen(id, on) {
  if (on) openSet.add(id);
  else openSet.delete(id);
  localStorage.setItem('mimnotes.open', JSON.stringify([...openSet].filter((x) => sync.get(x))));
}

// <option>s for a folder picker, indented to show the tree.
function folderOptions(selected, { all = false } = {}) {
  const tree = buildTree();
  const opts = [];
  if (all) opts.push(el('option', { value: 'all', text: 'All folders', selected: selected === 'all' }));
  opts.push(el('option', { value: '', text: all ? 'Not in a folder' : 'No folder', selected: selected === '' }));
  const walk = (pid, depth) => {
    for (const f of tree.get(pid).folders) {
      opts.push(el('option', { value: f.id, text: `${'   '.repeat(depth)}${noteTitle(f)}`, selected: selected === f.id }));
      walk(f.id, depth + 1);
    }
  };
  walk('', 0);
  return opts;
}

// A folder filter that points at a deleted folder goes back to "All".
const liveFilter = (v) => (v === 'all' || v === '' || sync.get(v)?.type === 'folder' ? v : 'all');

function askName(title, value = '', yesLabel = 'Save') {
  const d = $('#nameDialog');
  $('#nameTitle').textContent = title;
  $('#nameInput').value = value;
  $('#nameYes').textContent = yesLabel;
  d.returnValue = '';
  d.showModal();
  $('#nameInput').select();
  return new Promise((resolve) => d.addEventListener('close', () => {
    const v = $('#nameInput').value.trim().slice(0, 300);
    resolve(d.returnValue === 'yes' && v ? v : null);
  }, { once: true }));
}

// Enter in a dialog's text box would press its first button (Cancel): handle it here instead.
$('#nameInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  $('#nameDialog').close('yes');
});
$('#moveFilter').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (!e.target.value.trim()) return;
  const opts = [...document.querySelectorAll('#moveList .move-opt')];
  (opts[1] || opts[0])?.click(); // first match (the top level is always listed first)
});

// ---------- current folder: where new notes go ----------

function setCurrentFolder(id) {
  state.currentFolder = id || '';
  localStorage.setItem('mimnotes.folder', state.currentFolder);
}

const currentFolder = () => (sync.get(state.currentFolder)?.type === 'folder' ? state.currentFolder : '');

// Nearest folder above an item (a sub-note's folder is its parent note's folder).
const folderOf = (item) => [...ancestors(item)].reverse().find((a) => a.type === 'folder')?.id || '';

// With no folder selected, new notes go to "Inbox" (made the first time it is needed).
async function defaultFolder() {
  const inbox = sync.list('folder').find((f) => !parentId(f) && noteTitle(f).toLowerCase() === 'inbox');
  if (inbox) return inbox.id;
  return (await sync.save({ type: 'folder', title: 'Inbox', parent: '' })).id;
}

// "New": a note in the current folder, with that folder opened and selected.
async function newNoteHere(title = '') {
  const id = currentFolder() || (await defaultFolder());
  setCurrentFolder(id);
  const f = sync.get(id);
  for (const a of [...ancestors(f), f]) setOpen(a.id, true);
  state.notesView = 'tree';
  localStorage.setItem('mimnotes.notesView', 'tree');
  newNote(typeof title === 'string' ? title : '', id);
}

async function newFolder(parent = '') {
  const name = await askName(parent ? `New folder in "${noteTitle(sync.get(parent))}"` : 'New folder', '', 'Create');
  if (!name) return null;
  const f = await sync.save({ type: 'folder', title: name, parent });
  if (parent) setOpen(parent, true);
  setOpen(f.id, true);
  setCurrentFolder(f.id);
  toast('Folder created');
  return f;
}

async function renameFolder(id) {
  const f = sync.get(id);
  if (!f) return;
  const name = await askName('Rename folder', f.title, 'Rename');
  if (!name || name === f.title) return;
  await sync.save({ id, type: 'folder', title: name });
  render();
}

// Where can an item go? Folders (never into itself), and for notes also other notes, as a sub-note.
function pickDestination(item) {
  const d = $('#moveDialog');
  const filter = $('#moveFilter');
  const list = $('#moveList');
  const here = parentId(item);
  const isFolder = item.type === 'folder';
  const blocked = (x) => x.id === item.id || ancestors(x).some((a) => a.id === item.id);
  let chosen = null;
  $('#moveTitle').textContent = `Move "${item.type === 'secret' ? vault.plain.get(item.id)?.data?.name || 'secret' : item.type === 'link' ? item.title || item.url : noteTitle(item)}" to…`;
  const option = (id, label, sub, ic, depth = 0) =>
    withStyle(el('button', {
      class: `move-opt${id === here ? ' current' : ''}`,
      type: 'button',
      onclick: () => { chosen = id; d.close('pick'); },
    }, icon(ic), el('span', { class: 'move-name', text: label }), sub ? el('span', { class: 'move-sub', text: sub }) : null,
    id === here ? el('span', { class: 'move-sub', text: 'here now' }) : null), { '--depth': depth });

  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const out = [option('', 'Top level', '', 'home')];
    if (!q) {
      const tree = buildTree();
      const walk = (pid, depth) => {
        for (const f of tree.get(pid).folders) {
          if (blocked(f)) continue;
          out.push(option(f.id, noteTitle(f), '', 'folder', depth));
          walk(f.id, depth + 1);
        }
      };
      walk('', 0);
    } else {
      for (const f of sync.list('folder').filter((f) => !blocked(f) && matches(q, f.title)).sort(byTitle)) {
        out.push(option(f.id, noteTitle(f), pathLabel(f), 'folder'));
      }
      if (item.type === 'note') {
        const notes = sync.list('note').filter((n) => !blocked(n) && matches(q, n.title)).sort(byTitle).slice(0, 40);
        for (const n of notes) out.push(option(n.id, noteTitle(n), `sub-note${pathLabel(n) ? ` · ${pathLabel(n)}` : ''}`, 'note'));
      }
    }
    if (out.length === 1 && !q && !isFolder) out.push(el('p', { class: 'muted small', text: 'No folders yet. Create one from the Notes list.' }));
    fill(list, ...out);
  };
  filter.value = '';
  filter.placeholder = item.type === 'note' ? 'Find a folder, or a note to put it under' : 'Find a folder';
  filter.oninput = draw;
  draw();
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'pick' ? chosen : null), { once: true }));
}

async function moveItem(id) {
  const item = sync.get(id);
  if (!item) return;
  const dest = await pickDestination(item);
  if (dest === null || dest === parentId(item)) return;
  if (item.type === 'secret') {
    const p = vault.plain.get(id);
    if (!vault.key || !p?.data) return toast('Unlock Secrets first.');
    await sync.save({ id, type: 'secret', body: await encrypt(vault.key, { ...p.data, folder: dest }) });
  } else {
    await sync.save({ id, type: item.type, parent: dest });
  }
  if (dest) setOpen(dest, true);
  for (const a of sync.get(dest) ? ancestors(sync.get(dest)) : []) setOpen(a.id, true);
  const where = dest ? noteTitle(sync.get(dest)) : 'the top level';
  toast(`Moved to ${where}`);
  render();
  renderEditorExtras();
}

async function deleteFolder(id) {
  const f = sync.get(id);
  if (!f) return;
  const up = parentId(f);
  const inside = [...sync.list('folder'), ...sync.list('note'), ...sync.list('link')].filter((i) => i.id !== id && parentId(i) === id);
  const secrets = vault.key ? sync.list('secret').filter((s) => vault.plain.get(s.id)?.data && parentId(s) === id) : [];
  const n = inside.length + secrets.length;
  const where = up ? `"${noteTitle(sync.get(up))}"` : 'the top level';
  const text = n
    ? `The ${plural(n, 'item')} directly inside move to ${where}. Nothing inside is deleted.`
    : 'The folder is empty.';
  if (!(await confirmDialog(`Delete folder "${noteTitle(f)}"?`, text))) return;
  for (const i of inside) await sync.save({ id: i.id, type: i.type, parent: up });
  for (const s of secrets) {
    await sync.save({ id: s.id, type: 'secret', body: await encrypt(vault.key, { ...vault.plain.get(s.id).data, folder: up }) });
  }
  await sync.remove(id);
  setOpen(id, false);
  if (state.linkFolder === id) state.linkFolder = 'all';
  if (state.currentFolder === id) setCurrentFolder(up);
  if (vault.folder === id) vault.folder = 'all';
  toast('Folder deleted');
  render();
}

// A small sheet of actions; resolves with the chosen action's value ('' when closed).
function actionSheet(title, subtitle, actions) {
  const d = $('#actionSheet');
  $('#actionTitle').textContent = title;
  $('#actionSub').textContent = subtitle;
  fill($('#actionList'), ...actions.map((a) =>
    el('button', { class: `btn wide${a.danger ? ' danger-text' : ''}`, value: a.value }, icon(a.icon), a.label)));
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue), { once: true }));
}

const whereText = (item) => (pathLabel(item) ? `In ${pathLabel(item)}` : 'At the top level');

async function noteMenu(id) {
  const n = sync.get(id);
  if (!n) return;
  const act = await actionSheet(noteTitle(n), whereText(n), [
    { value: 'edit', label: 'Edit', icon: 'edit' },
    { value: 'sub', label: 'Add a sub-note', icon: 'plus' },
    { value: 'move', label: 'Move…', icon: 'move' },
    { value: 'delete', label: 'Delete', icon: 'trash', danger: true },
  ]);
  if (act === 'edit') openForEditing(id);
  else if (act === 'sub') newNote('', id);
  else if (act === 'move') moveItem(id);
  else if (act === 'delete') deleteItem(id);
}

// Double-click (or "Edit") opens a note ready for typing.
function openForEditing(id) {
  if (state.editor?.id === id && $('.editor')) {
    setMode('write');
    $('#bodyInput').focus();
    return;
  }
  state.openInEdit = id;
  go('notes', id);
}

async function folderMenu(id) {
  const f = sync.get(id);
  if (!f) return;
  const act = await actionSheet(noteTitle(f), whereText(f), [
    { value: 'note', label: 'New note here', icon: 'plus' },
    { value: 'folder', label: 'New folder inside', icon: 'folder-plus' },
    { value: 'link', label: 'Add or see links here', icon: 'link' },
    { value: 'rename', label: 'Rename', icon: 'edit' },
    { value: 'move', label: 'Move…', icon: 'move' },
    { value: 'delete', label: 'Delete folder', icon: 'trash', danger: true },
  ]);
  if (act === 'note') newNote('', id);
  else if (act === 'folder') { if (await newFolder(id)) render(); }
  else if (act === 'link') { state.linkFolder = id; go('links'); }
  else if (act === 'rename') renameFolder(id);
  else if (act === 'move') moveItem(id);
  else if (act === 'delete') deleteFolder(id);
}

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}

function confirmDialog(title, text, yesLabel = 'Delete') {
  const d = $('#confirm');
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmYes').textContent = yesLabel;
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true }));
}

function normalizeUrl(raw) {
  let s = (raw || '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// ---------- routing ----------

function parseRoute() {
  const [, tab = 'notes', id = null] = location.hash.replace(/^#/, '').split('/');
  return { tab: ['notes', 'journal', 'links', 'secrets'].includes(tab) ? tab : 'notes', id: id ? decodeURIComponent(id) : null };
}

function go(tab, id = null, replace = false) {
  const hash = `#/${tab}${id ? `/${encodeURIComponent(id)}` : ''}`;
  if (location.hash === hash) return render();
  if (replace) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
  render();
}

window.addEventListener('hashchange', render);

// ---------- rendering ----------

function render() {
  flushEditor();
  state.route = parseRoute();
  const { tab, id } = state.route;
  const shell = $('#app');
  shell.dataset.tab = tab;
  shell.classList.toggle('has-detail', !!id || tab === 'links' || tab === 'secrets');
  applyFullWindow();
  document.querySelectorAll('.rail a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  if (tab === 'notes') {
    renderNotesList();
    renderDetail();
  } else if (tab === 'journal') {
    renderJournalList();
    renderDetail();
  } else {
    fill($('#listPane'));
    if (tab === 'links') renderLinks();
    else renderSecrets();
  }
}

function listHeader(title, action) {
  return el('div', { class: 'list-head' }, el('h1', { text: title }), action);
}

function searchBox(tab, placeholder) {
  const input = el('input', {
    type: 'search',
    placeholder,
    value: state.query[tab],
    'aria-label': placeholder,
    oninput: (e) => {
      state.query[tab] = e.target.value;
      const pos = e.target.selectionStart;
      if (tab === 'notes') renderNotesList();
      else if (tab === 'journal') renderJournalList();
      else if (tab === 'secrets') renderSecretItems();
      else renderLinkItems();
      const again = document.querySelector(`.search[data-tab="${tab}"] input`);
      again?.focus();
      again?.setSelectionRange(pos, pos);
    },
  });
  return el('label', { class: 'search', 'data-tab': tab }, icon('search'), input);
}

function noteRowFlat(n) {
  const where = pathLabel(n);
  return el(
    'a',
    { class: `row-item${state.route.id === n.id ? ' active' : ''}`, href: `#/notes/${encodeURIComponent(n.id)}`, ondblclick: (e) => { e.preventDefault(); openForEditing(n.id); } },
    el('span', { class: 'row-title', text: noteTitle(n) }),
    el('span', { class: 'row-meta', text: ago(n.updatedAt) }),
    where ? el('span', { class: 'row-path' }, icon('folder'), where) : null,
    el('span', { class: 'row-snippet', text: snippet(n.body) || 'No text yet' }),
  );
}

// Folder tree: folders first, then notes, both A–Z. Notes with sub-notes open like folders.
function treeRows(tree, pid, depth, out) {
  const k = tree.get(pid);
  const toggle = (id, open) => (e) => {
    e.preventDefault();
    setOpen(id, !open);
    renderNotesList();
  };
  for (const f of k.folders) {
    const open = openSet.has(f.id);
    const sub = tree.get(f.id);
    const selected = state.currentFolder === f.id;
    out.push(withStyle(el('div', { class: `tree-row folder${selected ? ' selected' : ''}` },
      el('button', { class: 'tree-chev', type: 'button', 'aria-expanded': String(open), 'aria-label': `${open ? 'Close' : 'Open'} folder ${noteTitle(f)}`, onclick: toggle(f.id, open) }, icon(open ? 'chev-down' : 'chev-right')),
      el('button', {
        class: 'tree-main', type: 'button', 'aria-pressed': String(selected), 'aria-label': `Folder ${noteTitle(f)}`,
        title: selected ? `New notes go here · double-click to rename` : `Select: new notes go into ${noteTitle(f)} · double-click to rename`,
        onclick: (e) => {
          e.preventDefault();
          if (selected) setOpen(f.id, !open);
          else { setCurrentFolder(f.id); setOpen(f.id, true); }
          renderNotesList();
        },
        ondblclick: (e) => { e.preventDefault(); renameFolder(f.id); },
      },
        icon(open ? 'folder-open' : 'folder'),
        el('span', { class: 'tree-name', text: noteTitle(f) }),
        el('span', { class: 'tree-count', text: String(tree.count(f.id) || '') }),
      ),
      el('button', { class: 'icon-btn tree-more', type: 'button', title: 'Folder options', 'aria-label': `Options for folder ${noteTitle(f)}`, onclick: () => folderMenu(f.id) }, icon('menu')),
    ), { '--depth': depth }));
    if (!open) continue;
    const before = out.length;
    treeRows(tree, f.id, depth + 1, out);
    const extra = (href, ic, text, onclick) =>
      withStyle(el('a', { class: 'tree-row extra', href, onclick }, el('span', { class: 'tree-chev' }), icon(ic), el('span', { class: 'tree-name', text })), { '--depth': depth + 1 });
    if (sub.links) out.push(extra('#/links', 'link', plural(sub.links, 'link'), () => { state.linkFolder = f.id; }));
    if (sub.secrets) out.push(extra('#/secrets', 'key', plural(sub.secrets, 'secret'), () => { vault.folder = f.id; }));
    if (out.length === before) {
      out.push(withStyle(el('div', { class: 'tree-row empty-row' },
        el('span', { class: 'tree-chev' }),
        el('button', { class: 'linkish', type: 'button', text: 'Empty · add a note', onclick: () => newNote('', f.id) })), { '--depth': depth + 1 }));
    }
  }
  for (const n of k.notes) {
    const open = openSet.has(n.id);
    const hasKids = tree.get(n.id).notes.length > 0;
    out.push(withStyle(el('div', { class: `tree-row note${state.route.id === n.id ? ' active' : ''}` },
      hasKids
        ? el('button', { class: 'tree-chev', type: 'button', 'aria-expanded': String(open), 'aria-label': `${open ? 'Hide' : 'Show'} sub-notes of ${noteTitle(n)}`, onclick: toggle(n.id, open) }, icon(open ? 'chev-down' : 'chev-right'))
        : el('span', { class: 'tree-chev' }),
      el('a', { class: 'tree-main', href: `#/notes/${encodeURIComponent(n.id)}`, 'aria-label': noteTitle(n), title: `${noteTitle(n)} · double-click to edit`, ondblclick: (e) => { e.preventDefault(); openForEditing(n.id); } },
        icon('note'),
        el('span', { class: 'tree-name', text: noteTitle(n) }),
        hasKids ? el('span', { class: 'tree-count', text: String(tree.count(n.id)) }) : null,
      ),
      el('button', { class: 'icon-btn tree-more', type: 'button', title: 'Note options', 'aria-label': `Options for ${noteTitle(n)}`, onclick: () => noteMenu(n.id) }, icon('menu')),
    ), { '--depth': depth }));
    if (hasKids && open) treeRows(tree, n.id, depth + 1, out);
  }
}

function renderNotesList() {
  const q = state.query.notes.trim().toLowerCase();
  // Show where the open note lives.
  const current = state.route.id && sync.get(state.route.id);
  if (current?.type === 'note') {
    for (const a of ancestors(current)) openSet.add(a.id);
    if (folderOf(current) && state.lastSeenNote !== current.id) setCurrentFolder(folderOf(current));
    state.lastSeenNote = current.id;
  }

  let content;
  if (q) {
    const folders = sync.list('folder').filter((f) => matches(q, f.title)).sort(byTitle);
    const notes = sync.list('note').filter((n) => matches(q, n.title, n.body)).sort((a, b) => b.updatedAt - a.updatedAt);
    const rows = [
      ...folders.map((f) => el('button', {
        class: 'row-item folder-hit',
        type: 'button',
        onclick: () => {
          for (const a of [...ancestors(f), f]) setOpen(a.id, true);
          state.query.notes = '';
          state.notesView = 'tree';
          renderNotesList();
        },
      }, el('span', { class: 'row-title' }, icon('folder'), noteTitle(f)), pathLabel(f) ? el('span', { class: 'row-path', text: pathLabel(f) }) : null)),
      ...notes.map(noteRowFlat),
    ];
    content = rows.length ? el('div', { class: 'rows' }, rows) : el('p', { class: 'empty', text: 'Nothing matches your search.' });
  } else if (state.notesView === 'recent') {
    const notes = sync.list('note').sort((a, b) => b.updatedAt - a.updatedAt);
    content = notes.length ? el('div', { class: 'rows' }, notes.map(noteRowFlat)) : el('p', { class: 'empty', text: 'No notes yet. Tap New to write one.' });
  } else {
    const out = [];
    treeRows(buildTree(), '', 0, out);
    content = out.length
      ? el('div', { class: 'tree', role: 'tree' }, out)
      : el('p', { class: 'empty', text: 'No notes yet. Tap New to write one, or add a folder.' });
  }

  const views = el('div', { class: 'chips view-chips', role: 'group', 'aria-label': 'Show notes' },
    [['tree', 'Folders'], ['recent', 'Recent']].map(([v, label]) => el('button', {
      type: 'button',
      class: `chip${state.notesView === v ? ' on' : ''}`,
      'aria-pressed': String(state.notesView === v),
      text: label,
      onclick: () => {
        state.notesView = v;
        localStorage.setItem('mimnotes.notesView', v);
        renderNotesList();
      },
    })),
  );
  fill($('#listPane'), 
    listHeader('Notes', el('div', { class: 'head-actions' },
      el('button', { class: 'icon-btn', type: 'button', title: 'New folder', 'aria-label': 'New folder', onclick: async () => { if (await newFolder('')) renderNotesList(); } }, icon('folder-plus')),
      el('button', { class: 'btn primary small', type: 'button', title: `New note in ${currentFolder() ? noteTitle(sync.get(currentFolder())) : 'Inbox'}`, onclick: () => newNoteHere() }, icon('plus'), 'New'),
    )),
    el('p', { class: 'new-here muted small' }, 'New notes go to ', icon('folder'), el('strong', { text: currentFolder() ? noteTitle(sync.get(currentFolder())) : 'Inbox' })),
    searchBox('notes', 'Search notes and folders'),
    q ? null : views,
    content,
  );
}

// ---------- reminders ----------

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

function reminderSection(q) {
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

async function openReminder(id = null, day = today()) {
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
  hint.textContent = 'Email is not set up yet: ⋯ → Email reminders. The reminder still alerts you in the app.';
  const del = $('#remDelete');
  del.hidden = !r;
  del.onclick = async () => {
    d.close('cancel');
    if (!(await confirmDialog('Delete reminder?', `"${r.title}" will be deleted on all your devices.`))) return;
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
    meta: { time: $('#remTime').value || '09:00', repeat: $('#remRepeat').value, email: $('#remEmail').checked, done: false },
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

function checkReminders() {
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

function renderJournalList() {
  const q = state.query.journal.trim().toLowerCase();
  const entries = sync
    .list('journal')
    .filter((j) => matches(q, j.body, j.day, longDay(j.day)))
    .sort((a, b) => (a.day === b.day ? b.createdAt - a.createdAt : a.day < b.day ? 1 : -1));
  const groups = [];
  let current = null;
  for (const j of entries) {
    const label = monthLabel(j.day);
    if (!current || current.label !== label) groups.push((current = { label, items: [] }));
    current.items.push(
      el(
        'a',
        { class: `row-item day-item${state.route.id === j.id ? ' active' : ''}`, href: `#/journal/${encodeURIComponent(j.id)}` },
        el('span', { class: 'row-title', text: shortDay(j.day) + (j.day === today() ? ' · Today' : '') }),
        el('span', { class: 'row-snippet', text: snippet(j.body) || 'Empty entry' }),
      ),
    );
  }
  const dateInput = el('input', {
    type: 'date',
    value: today(),
    'aria-label': 'Open journal for a date',
    onchange: (e) => e.target.value && openDay(e.target.value),
  });
  fill($('#listPane'), 
    listHeader('Journal', el('div', { class: 'head-actions' },
      el('button', { class: 'icon-btn', type: 'button', title: 'New reminder', 'aria-label': 'New reminder', onclick: () => openReminder(null, today()) }, icon('bell')),
      el('button', { class: 'btn primary small', type: 'button', onclick: () => openDay(today()) }, icon('plus'), 'Today'))),
    el('div', { class: 'date-row' }, el('span', { class: 'muted small', text: 'Go to date' }), dateInput),
    searchBox('journal', 'Search journal'),
    reminderSection(q),
    groups.length
      ? el('div', { class: 'rows' }, groups.map((g) => [el('h2', { class: 'group', text: g.label }), ...g.items]))
      : el('p', { class: 'empty', text: q ? 'No entries match your search.' : 'No journal entries yet. Tap Today to start.' }),
  );
}

function newNote(title = '', parent = '') {
  state.editor = null;
  const id = newId();
  state.pendingNew = { id, type: 'note', title: typeof title === 'string' ? title : '', body: '', parent: typeof parent === 'string' ? parent : '' };
  if (state.pendingNew.parent) setOpen(state.pendingNew.parent, true);
  go('notes', id);
}

function openDay(day) {
  const existing = sync.list('journal').filter((j) => j.day === day).sort((a, b) => a.createdAt - b.createdAt)[0];
  if (existing) return go('journal', existing.id);
  const id = newId();
  state.pendingNew = { id, type: 'journal', day, title: '', body: '' };
  go('journal', id);
}

// ---------- editor ----------

function renderDetail() {
  const { tab, id } = state.route;
  const detail = $('#detail');
  if (!id) {
    state.editor = null;
    fill(detail, 
      el('div', { class: 'placeholder' },
        icon(tab === 'journal' ? 'journal' : 'note'),
        el('p', { text: tab === 'journal' ? 'Pick a day, or start today\'s entry.' : 'Pick a note, or write a new one.' })),
    );
    return;
  }

  let item = sync.get(id);
  const fresh = !item && state.pendingNew?.id === id ? state.pendingNew : null;
  if (!item && !fresh) {
    fill(detail, el('div', { class: 'placeholder' }, el('p', { text: 'This item was deleted or does not exist.' })));
    return;
  }
  item = item || fresh;

  // Keep the current editor if it is already showing this item (e.g. list refresh).
  if (state.editor?.id === id && detail.querySelector('.editor')) return;

  const startMode = !item.body?.trim() || state.openInEdit === id ? 'write' : 'read';
  state.openInEdit = null;
  state.editor = { id, type: item.type, day: item.day, parent: item.parent || '', draft: !!fresh, dirty: false, mode: startMode, saveTimer: null };

  const isJournal = item.type === 'journal';
  const titleNode = isJournal
    ? el('h1', { class: 'title-static', text: longDay(item.day) })
    : el('input', {
        class: 'title-input',
        id: 'titleInput',
        type: 'text',
        value: item.title || '',
        placeholder: 'Untitled',
        maxlength: 300,
        'aria-label': 'Title',
        oninput: queueSave,
      });

  const body = el('textarea', {
    id: 'bodyInput',
    class: 'body-input',
    value: item.body || '',
    placeholder: isJournal ? 'How was your day?' : 'Start writing… Paste a YouTube or web link on its own line to show it as a player or card.',
    spellcheck: true,
    'aria-label': 'Note text',
    oninput: queueSave,
    onkeydown: editorKeys,
  });
  const preview = el('div', { class: 'preview md', id: 'preview' });
  preview.addEventListener('click', onPreviewClick);

  const status = el('span', { class: 'save-status muted small', id: 'saveStatus', text: fresh ? '' : `Edited ${ago(item.updatedAt)}` });

  const tool = (name, label, fn) => el('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, onclick: fn }, icon(name));
  const modeBtn = el('button', { class: 'btn small mode-btn', type: 'button', id: 'modeBtn', onclick: toggleMode });

  fill(detail, 
    el('div', { class: 'editor', 'data-mode': startMode },
      el('div', { class: 'editor-bar' },
        el('a', { class: 'icon-btn back', href: `#/${isJournal ? 'journal' : 'notes'}`, 'aria-label': 'Back to list' }, icon('back')),
        status,
        el('div', { class: 'tools write-only' },
          el('button', { class: 'icon-btn lang-btn', type: 'button', 'data-lang': '', onclick: switchBangla }),
          tool('heading', 'Heading', () => insertAtLineStart('## ')),
          tool('task', 'To-do item', () => insertAtLineStart('- [ ] ')),
          tool('link', 'Insert link', insertLink),
        ),
        isJournal ? tool('bell', 'Add a reminder for this day', () => openReminder(null, item.day)) : null,
        isJournal ? null : tool('subnote', 'Add a sub-note', () => { flushEditor(); newNote('', id); }),
        isJournal ? null : tool('move', 'Move to a folder', () => { flushEditor(); moveItem(id); }),
        modeBtn,
        el('button', { class: 'icon-btn list-btn', type: 'button', id: 'listBtn', onclick: toggleList }),
        el('button', { class: 'icon-btn', type: 'button', id: 'fullBtn', onclick: toggleFullWindow }),
        tool('trash', 'Delete', () => deleteItem(id)),
      ),
      el('div', { class: 'editor-body' },
        isJournal ? null : el('div', { class: 'crumbs', id: 'crumbs' }),
        titleNode, body, preview,
        isJournal ? null : el('div', { class: 'subnotes', id: 'subnotes' })),
    ),
  );
  setMode(startMode);
  renderEditorExtras();
  showBangla();
  applyFullWindow();
  applyLayout();
  if (startMode === 'write') (isJournal || item.title ? body : titleNode).focus();
}

// Full window: hides the menu and the list so the note fills the browser window. Esc leaves it.
function applyFullWindow() {
  const { tab, id } = state.route;
  const on = state.fullWindow && !!id && (tab === 'notes' || tab === 'journal');
  $('#app').classList.toggle('full-window', on);
  const btn = $('#fullBtn');
  if (btn) {
    const label = on ? 'Exit full window (Esc)' : 'Full window';
    fill(btn, icon(on ? 'collapse' : 'expand'));
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(on));
  }
}

function toggleList() {
  const hidden = localStorage.getItem('mimnotes.listHidden') === '1';
  localStorage.setItem('mimnotes.listHidden', hidden ? '0' : '1');
  applyLayout();
}

function toggleFullWindow() {
  state.fullWindow = !state.fullWindow;
  localStorage.setItem('mimnotes.fullWindow', state.fullWindow ? '1' : '0');
  applyFullWindow();
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !$('#app').classList.contains('full-window')) return;
  if (document.querySelector('dialog[open]')) return;
  toggleFullWindow();
});

function setMode(mode) {
  const ed = state.editor;
  if (!ed) return;
  ed.mode = mode;
  const wrap = $('.editor');
  wrap.dataset.mode = mode;
  const btn = $('#modeBtn');
  fill(btn, icon(mode === 'read' ? 'edit' : 'eye'), mode === 'read' ? 'Edit' : 'Done');
  if (mode === 'read') {
    const text = $('#bodyInput').value;
    renderMarkdown(text || '*Nothing written yet.*', $('#preview'));
  }
}

function toggleMode() {
  const next = state.editor?.mode === 'read' ? 'write' : 'read';
  if (next === 'read') flushEditor();
  setMode(next);
  if (next === 'write') $('#bodyInput').focus();
}

function queueSave() {
  const ed = state.editor;
  if (!ed) return;
  ed.dirty = true;
  $('#saveStatus').textContent = 'Saving…';
  clearTimeout(ed.saveTimer);
  ed.saveTimer = setTimeout(flushEditor, 500);
}

function flushEditor() {
  const ed = state.editor;
  if (!ed || !ed.dirty) return;
  clearTimeout(ed.saveTimer);
  const body = $('#bodyInput')?.value ?? '';
  const titleInput = $('#titleInput');
  const title = titleInput ? titleInput.value : '';
  if (ed.draft && !body.trim() && !title.trim()) return; // nothing worth saving yet
  ed.dirty = false;
  const fields = { id: ed.id, type: ed.type, title, body };
  if (ed.type === 'journal') fields.day = ed.day;
  if (ed.draft && ed.type === 'note') fields.parent = ed.parent || '';
  const wasDraft = ed.draft;
  ed.draft = false;
  if (wasDraft) state.pendingNew = null;
  sync.save(fields).then(() => {
    const s = $('#saveStatus');
    if (s && state.editor?.id === fields.id) s.textContent = navigator.onLine ? 'Saved' : 'Saved on this device';
    refreshList();
  });
}

function refreshList() {
  if (state.route.tab === 'notes') renderNotesList();
  else if (state.route.tab === 'journal') renderJournalList();
  renderEditorExtras();
}

// Above the title: where the note lives (click to move). Below the text: its sub-notes.
function renderEditorExtras() {
  const ed = state.editor;
  const crumbs = $('#crumbs');
  if (!ed || ed.type !== 'note' || !crumbs) return;
  const item = sync.get(ed.id) || (state.pendingNew?.id === ed.id ? state.pendingNew : { id: ed.id, type: 'note', parent: ed.parent });
  const path = ancestors(item);
  fill(crumbs, 
    icon(path.length ? 'folder' : 'home'),
    ...(path.length
      ? path.flatMap((a, i) => [
          i ? el('span', { class: 'crumb-sep', text: '/' }) : null,
          a.type === 'note'
            ? el('a', { class: 'crumb', href: `#/notes/${encodeURIComponent(a.id)}`, text: noteTitle(a) })
            : el('button', { class: 'crumb', type: 'button', text: noteTitle(a), onclick: () => { for (const x of [...ancestors(a), a]) setOpen(x.id, true); state.notesView = 'tree'; renderNotesList(); } }),
        ]).filter(Boolean)
      : [el('span', { class: 'crumb muted', text: 'Not in a folder' })]),
    el('button', { class: 'crumb move', type: 'button', text: 'Move', onclick: () => { flushEditor(); moveItem(ed.id); } }),
  );
  const box = $('#subnotes');
  const kids = sync.get(ed.id) ? sync.list('note').filter((n) => parentId(n) === ed.id).sort(byTitle) : [];
  fill(box, 
    ...(kids.length
      ? [el('h2', { class: 'group', text: `Sub-notes · ${kids.length}` }),
         ...kids.map((n) => el('a', { class: 'subnote', href: `#/notes/${encodeURIComponent(n.id)}` }, icon('note'), el('span', { text: noteTitle(n) }), el('span', { class: 'muted small', text: snippet(n.body, 80) })))]
      : []),
    sync.get(ed.id) ? el('button', { class: 'btn small', type: 'button', onclick: () => { flushEditor(); newNote('', ed.id); } }, icon('plus'), 'Add a sub-note') : null,
  );
}

function insertText(text, selectFrom, selectTo) {
  const ta = $('#bodyInput');
  ta.focus();
  const start = ta.selectionStart;
  ta.setRangeText(text, start, ta.selectionEnd, 'end');
  if (selectFrom !== undefined) ta.setSelectionRange(start + selectFrom, start + selectTo);
  queueSave();
}

function insertAtLineStart(prefix) {
  const ta = $('#bodyInput');
  ta.focus();
  const pos = ta.selectionStart;
  const lineStart = ta.value.lastIndexOf('\n', pos - 1) + 1;
  ta.setRangeText(prefix, lineStart, lineStart, 'end');
  ta.setSelectionRange(pos + prefix.length, pos + prefix.length);
  queueSave();
}

function insertLink() {
  const ta = $('#bodyInput');
  const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  const url = normalizeUrl(selected);
  if (url) return insertText(`\n${url}\n`);
  const label = selected || 'link text';
  insertText(`[${label}](https://)`, label.length + 3, label.length + 11);
}

function editorKeys(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    flushEditor();
    sync.sync();
  }
  // Continue lists on Enter.
  if (e.key === 'Enter' && !e.shiftKey) {
    const ta = e.target;
    const pos = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', pos - 1) + 1;
    const line = ta.value.slice(lineStart, pos);
    const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+\. )(.*)$/);
    if (!m) return;
    e.preventDefault();
    if (!m[3].trim()) {
      ta.setRangeText('', lineStart, pos, 'end'); // empty item ends the list
    } else {
      let marker = m[2].replace(/\[[xX]\]/, '[ ]');
      const num = marker.match(/^(\d+)\. $/);
      if (num) marker = `${Number(num[1]) + 1}. `;
      ta.setRangeText(`\n${m[1]}${marker}`, pos, ta.selectionEnd, 'end');
    }
    queueSave();
  }
}

function onPreviewClick(e) {
  const a = e.target.closest('a.wikilink');
  if (!a) return;
  e.preventDefault();
  const target = a.dataset.wikilink.trim().replace(/\.md$/i, '').toLowerCase();
  const note = sync.list('note').find((n) => noteTitle(n).toLowerCase() === target);
  if (note) return go('notes', note.id);
  if (/^\d{4}-\d{2}-\d{2}$/.test(target)) return openDay(target);
  newNoteHere(a.dataset.wikilink.trim());
}

async function deleteItem(id) {
  const item = sync.get(id);
  const ed = state.editor;
  if (!item) {
    // Unsaved draft: just leave.
    state.editor = null;
    state.pendingNew = null;
    return go(state.route.tab, null, true);
  }
  const name = item.type === 'journal' ? longDay(item.day) : `"${noteTitle(item)}"`;
  const kids = item.type === 'note' ? sync.list('note').filter((n) => parentId(n) === id) : [];
  const up = item.type === 'note' ? parentId(item) : '';
  const kidsText = kids.length ? ` Its ${plural(kids.length, 'sub-note')} will move up to ${up ? `"${noteTitle(sync.get(up))}"` : 'the top level'}.` : '';
  if (!(await confirmDialog('Delete this?', `${name} will be deleted on all your devices.${kidsText} Older copies stay in your Google Drive backups.`))) return;
  for (const k of kids) await sync.save({ id: k.id, type: 'note', parent: up });
  if (ed?.id === id) {
    clearTimeout(ed.saveTimer);
    state.editor = null;
  }
  await sync.remove(id);
  toast('Deleted');
  if (state.route.id === id) go(item.type === 'journal' ? 'journal' : 'notes', null, true);
  else render();
}

// ---------- links ----------

const linkPrev = { url: '', data: null, timer: null, token: 0, tried: new Set(), queue: [], running: 0 };

// Preview images are loaded through the server (see /api/img), never straight from the site.
const proxied = (src) => `/api/img?url=${encodeURIComponent(src)}`;
const hostName = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
};

async function fetchPreview(url) {
  if (!navigator.onLine) return null;
  try {
    const { data } = await api.preview(url);
    return data && (data.title || data.description || data.image) ? data : null;
  } catch {
    return null;
  }
}

const metaOf = (p) => (p ? { description: p.description || '', image: p.image || '', site: p.site || '' } : undefined);

// Big card with picture, site, title and description (Open Graph style).
function richCard(url, title, meta, note, clickable = true) {
  const card = el(clickable ? 'a' : 'div', {
    class: 'link-rich',
    ...(clickable ? { href: url, target: '_blank', rel: 'noopener noreferrer' } : {}),
  });
  if (meta?.image) {
    const img = el('img', { class: 'link-image', src: proxied(meta.image), alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.remove(), { once: true });
    card.append(img);
  }
  card.append(
    el('div', { class: 'link-body' },
      el('span', { class: 'link-site', text: meta?.site || hostName(url) }),
      el('span', { class: 'link-title', text: title || url }),
      meta?.description ? el('span', { class: 'link-desc', text: meta.description }) : null,
      note ? el('span', { class: 'link-note', text: note }) : null,
    ),
  );
  return card;
}

// ---------- link tags ----------

// [tag, count] for every tag in use, most used first.
function tagCounts() {
  const m = new Map();
  for (const l of sync.list('link')) for (const t of l.meta?.tags || []) m.set(t, (m.get(t) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Tag picker: chosen tags as chips (tap to remove), a box to type new ones (Enter or comma),
// and suggestions made from the link to tap. context() returns { url, title, description, site }.
function tagEditor(initial, context) {
  const tags = [...initial];
  const chosen = el('div', { class: 'tag-chosen' });
  const input = el('input', { type: 'text', class: 'tag-input', placeholder: tags.length ? 'Add tag' : 'Tags: type and press Enter', 'aria-label': 'Add a tag', maxlength: 40, autocomplete: 'off', spellcheck: false });
  const sugg = el('div', { class: 'tag-suggest' });
  const add = (t) => {
    const tag = cleanTag(t);
    if (tag && !tags.includes(tag) && tags.length < 20) tags.push(tag);
    draw();
  };
  const draw = () => {
    const hadFocus = document.activeElement === input;
    fill(chosen, ...tags.map((t) => el('button', {
      type: 'button', class: 'tag on', title: 'Remove tag', 'aria-label': `Remove tag ${t}`,
      onclick: () => { tags.splice(tags.indexOf(t), 1); draw(); },
    }, `#${t}`, el('span', { class: 'tag-x', 'aria-hidden': 'true', text: '×' }))), input);
    input.placeholder = tags.length ? 'Add tag' : 'Tags: type and press Enter';
    const known = tagCounts().map(([t]) => t);
    const typed = cleanTag(input.value);
    const list = typed
      ? known.filter((t) => t.startsWith(typed) && !tags.includes(t)).slice(0, 8)
      : suggestTags(context(), known).filter((t) => !tags.includes(t));
    fill(sugg, ...(list.length
      ? [el('span', { class: 'muted small', text: typed ? 'Used before:' : 'Suggested:' }),
         ...list.map((t) => el('button', { type: 'button', class: 'tag', onclick: () => { add(t); input.value = ''; draw(); } }, `+ ${t}`))]
      : []));
    if (hadFocus) input.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault(); // never submit the form from here
      if (input.value.trim()) { add(input.value); input.value = ''; draw(); }
    } else if (e.key === 'Backspace' && !input.value && tags.length) {
      tags.pop();
      draw();
    }
  });
  input.addEventListener('input', draw);
  input.addEventListener('blur', () => { if (input.value.trim()) { add(input.value); input.value = ''; draw(); } });
  draw();
  return {
    node: el('div', { class: 'tag-editor' }, chosen, sugg),
    get: () => { if (input.value.trim()) { add(input.value); input.value = ''; } return [...tags]; },
    refresh: draw,
  };
}

function tagChips(l) {
  const tags = l.meta?.tags || [];
  if (!tags.length) return null;
  return el('div', { class: 'link-tags' }, tags.map((t) => el('button', {
    type: 'button', class: `tag${state.linkTag === t ? ' on' : ''}`, title: `Show links tagged ${t}`,
    onclick: () => { state.linkTag = state.linkTag === t ? '' : t; renderLinks(); },
  }, `#${t}`)));
}

const hasPreview = (l) => !!(l.meta && (l.meta.image || l.meta.description || l.meta.site));

// Folder filter for Links and Secrets, with a shortcut to make a new folder.
function folderFilter(value, onChange) {
  const sel = el('select', { 'aria-label': 'Folder', onchange: (e) => onChange(e.target.value) }, folderOptions(value, { all: true }));
  return el('div', { class: 'folder-filter' },
    el('label', { class: 'folder-pick' }, icon('folder'), sel),
    el('button', { class: 'icon-btn', type: 'button', title: 'New folder', 'aria-label': 'New folder', onclick: async () => {
      const f = await newFolder(value === 'all' ? '' : value);
      if (f) onChange(f.id);
    } }, icon('folder-plus')));
}

const pathOrNone = (item) => {
  const p = parentId(item) ? [...ancestors(item)].map(noteTitle).join(' / ') : '';
  return p ? el('span', { class: 'item-path' }, ' · ', icon('folder'), p) : null;
};

// Tags in use, most used first: tap one to show only those links.
function tagBar() {
  const all = tagCounts();
  if (!all.length) return null;
  return el('div', { class: 'tag-bar', role: 'group', 'aria-label': 'Filter by tag' },
    icon('tag'),
    el('button', { type: 'button', class: `tag${state.linkTag ? '' : ' on'}`, text: 'All tags', 'aria-pressed': String(!state.linkTag), onclick: () => { state.linkTag = ''; renderLinks(); } }),
    all.slice(0, 30).map(([t, n]) => el('button', {
      type: 'button', class: `tag${state.linkTag === t ? ' on' : ''}`, 'aria-pressed': String(state.linkTag === t),
      onclick: () => { state.linkTag = state.linkTag === t ? '' : t; renderLinks(); },
    }, `#${t}`, el('span', { class: 'tag-n', text: String(n) }))));
}

function renderLinks() {
  state.editor = null;
  state.linkFolder = liveFilter(state.linkFolder);
  if (state.linkTag && !tagCounts().some(([t]) => t === state.linkTag)) state.linkTag = '';
  linkPrev.tagEd = tagEditor([], () => ({
    url: normalizeUrl($('#linkUrl')?.value) || '',
    title: $('#linkTitle')?.value || linkPrev.data?.title || '',
    description: linkPrev.data?.description || '',
    site: linkPrev.data?.site || '',
  }));
  const addTo = state.linkFolder === 'all' ? '' : state.linkFolder;
  linkPrev.url = '';
  linkPrev.data = null;
  const urlInput = el('input', {
    id: 'linkUrl',
    type: 'text',
    inputmode: 'url',
    placeholder: 'Paste a link: GitHub, YouTube, X, any website…',
    required: true,
    autocomplete: 'off',
    oninput: () => schedulePreview(),
    onpaste: () => schedulePreview(50),
  });
  const form = el('form', { class: 'add-link', id: 'addLinkForm', onsubmit: addLink },
    el('label', { for: 'linkUrl', class: 'sr-only', text: 'Link URL' }),
    urlInput,
    el('div', { id: 'linkPreview', class: 'link-preview', hidden: true }),
    el('div', { class: 'add-link-more' },
      el('input', { id: 'linkTitle', type: 'text', placeholder: 'Title (filled in automatically)', maxlength: 300, 'aria-label': 'Title' }),
      el('input', { id: 'linkNote', type: 'text', placeholder: 'Note (optional)', maxlength: 1000, 'aria-label': 'Note' }),
      el('label', { class: 'folder-pick' }, icon('folder'), el('span', { class: 'sr-only', text: 'Folder' }),
        el('select', { id: 'linkFolderPick', 'aria-label': 'Folder' }, folderOptions(addTo))),
      linkPrev.tagEd.node,
    ),
    el('button', { class: 'btn primary', type: 'submit' }, icon('plus'), 'Add link'),
  );
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Filter links' },
    ['all', 'youtube', 'web'].map((f) =>
      el('button', {
        type: 'button',
        class: `chip${state.linkFilter === f ? ' on' : ''}`,
        'aria-pressed': String(state.linkFilter === f),
        text: { all: 'All', youtube: 'YouTube', web: 'Websites' }[f],
        onclick: () => {
          state.linkFilter = f;
          renderLinks();
        },
      }),
    ),
  );
  fill($('#detail'), 
    el('div', { class: 'links-page' },
      listHeader('Links'),
      form,
      el('div', { class: 'links-tools' }, chips, folderFilter(state.linkFolder, (v) => { state.linkFolder = v; renderLinks(); }), searchBox('links', 'Search links')),
      tagBar(),
      el('div', { id: 'linkItems', class: 'link-grid' }),
    ),
  );
  renderLinkItems();
}

function schedulePreview(delay = 500) {
  clearTimeout(linkPrev.timer);
  linkPrev.timer = setTimeout(async () => {
    const box = $('#linkPreview');
    if (!box) return;
    const url = normalizeUrl($('#linkUrl').value);
    if (!url || !/\.[a-z]{2,}|localhost|\d+\.\d+/i.test(new URL(url).hostname)) {
      box.hidden = true;
      linkPrev.url = '';
      linkPrev.data = null;
      $('#linkTitle').placeholder = 'Title (filled in automatically)';
      return;
    }
    if (url === linkPrev.url) return;
    const token = ++linkPrev.token;
    linkPrev.url = url;
    linkPrev.data = null;
    box.hidden = false;
    fill(box, el('span', { class: 'muted small', text: 'Getting preview…' }));
    const data = await fetchPreview(url);
    if (token !== linkPrev.token || !$('#linkPreview')) return;
    linkPrev.data = data;
    if (!data) {
      fill(box, el('span', { class: 'muted small', text: 'No preview for this link. You can still add it.' }));
      return;
    }
    $('#linkTitle').placeholder = data.title || 'Title (optional)';
    linkPrev.tagEd?.refresh();
    const yt = youtubeId(url);
    fill(box, yt
      ? richCard(url, data.title, { ...metaOf(data), image: `https://i.ytimg.com/vi/${yt.id}/hqdefault.jpg` }, '', false)
      : richCard(url, data.title, metaOf(data), '', false));
  }, delay);
}

function renderLinkItems() {
  const box = $('#linkItems');
  if (!box) return;
  const q = state.query.links.trim().toLowerCase();
  const links = sync
    .list('link')
    .filter((l) => {
      const yt = !!youtubeId(l.url);
      if (state.linkFilter === 'youtube' && !yt) return false;
      if (state.linkFilter === 'web' && yt) return false;
      if (state.linkFolder !== 'all' && !inFolder(l, state.linkFolder)) return false;
      if (state.linkTag && !(l.meta?.tags || []).includes(state.linkTag)) return false;
      return matches(q, l.title, l.url, l.body, l.meta?.description, l.meta?.site, (l.meta?.tags || []).map((t) => `#${t}`).join(' '));
    })
    .sort((a, b) => b.createdAt - a.createdAt);

  if (!links.length) {
    fill(box, el('p', { class: 'empty', text: q || state.linkFilter !== 'all' || state.linkTag || state.linkFolder !== 'all' ? 'No links match.' : 'No links yet. Paste one above.' }));
    return;
  }
  fill(box, 
    ...links.map((l) => {
      const yt = youtubeId(l.url);
      const actions = el('div', { class: 'link-actions' },
        el('span', { class: 'muted small' }, ago(l.createdAt), pathOrNone(l)),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Move link to a folder', title: 'Move to a folder', onclick: () => moveItem(l.id) }, icon('move')),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Edit link', title: 'Edit', onclick: () => editLink(l.id) }, icon('edit')),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Delete link', title: 'Delete', onclick: () => deleteLink(l.id) }, icon('trash')),
      );
      if (yt) {
        return el('article', { class: 'link-item video' },
          youtubePlayer(yt, l.title),
          el('div', { class: 'link-info' },
            el('span', { class: 'link-site', text: l.meta?.site || 'YouTube' }),
            el('a', { class: 'link-title', href: l.url, target: '_blank', rel: 'noopener noreferrer', text: l.title || 'YouTube video' }),
            l.body ? el('p', { class: 'link-note', text: l.body }) : null,
            tagChips(l),
            actions,
          ),
        );
      }
      if (l.meta?.image || l.meta?.description) {
        return el('article', { class: 'link-item rich' }, richCard(l.url, l.title, l.meta, l.body), tagChips(l), actions);
      }
      return el('article', { class: 'link-item' }, linkCard(l.url, l.title, l.body), tagChips(l), actions);
    }),
  );
  backfillPreviews(links);
}

// Links saved before previews existed (or saved offline) get their preview once, in the background.
function backfillPreviews(links) {
  if (!navigator.onLine) return;
  for (const l of links) {
    if (hasPreview(l) || linkPrev.tried.has(l.id)) continue;
    linkPrev.tried.add(l.id);
    linkPrev.queue.push(l.id);
  }
  const next = async () => {
    if (linkPrev.running >= 2 || !linkPrev.queue.length) return;
    linkPrev.running++;
    const id = linkPrev.queue.shift();
    try {
      const l = sync.get(id);
      const data = l && !hasPreview(l) ? await fetchPreview(l.url) : null;
      const now = sync.get(id);
      if (data && now && !hasPreview(now)) {
        await sync.save({ id, type: 'link', url: now.url, body: now.body, title: now.title || data.title || '', meta: { ...metaOf(data), tags: now.meta?.tags } });
        if (state.route.tab === 'links') renderLinkItems();
      }
    } finally {
      linkPrev.running--;
      next();
    }
  };
  next();
  next();
}

async function addLink(e) {
  e.preventDefault();
  const urlInput = $('#linkUrl');
  const url = normalizeUrl(urlInput.value);
  if (!url) {
    toast('That does not look like a web link.');
    urlInput.focus();
    return;
  }
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.lastChild.textContent = 'Adding…';
  try {
    clearTimeout(linkPrev.timer);
    const data = linkPrev.url === url && linkPrev.data ? linkPrev.data : await fetchPreview(url);
    const title = $('#linkTitle').value.trim() || data?.title || '';
    const tags = linkPrev.tagEd?.get() || [];
    await sync.save({ type: 'link', url, title, body: $('#linkNote').value.trim(), meta: { ...metaOf(data), tags }, parent: $('#linkFolderPick').value });
    state.linkFilter = 'all';
    renderLinks();
    toast('Link added');
  } finally {
    btn.disabled = false;
  }
}

function editLink(id) {
  const l = sync.get(id);
  if (!l) return;
  const d = $('#linkDialog');
  $('#editUrl').value = l.url;
  $('#editTitle').value = l.title;
  $('#editNote').value = l.body;
  $('#editRefresh').checked = !hasPreview(l);
  const tagEd = tagEditor(l.meta?.tags || [], () => ({ url: $('#editUrl').value, title: $('#editTitle').value, description: l.meta?.description, site: l.meta?.site }));
  fill($('#editTagsBox'), tagEd.node);
  d.returnValue = '';
  d.showModal();
  d.addEventListener('close', async () => {
    if (d.returnValue !== 'save') return;
    const url = normalizeUrl($('#editUrl').value);
    if (!url) return toast('That does not look like a web link.');
    let title = $('#editTitle').value.trim();
    const tags = tagEd.get();
    let meta = l.meta ? { ...l.meta } : undefined;
    if (url !== l.url || $('#editRefresh').checked) {
      const data = await fetchPreview(url);
      if (data) {
        meta = metaOf(data);
        if (!title || url !== l.url) title = title && url === l.url ? title : data.title || title;
      } else if (url !== l.url) {
        meta = undefined;
      }
    }
    await sync.save({ id, type: 'link', url, title, body: $('#editNote').value.trim(), meta: { ...meta, tags } });
    renderLinkItems();
  }, { once: true });
}

async function deleteLink(id) {
  const l = sync.get(id);
  if (!l) return;
  if (!(await confirmDialog('Delete link?', l.title || l.url))) return;
  await sync.remove(id);
  renderLinkItems();
  toast('Link deleted');
}

// ---------- secrets & variables (encrypted on this device) ----------

const vault = { key: null, plain: new Map(), lockTimer: null, editing: null, filter: 'all', folder: 'all', revealed: new Set(), changing: false, renderToken: 0 };
const AUTO_LOCK_MS = 10 * 60 * 1000;

function touchVault() {
  if (!vault.key) return;
  clearTimeout(vault.lockTimer);
  vault.lockTimer = setTimeout(() => lockVault(true), AUTO_LOCK_MS);
}
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, touchVault, { passive: true });

function lockVault(rerender = true) {
  clearTimeout(vault.lockTimer);
  vault.key = null;
  vault.plain.clear();
  vault.revealed.clear();
  vault.editing = null;
  vault.changing = false;
  if (rerender && state.route.tab === 'secrets') renderSecrets();
}

const passInput = (id, label, autocomplete) =>
  [el('label', { for: id, text: label }), el('input', { id, type: 'password', autocomplete, required: true, minlength: 10 })];

// "Generate" button: makes a strong random passphrase, fills both fields and offers to copy it.
function generatorBlock(id1, id2) {
  const out = el('div', { class: 'gen-row', hidden: true });
  const btn = el('button', {
    class: 'btn small',
    type: 'button',
    text: 'Generate a strong passphrase',
    onclick: () => {
      const pass = generatePassphrase();
      $(`#${id1}`).value = pass;
      $(`#${id2}`).value = pass;
      fill(out, 
        el('code', { class: 'gen-out', text: pass }),
        el('button', { class: 'btn small', type: 'button', onclick: () => copyValue(pass) }, icon('copy'), 'Copy'),
        el('p', { class: 'muted small', text: 'Save it now in your password manager, or write it down and keep it safe. It is not stored anywhere else.' }),
      );
      out.hidden = false;
      btn.textContent = 'Generate another';
    },
  });
  return [btn, out];
}

function formError(form, message) {
  const p = form.querySelector('.error');
  p.textContent = message;
  p.hidden = !message;
}

function renderSecrets() {
  state.editor = null;
  const detail = $('#detail');
  const cfg = sync.get(VAULT_ID);

  if (!cfg) {
    const form = el('form', { class: 'vault-card', onsubmit: setupVault },
      icon('key'),
      el('h2', { text: 'Set up Secrets' }),
      el('p', { class: 'muted', text: 'Store API keys, passwords and variables. Choose a vault passphrase: everything is encrypted on your device with it before it is saved, so the server and your Google Drive backups only hold scrambled data.' }),
      ...passInput('vaultPass', 'Vault passphrase (at least 10 characters)', 'new-password'),
      ...passInput('vaultPass2', 'Type it again', 'new-password'),
      ...generatorBlock('vaultPass', 'vaultPass2'),
      el('p', { class: 'warn', text: 'Nobody can recover this passphrase. If you forget it, the secrets cannot be opened. Use a different passphrase from your sign-in password.' }),
      el('p', { class: 'error', role: 'alert', hidden: true }),
      el('button', { class: 'btn primary', type: 'submit', text: 'Create vault' }),
    );
    fill(detail, el('div', { class: 'secrets-page' }, form));
    $('#vaultPass').focus();
    return;
  }

  if (!vault.key) {
    const form = el('form', { class: 'vault-card', onsubmit: unlock },
      icon('lock'),
      el('h2', { text: 'Secrets are locked' }),
      el('label', { for: 'unlockPass', text: 'Vault passphrase' }),
      el('input', { id: 'unlockPass', type: 'password', autocomplete: 'current-password', required: true }),
      el('p', { class: 'error', role: 'alert', hidden: true }),
      el('button', { class: 'btn primary', type: 'submit', text: 'Unlock' }),
      el('p', { class: 'muted small', text: 'Locks again after 10 minutes without activity.' }),
    );
    fill(detail, el('div', { class: 'secrets-page' }, form));
    $('#unlockPass').focus();
    return;
  }

  const editing = vault.editing ? vault.plain.get(vault.editing)?.data : null;
  vault.folder = liveFilter(vault.folder);
  const secretFolder = editing ? (sync.get(editing.folder)?.type === 'folder' ? editing.folder : '') : vault.folder === 'all' ? '' : vault.folder;
  const form = el('form', { class: 'secret-form', id: 'secretForm', onsubmit: saveSecret },
    el('input', { id: 'secretName', type: 'text', placeholder: 'Name, e.g. OPENAI_API_KEY', maxlength: 200, required: true, autocomplete: 'off', spellcheck: false, 'aria-label': 'Name', value: editing?.name || '' }),
    el('select', { id: 'secretKind', 'aria-label': 'Type' },
      el('option', { value: 'secret', text: 'Secret (hidden)', selected: editing ? editing.kind !== 'variable' : true }),
      el('option', { value: 'variable', text: 'Variable (shown)', selected: editing?.kind === 'variable' }),
    ),
    el('textarea', { id: 'secretValue', placeholder: 'Value', required: true, spellcheck: false, autocomplete: 'off', 'aria-label': 'Value', value: editing?.value || '' }),
    el('input', { class: 'note-input', id: 'secretNote', type: 'text', placeholder: 'Note (optional), e.g. where it is used', maxlength: 1000, 'aria-label': 'Note', value: editing?.note || '' }),
    el('label', { class: 'folder-pick note-input' }, icon('folder'), el('select', { id: 'secretFolder', 'aria-label': 'Folder' }, folderOptions(secretFolder))),
    el('div', { class: 'row' },
      el('button', { class: 'btn primary', type: 'submit' }, icon(editing ? 'edit' : 'plus'), editing ? 'Save changes' : 'Add'),
      editing ? el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { vault.editing = null; renderSecrets(); } }) : null,
    ),
  );

  const changeForm = vault.changing
    ? el('form', { class: 'vault-card', onsubmit: changePassphrase },
        el('h2', { text: 'Change vault passphrase' }),
        el('p', { class: 'muted small', text: 'All secrets are encrypted again with the new passphrase. Other devices must unlock with the new one.' }),
        ...passInput('newPass', 'New passphrase', 'new-password'),
        ...passInput('newPass2', 'Type it again', 'new-password'),
        ...generatorBlock('newPass', 'newPass2'),
        el('p', { class: 'error', role: 'alert', hidden: true }),
        el('div', { class: 'row end' },
          el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { vault.changing = false; renderSecrets(); } }),
          el('button', { class: 'btn primary', type: 'submit', text: 'Change passphrase' }),
        ),
      )
    : null;

  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Filter' },
    ['all', 'secret', 'variable'].map((f) =>
      el('button', {
        type: 'button',
        class: `chip${vault.filter === f ? ' on' : ''}`,
        'aria-pressed': String(vault.filter === f),
        text: { all: 'All', secret: 'Secrets', variable: 'Variables' }[f],
        onclick: () => { vault.filter = f; renderSecrets(); },
      }),
    ),
  );

  fill(detail, 
    el('div', { class: 'secrets-page' },
      listHeader('Secrets', el('div', { class: 'head-actions' },
        el('button', { class: 'btn small', type: 'button', text: 'Change passphrase', onclick: () => { vault.changing = true; renderSecrets(); } }),
        el('button', { class: 'btn small', type: 'button', onclick: () => lockVault(true) }, icon('lock'), 'Lock'),
      )),
      changeForm,
      el('p', { class: 'muted small', text: 'Encrypted on this device with your vault passphrase. The server and backups only store scrambled data.' }),
      form,
      el('div', { class: 'links-tools' }, chips, folderFilter(vault.folder, (v) => { vault.folder = v; renderSecrets(); }), searchBox('secrets', 'Search by name or note')),
      el('div', { id: 'secretItems', class: 'secret-list' }),
    ),
  );
  if (editing) $('#secretValue').focus();
  renderSecretItems();
}

async function decryptAll() {
  const items = sync.list('secret');
  for (const it of items) {
    const sig = `${it.version}:${it.updatedAt}:${it.body.length}`;
    if (vault.plain.get(it.id)?.sig === sig) continue;
    try {
      vault.plain.set(it.id, { sig, data: await decrypt(vault.key, it.body) });
    } catch {
      vault.plain.set(it.id, { sig, error: true });
    }
  }
  for (const id of vault.plain.keys()) if (!sync.get(id)) vault.plain.delete(id);
  return items;
}

async function renderSecretItems() {
  const box = $('#secretItems');
  if (!box || !vault.key) return;
  const token = ++vault.renderToken;
  const items = await decryptAll();
  if (token !== vault.renderToken || !vault.key) return;
  const q = (state.query.secrets || '').trim().toLowerCase();
  const rows = items
    .map((it) => ({ it, p: vault.plain.get(it.id) }))
    .filter(({ p }) => {
      if (p.error) return vault.filter === 'all' && vault.folder === 'all' && !q;
      if (vault.filter !== 'all' && (p.data.kind === 'variable' ? 'variable' : 'secret') !== vault.filter) return false;
      if (vault.folder !== 'all' && !inFolder(it, vault.folder)) return false;
      return matches(q, p.data.name, p.data.note);
    })
    .sort((a, b) => (a.p.data?.name || '').localeCompare(b.p.data?.name || ''));

  if (!rows.length) {
    fill(box, el('p', { class: 'empty', text: q || vault.filter !== 'all' ? 'Nothing matches.' : 'No secrets yet. Add one above.' }));
    return;
  }
  fill(box, 
    ...rows.map(({ it, p }) => {
      if (p.error) {
        return el('div', { class: 'secret-row' },
          el('span', { class: 'secret-name', text: 'Cannot be opened' }),
          el('span', { class: 'secret-note', text: 'This item was saved with a different passphrase (maybe changed on another device). Lock and unlock with the newest passphrase.' }),
        );
      }
      const d = p.data;
      const isSecret = d.kind !== 'variable';
      const shown = !isSecret || vault.revealed.has(it.id);
      return el('div', { class: 'secret-row' },
        el('span', { class: 'secret-name' }, d.name, el('span', { class: `badge${isSecret ? ' secret' : ''}`, text: isSecret ? 'Secret' : 'Variable' }), pathOrNone(it)),
        el('div', { class: 'secret-actions' },
          isSecret ? el('button', { class: 'btn', type: 'button', text: shown ? 'Hide' : 'Show', onclick: () => { shown ? vault.revealed.delete(it.id) : vault.revealed.add(it.id); renderSecretItems(); } }) : null,
          el('button', { class: 'icon-btn', type: 'button', title: 'Copy value', 'aria-label': `Copy ${d.name}`, onclick: () => copyValue(d.value) }, icon('copy')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Move to a folder', 'aria-label': `Move ${d.name} to a folder`, onclick: () => moveItem(it.id) }, icon('move')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Edit', 'aria-label': `Edit ${d.name}`, onclick: () => { vault.editing = it.id; renderSecrets(); } }, icon('edit')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Delete', 'aria-label': `Delete ${d.name}`, onclick: () => deleteSecret(it.id, d.name) }, icon('trash')),
        ),
        el('div', { class: `secret-value${shown ? '' : ' masked'}`, text: shown ? d.value : '••••••••••••' }),
        d.note ? el('div', { class: 'secret-note', text: d.note }) : null,
      );
    }),
  );
}

async function copyValue(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast('Copied. Remember to clear it from your clipboard when done.');
  } catch {
    toast('Could not copy on this device.');
  }
}

async function setupVault(e) {
  e.preventDefault();
  const form = e.target;
  const p1 = $('#vaultPass').value;
  const p2 = $('#vaultPass2').value;
  if (p1.length < 10) return formError(form, 'Use at least 10 characters.');
  if (p1 !== p2) return formError(form, 'The two passphrases do not match.');
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Setting up…';
  try {
    await sync.sync(); // make sure no other device created the vault already
    if (sync.get(VAULT_ID)) {
      toast('Secrets were already set up on another device. Unlock with that passphrase.');
      return renderSecrets();
    }
    const { key, body } = await createVault(p1);
    await sync.save({ id: VAULT_ID, type: 'vault', body });
    vault.key = key;
    touchVault();
    renderSecrets();
    toast('Vault created');
  } catch (err) {
    formError(form, err.message);
    btn.disabled = false;
    btn.textContent = 'Create vault';
  }
}

async function unlock(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Unlocking…';
  try {
    vault.key = await unlockVault($('#unlockPass').value, sync.get(VAULT_ID).body);
    touchVault();
    renderSecrets();
  } catch (err) {
    formError(form, err.message);
    btn.disabled = false;
    btn.textContent = 'Unlock';
    $('#unlockPass').select();
  }
}

async function saveSecret(e) {
  e.preventDefault();
  if (!vault.key) return renderSecrets();
  const data = {
    name: $('#secretName').value.trim(),
    kind: $('#secretKind').value === 'variable' ? 'variable' : 'secret',
    value: $('#secretValue').value,
    note: $('#secretNote').value.trim(),
    folder: $('#secretFolder').value,
  };
  if (!data.name) return toast('Give it a name.');
  const body = await encrypt(vault.key, data);
  const id = vault.editing || undefined;
  await sync.save({ ...(id ? { id } : {}), type: 'secret', body });
  vault.editing = null;
  renderSecrets();
  toast(id ? 'Saved' : 'Added');
}

async function deleteSecret(id, name) {
  if (!(await confirmDialog('Delete this?', `"${name}" will be deleted on all your devices.`))) return;
  await sync.remove(id);
  vault.plain.delete(id);
  if (vault.editing === id) vault.editing = null;
  renderSecrets();
  toast('Deleted');
}

async function changePassphrase(e) {
  e.preventDefault();
  const form = e.target;
  const p1 = $('#newPass').value;
  const p2 = $('#newPass2').value;
  if (p1.length < 10) return formError(form, 'Use at least 10 characters.');
  if (p1 !== p2) return formError(form, 'The two passphrases do not match.');
  const items = await decryptAll();
  if (items.some((it) => vault.plain.get(it.id)?.error)) {
    return formError(form, 'Some items cannot be opened with the current passphrase, so the passphrase was not changed.');
  }
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Encrypting…';
  const { key, body } = await createVault(p1);
  for (const it of items) {
    await sync.save({ id: it.id, type: 'secret', body: await encrypt(key, vault.plain.get(it.id).data) });
  }
  await sync.save({ id: VAULT_ID, type: 'vault', body });
  vault.key = key;
  vault.plain.clear();
  vault.changing = false;
  renderSecrets();
  toast('Passphrase changed');
}

sync.addEventListener('vault-replaced', () => lockVault(true));

// ---------- Bangla typing ----------

// Every অ/A button shows the current state.
function showBangla() {
  const on = isBangla();
  for (const b of document.querySelectorAll('.lang-btn')) {
    b.textContent = on ? 'অ' : 'A';
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Bangla typing is on: "amar" → আমার (Ctrl+M to turn off)' : 'Bangla typing (Ctrl+M)';
    b.setAttribute('aria-label', on ? 'Bangla typing on' : 'Bangla typing off');
  }
}

async function switchBangla() {
  const field = document.activeElement;
  try {
    await toggleBangla();
  } catch (err) {
    toast(err.message);
  }
  if (field && field !== document.body && (field.tagName === 'TEXTAREA' || field.tagName === 'INPUT')) field.focus();
}

onBanglaChange((on) => {
  showBangla();
  toast(on ? 'Bangla typing on. Type "amar sonar bangla" and press space.' : 'Bangla typing off');
});
$('#banglaBtn').addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the text box
$('#banglaBtn').addEventListener('click', switchBangla);
document.addEventListener('mousedown', (e) => { if (e.target.closest?.('.lang-btn')) e.preventDefault(); });
showBangla();

// ---------- sync status, menu, login ----------

async function updateSyncBadge(e) {
  const s = e?.detail?.state ?? sync.state;
  const waiting = await sync.pendingCount();
  const btn = $('#syncBtn');
  btn.dataset.state = s;
  const text = {
    idle: waiting ? `${waiting} waiting` : 'Synced',
    syncing: 'Syncing…',
    offline: waiting ? `Offline · ${waiting} waiting` : 'Offline',
    error: 'Sync problem',
    auth: 'Sign in needed',
  }[s];
  $('#syncText').textContent = text;
  btn.title = s === 'error' ? e?.detail?.message || 'Sync problem' : 'Sync now';
  if (s === 'auth') showLogin();
}

function showLogin() {
  $('#app').hidden = true;
  $('#setup').hidden = true;
  $('#login').hidden = false;
  $('#password').focus();
}

// ---------- first start: make the sign-in password and the Secrets passphrase ----------

function fillSetup() {
  $('#setupPass').value = generatePassphrase();
  $('#setupVault').value = generatePassphrase();
}

function showSetup(open) {
  $('#app').hidden = true;
  $('#login').hidden = true;
  $('#setup').hidden = false;
  fillSetup();
  const err = $('#setupError');
  err.hidden = open;
  err.textContent = open ? '' : 'First-run setup closed for safety (it stays open for an hour after the server starts). Restart the server: docker compose restart mimnotes, then reload this page.';
  $('#setupForm button[type="submit"]').disabled = !open;
}

$('#setupNew').addEventListener('click', fillSetup);
for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', () => copyValue($(`#${b.dataset.copy}`).value));
}
$('#setupDownload').addEventListener('click', () => {
  const text = [
    'mimnotes',
    `Address: ${location.origin}`,
    `Made: ${new Date().toLocaleString()}`,
    '',
    `Sign-in password:   ${$('#setupPass').value}`,
    `Secrets passphrase: ${$('#setupVault').value}`,
    '',
    'Keep this file somewhere safe (a password manager is best), then delete it from Downloads.',
    'If the Secrets passphrase is lost, the secrets cannot be opened by anyone.',
  ].join('\n');
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'mimnotes-passwords.txt' });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});

$('#setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#setupError');
  err.hidden = true;
  const pass = $('#setupPass').value.trim();
  const phrase = $('#setupVault').value.trim();
  const fail = (m) => { err.textContent = m; err.hidden = false; };
  if (pass.length < 10 || phrase.length < 10) return fail('Both need at least 10 characters.');
  if (pass === phrase) return fail('Use a different passphrase for Secrets than for signing in.');
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Setting up…';
  try {
    await api.setup(pass);
    await sync.reset();
    await sync.sync();
    if (!sync.get(VAULT_ID)) {
      const { key, body } = await createVault(phrase);
      await sync.save({ id: VAULT_ID, type: 'vault', body });
      vault.key = key;
      touchVault();
    }
    $('#setup').hidden = true;
    $('#setupPass').value = '';
    $('#setupVault').value = '';
    showApp();
    sync.sync();
    toast('All set. Secrets are unlocked for now.');
  } catch (ex) {
    fail(ex instanceof TypeError ? 'Cannot reach the server.' : ex.message);
    btn.disabled = false;
    btn.textContent = 'Start using mimnotes';
  }
});

function showApp() {
  $('#login').hidden = true;
  $('#setup').hidden = true;
  $('#app').hidden = false;
  render();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#loginError');
  err.hidden = true;
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  try {
    await api.login($('#password').value);
    $('#password').value = '';
    showApp();
    await sync.sync();
  } catch (ex) {
    err.textContent = ex instanceof TypeError ? 'Cannot reach the server. Check your connection.' : ex.message;
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$('#syncBtn').addEventListener('click', () => {
  flushEditor();
  if (sync.state === 'auth') return showLogin();
  sync.sync();
});

function describeBackup(b) {
  if (!b) return 'No backup yet';
  return `Last backup ${ago(Date.parse(b.at))} · ${b.notes} notes, ${b.journal} journal, ${b.links} links`;
}

$('#menuBtn').addEventListener('click', async () => {
  const counts = { note: sync.list('note').length, journal: sync.list('journal').length, link: sync.list('link').length, folder: sync.list('folder').length };
  $('#menuStats').textContent = `${counts.note} notes in ${plural(counts.folder, 'folder')} · ${counts.journal} journal entries · ${counts.link} links on this device`;
  $('#menu').showModal();
  try {
    const { data } = await api.me();
    $('#backupInfo').textContent = describeBackup(data.backup);
    showDriveInfo(data.drive);
  } catch {
    $('#backupInfo').textContent = 'Server not reachable';
    $('#driveInfo').textContent = '';
  }
});

// ---------- Google Drive (set up from the app) ----------

function describeDrive(d) {
  if (!d) return 'Unknown';
  if (!d.available) return 'Not available on this server';
  if (!d.connected) return 'Not connected';
  if (d.uploading) return 'Uploading…';
  if (d.lastError && (!d.lastUpload || d.lastErrorAt > d.lastUpload)) return `Upload problem: ${d.lastError}`;
  return d.lastUpload ? `Connected · last upload ${ago(Date.parse(d.lastUpload))}` : 'Connected · first upload soon';
}

function showDriveInfo(d) {
  $('#driveInfo').textContent = describeDrive(d);
  $('#driveBtn').textContent = d?.connected ? 'Manage' : 'Set up';
}

$('#driveBtn').addEventListener('click', async () => {
  $('#menu').close();
  $('#driveDialog').showModal();
  fill($('#driveBody'), el('p', { class: 'muted', text: 'Checking…' }));
  try {
    renderDrive((await api.drive()).data);
  } catch (err) {
    renderDrive(null, err.message);
  }
});

$('#driveDialog').addEventListener('close', () => {
  if (driveFlow.started) api.driveCancel().catch(() => {});
  driveFlow.started = false;
});

const driveFlow = { started: false };

function renderDrive(d, error = '') {
  const body = $('#driveBody');
  const err = el('p', { class: 'error', role: 'alert', text: error, hidden: !error });
  if (!d) return fill(body, err);
  if (!d.available) {
    return fill(body, 
      el('p', { text: 'This server was built without rclone, which does the uploading.' }),
      el('p', { class: 'muted small', text: 'On the server, update and rebuild: git pull, then docker compose up -d --build. Then open this again.' }),
      err,
    );
  }
  if (d.connected) {
    const upload = el('button', { class: 'btn primary', type: 'button', text: d.uploading ? 'Uploading…' : 'Upload now', disabled: d.uploading, onclick: async () => {
      upload.disabled = true;
      upload.textContent = 'Uploading…';
      try { renderDrive((await api.driveUpload()).data); } catch (ex) { renderDrive(d, ex.message); }
    } });
    return fill(body, 
      el('p', { class: 'drive-ok' }, icon('task'), ` Connected. Backups go to the folder "${d.folder}" in your Google Drive.`),
      el('p', { class: 'muted small', text: describeDrive(d) }),
      el('p', { class: 'muted small', text: 'mimnotes can only see the files it puts there (Google "drive.file" access), not the rest of your Drive.' }),
      err,
      el('div', { class: 'row' },
        upload,
        el('button', { class: 'btn danger-text', type: 'button', text: 'Disconnect', onclick: async () => {
          if (!(await confirmDialog('Disconnect Google Drive?', 'New backups stop going to Drive. Files already there stay.', 'Disconnect'))) return;
          try { renderDrive((await api.driveDisconnect()).data); } catch (ex) { renderDrive(d, ex.message); }
        } }),
      ),
    );
  }

  // Not connected: three steps.
  const paste = el('input', { id: 'drivePaste', type: 'url', placeholder: 'http://127.0.0.1:53682/?state=…&code=…', autocomplete: 'off', spellcheck: false, 'aria-label': 'Address of the page Google opened' });
  const finish = el('button', { class: 'btn primary', type: 'button', text: 'Finish', disabled: true, onclick: async () => {
    finish.disabled = true;
    finish.textContent = 'Connecting…';
    try {
      const { data } = await api.driveFinish(paste.value);
      driveFlow.started = false;
      toast('Google Drive connected');
      renderDrive(data);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      finish.disabled = false;
      finish.textContent = 'Finish';
    }
  } });
  paste.addEventListener('input', () => { finish.disabled = !paste.value.includes('code='); });
  paste.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!finish.disabled) finish.click(); } });
  const linkBox = el('div', { class: 'drive-link', hidden: true });
  const start = el('button', { class: 'btn primary', type: 'button', text: 'Open Google sign-in', onclick: async () => {
    // Open the window now (in the click), so pop-up blockers allow it; point it at Google once known.
    const win = window.open('', '_blank');
    start.disabled = true;
    start.textContent = 'Starting…';
    err.hidden = true;
    try {
      const { data } = await api.driveConnect();
      driveFlow.started = true;
      if (win) { win.opener = null; win.location.href = data.url; }
      fill(linkBox, el('a', { href: data.url, target: '_blank', rel: 'noopener noreferrer', text: 'Sign-in did not open? Tap here.' }));
      linkBox.hidden = false;
      start.textContent = 'Open it again';
      paste.focus();
    } catch (ex) {
      win?.close();
      err.textContent = ex.message;
      err.hidden = false;
      start.textContent = 'Open Google sign-in';
    } finally {
      start.disabled = false;
    }
  } });
  fill(body, 
    el('p', { class: 'muted small', text: 'Nightly backups (all notes, journal and links; secrets stay encrypted) are copied to a folder in your Google Drive. 30 days are kept.' }),
    el('ol', { class: 'drive-steps' },
      el('li', {}, el('strong', { text: 'Sign in to Google' }), el('div', { class: 'row' }, start), linkBox),
      el('li', {}, el('strong', { text: 'Press Allow.' }), ' Google then opens a page that ', el('em', { text: 'does not load' }), ' ("This site can\'t be reached"). That is expected.'),
      el('li', {}, el('strong', { text: 'Copy that page\'s address' }), ' from the address bar (it starts with http://127.0.0.1:53682) and paste it here:', paste),
    ),
    err,
    el('div', { class: 'row end' }, finish),
  );
}

$('#backupBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Backing up…';
  try {
    flushEditor();
    await sync.sync();
    const { data } = await api.backup();
    $('#backupInfo').textContent = describeBackup(data.backup);
    showDriveInfo(data.drive);
    toast(data.drive?.connected ? 'Backup saved. Copying it to Google Drive now.' : 'Backup saved on the server. Set up Google Drive to keep a copy there.');
  } catch (ex) {
    toast(`Backup failed: ${ex.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Back up now';
  }
});

$('#logoutBtn').addEventListener('click', async () => {
  flushEditor();
  await sync.sync();
  const waiting = await sync.pendingCount();
  const msg = waiting
    ? `${waiting} change(s) have not reached the server yet and will be lost on this device.`
    : 'Your notes stay safe on the server. This device forgets them until you sign in again.';
  $('#menu').close();
  if (!(await confirmDialog('Sign out?', msg, 'Sign out'))) return;
  try { await api.logout(); } catch { /* offline: still clear locally */ }
  lockVault(false);
  await sync.reset();
  showLogin();
});

let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  $('#installBtn').hidden = false;
});
$('#installBtn').addEventListener('click', async () => {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null;
  $('#installBtn').hidden = true;
});

// ---------- layout: list width, hidden list, menu position ----------

const LIST_MIN = 220;
const LIST_MAX = 620;

function applyLayout() {
  const shell = $('#app');
  const width = Number(localStorage.getItem('mimnotes.listWidth')) || 320;
  shell.style.setProperty('--list-w', `${Math.min(LIST_MAX, Math.max(LIST_MIN, width))}px`);
  const hidden = localStorage.getItem('mimnotes.listHidden') === '1';
  shell.classList.toggle('list-hidden', hidden);
  const top = localStorage.getItem('mimnotes.topNav') === '1';
  shell.classList.toggle('top-nav', top);
  $('#layoutBtn').textContent = top ? 'Menu on the side' : 'Menu at top';
  const btn = $('#listBtn');
  if (btn) {
    const label = hidden ? 'Show the list' : 'Hide the list';
    fill(btn, icon('sidebar'));
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(hidden));
  }
}

$('#layoutBtn').addEventListener('click', () => {
  localStorage.setItem('mimnotes.topNav', localStorage.getItem('mimnotes.topNav') === '1' ? '0' : '1');
  applyLayout();
});

// Drag the divider to resize the list. Double-click (or Enter) hides/shows it; arrow keys resize.
(function listResizer() {
  const bar = $('#listResizer');
  let startX = 0;
  let startW = 0;
  const setWidth = (w) => {
    const clamped = Math.round(Math.min(LIST_MAX, Math.max(LIST_MIN, w)));
    localStorage.setItem('mimnotes.listWidth', String(clamped));
    $('#app').style.setProperty('--list-w', `${clamped}px`);
  };
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || $('#app').classList.contains('list-hidden')) return;
    startX = e.clientX;
    startW = $('#listPane').getBoundingClientRect().width;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
    document.body.classList.add('resizing');
  });
  bar.addEventListener('pointermove', (e) => {
    if (bar.hasPointerCapture(e.pointerId)) setWidth(startW + e.clientX - startX);
  });
  const end = (e) => {
    if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId);
    bar.classList.remove('dragging');
    document.body.classList.remove('resizing');
  };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
  bar.addEventListener('dblclick', toggleList);
  bar.addEventListener('keydown', (e) => {
    const w = $('#listPane').getBoundingClientRect().width;
    if (e.key === 'ArrowLeft') setWidth(w - 24);
    else if (e.key === 'ArrowRight') setWidth(w + 24);
    else if (e.key === 'Enter' || e.key === ' ') toggleList();
    else return;
    e.preventDefault();
  });
})();
applyLayout();

// ---------- collapsible sidebar ----------

function applyRail() {
  const collapsed = localStorage.getItem('mimnotes.railCollapsed') === '1';
  $('#app').classList.toggle('rail-collapsed', collapsed);
  const btn = $('#railToggle');
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-expanded', String(!collapsed));
}
$('#railToggle').addEventListener('click', () => {
  const collapsed = localStorage.getItem('mimnotes.railCollapsed') === '1';
  localStorage.setItem('mimnotes.railCollapsed', collapsed ? '0' : '1');
  applyRail();
});
applyRail();

// ---------- import ----------

const importState = { items: [], busy: false, lastInput: null };

$('#importBtn').addEventListener('click', () => {
  $('#menu').close();
  importState.items = [];
  importState.lastInput = null;
  $('#importSummary').hidden = true;
  $('#importGo').disabled = true;
  $('#importGo').textContent = 'Import';
  $('#importFiles').value = '';
  $('#importFolder').value = '';
  // Folder picking is not available in phone browsers.
  $('#importFolderLabel').hidden = /Android|iPhone|iPad/i.test(navigator.userAgent);
  $('#importDialog').showModal();
});

async function onImportPick(input) {
  const files = [...input.files];
  if (!files.length) return;
  importState.lastInput = input;
  const summary = $('#importSummary');
  summary.hidden = false;
  summary.textContent = `Reading ${files.length} file(s)…`;
  $('#importGo').disabled = true;
  try {
    const { items, report } = await parseFiles(files, { journal: $('#importJournal').checked, folders: $('#importFolders').checked });
    importState.items = items;
    const notes = items.filter((i) => i.type === 'note').length;
    const days = items.filter((i) => i.type === 'journal').length;
    const folderCount = new Set(items.filter((i) => i.folders?.length).map((i) => i.folders.join('/'))).size;
    const skipped = [];
    if (report.media) skipped.push(`${report.media} photo/attachment file(s)`);
    if (report.other) skipped.push(`${report.other} other file(s)`);
    fill(summary, 
      el('strong', { text: `Found ${notes} note(s)${folderCount ? ` in ${plural(folderCount, 'folder')}` : ''} and ${days} journal entr${days === 1 ? 'y' : 'ies'}.` }),
      skipped.length ? el('div', { class: 'muted', text: `Skipped ${skipped.join(' and ')}.` }) : null,
      report.errors.length ? el('div', { class: 'error', text: `${report.errors.length} file(s) could not be read:` }) : null,
      report.errors.length ? el('ul', {}, report.errors.slice(0, 20).map((m) => el('li', { text: m }))) : null,
      items.length
        ? el('ul', {},
            items.slice(0, 8).map((i) => el('li', { text: i.type === 'journal' ? `Journal ${i.day}` : [...(i.folders || []), i.title].join(' / ') })),
            items.length > 8 ? el('li', { text: `…and ${items.length - 8} more` }) : null)
        : null,
    );
    $('#importGo').disabled = !items.length;
  } catch (err) {
    summary.textContent = `Could not read the files: ${err.message}`;
  }
}
$('#importFiles').addEventListener('change', (e) => onImportPick(e.target));
$('#importFolder').addEventListener('change', (e) => onImportPick(e.target));
for (const id of ['#importJournal', '#importFolders']) {
  $(id).addEventListener('change', () => {
    if (importState.lastInput) onImportPick(importState.lastInput);
  });
}

// Turns a list of folder names into a parent id, creating folders as needed. A name that matches a note
// at the same level puts the rest under that note as sub-notes (Notion sub-pages, Obsidian folder notes,
// Logseq "a/b" pages). Under a note, a missing name becomes an empty note, since notes hold notes, not folders.
function folderResolver() {
  const cache = new Map();
  const same = (a, b) => noteTitle(a).toLowerCase() === b.toLowerCase();
  return async (names) => {
    let parent = '';
    let key = '';
    for (const name of names) {
      key += `\u0000${name.toLowerCase()}`;
      if (cache.has(key)) { parent = cache.get(key); continue; }
      const here = (i) => (i.parent || '') === parent;
      const found = sync.list('folder').find((f) => here(f) && same(f, name))
        || sync.list('note').find((n) => here(n) && same(n, name));
      const type = sync.get(parent)?.type === 'note' ? 'note' : 'folder';
      parent = found ? found.id : (await sync.save({ type, title: name, body: '', parent })).id;
      cache.set(key, parent);
    }
    return parent;
  };
}

$('#importGo').addEventListener('click', async () => {
  if (importState.busy || !importState.items.length) return;
  importState.busy = true;
  const btn = $('#importGo');
  btn.disabled = true;
  const keyOf = (path, title, body) => `${path.toLowerCase()}\u0000${title.toLowerCase()}\u0000${body}`;
  const seen = new Set(sync.list('note').map((n) => keyOf(pathLabel(n), noteTitle(n), n.body)));
  const placeOf = folderResolver();
  let added = 0;
  let same = 0;
  let merged = 0;
  let moved = 0;
  const total = importState.items.length;
  try {
    // Outer notes first, so a page exists before the sub-pages that go under it.
    const ordered = [...importState.items].sort((a, b) => (a.folders?.length || 0) - (b.folders?.length || 0));
    for (const [i, item] of ordered.entries()) {
      if (i % 10 === 0) btn.textContent = `Importing ${i + 1} of ${total}…`;
      if (item.type === 'journal') {
        const existing = sync.list('journal').filter((j) => j.day === item.day).sort((a, b) => a.createdAt - b.createdAt)[0];
        if (existing) {
          if (existing.body.includes(item.body.trim())) { same++; continue; }
          await sync.save({ id: existing.id, type: 'journal', day: item.day, body: `${existing.body.trimEnd()}\n\n---\n\n${item.body}` });
          merged++;
        } else {
          await sync.save({ type: 'journal', day: item.day, title: '', body: item.body, createdAt: dayDate(item.day).getTime() });
          added++;
        }
        continue;
      }
      const parent = await placeOf(item.folders || []);
      const key = keyOf(parent ? pathLabel({ id: '', type: 'note', parent }) : '', item.title, item.body);
      if (seen.has(key)) { same++; continue; } // already imported earlier
      seen.add(key);
      // Imported earlier without folders: move that note into its folder instead of adding a copy.
      const flat = parent && sync.list('note').find((n) => !n.parent && n.body === item.body && noteTitle(n).toLowerCase() === item.title.toLowerCase());
      if (flat) {
        await sync.save({ id: flat.id, type: 'note', parent });
        moved++;
        continue;
      }
      const fields = { type: 'note', title: item.title, body: item.body, parent };
      if (item.createdAt && item.createdAt < Date.now()) fields.createdAt = item.createdAt;
      await sync.save(fields);
      added++;
    }
    const parts = [`Imported ${added}`];
    if (moved) parts.push(`moved ${moved} existing note(s) into their folders`);
    if (merged) parts.push(`added ${merged} to existing journal days`);
    if (same) parts.push(`skipped ${same} already here`);
    toast(`${parts.join(', ')}.`);
    $('#importDialog').close();
    sync.sync();
    render();
  } catch (err) {
    toast(`Import stopped: ${err.message}`);
  } finally {
    importState.busy = false;
    btn.textContent = 'Import';
    btn.disabled = false;
  }
});

// ---------- startup ----------

sync.addEventListener('state', updateSyncBadge);
sync.addEventListener('notice', (e) => toast(e.detail.message));
sync.addEventListener('change', (e) => {
  updateSyncBadge();
  if (!e.detail.remote) return;
  const ed = state.editor;
  if (ed && e.detail.ids.includes(ed.id) && !ed.dirty) {
    const item = sync.get(ed.id);
    if (!item) {
      toast('This item was deleted on another device.');
      state.editor = null;
      return go(state.route.tab, null, true);
    }
    const ta = $('#bodyInput');
    if (ta && document.activeElement !== ta && document.activeElement !== $('#titleInput')) {
      state.editor = null;
      renderDetail();
    }
  }
  if (state.route.tab === 'links') renderLinkItems();
  else if (state.route.tab === 'secrets') {
    if (e.detail.ids.includes(VAULT_ID) && !vault.key) renderSecrets();
    else renderSecretItems();
  }
  else refreshList();
});

window.addEventListener('online', () => sync.sync());
window.addEventListener('offline', () => updateSyncBadge({ detail: { state: 'offline' } }));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushEditor();
  else sync.sync();
});
window.addEventListener('pagehide', flushEditor);
setInterval(() => document.visibilityState === 'visible' && sync.sync(), 30_000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

(async function start() {
  await sync.load();
  let signedIn = false;
  try {
    await api.me();
    signedIn = true;
  } catch (err) {
    // Offline with data on the device: let the user keep working.
    if (!(err instanceof AuthError) && sync.items.size) signedIn = true;
  }
  if (!signedIn) {
    try {
      const { data } = await api.setupStatus();
      if (data.needed) return showSetup(data.open);
    } catch { /* offline: show sign-in */ }
    return showLogin();
  }
  showApp();
  sync.sync();
  checkReminders();
})();
