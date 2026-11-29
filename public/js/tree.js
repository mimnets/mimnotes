// Folder tree queries: where an item lives, its folders, folder pickers.
import { sync, vault } from './core.js';
import { $, el, icon, noteTitle } from './ui.js';

// Each page has its own folders: a folder belongs to one space (meta.space: notes, links, files or
// secrets; none = notes, from before spaces) and only holds that space's items and folders. Folders can
// hold folders, and a note can hold sub-notes. A secret's folder is kept inside its encrypted data.
// An item in a folder of another space (an old app version put it there) is shown at the top level. Items whose folder is gone (deleted on another device)
// or that point at each other in a loop are shown at the top level.
export const byTitle = (a, b) => noteTitle(a).localeCompare(noteTitle(b), undefined, { numeric: true, sensitivity: 'base' });

// Folders and notes: the order set by dragging first, then the ones without an order A–Z.
export const folderOrder = (f) => (Number.isFinite(f.meta?.order) ? f.meta.order : null);
export function byPosition(a, b) {
  const oa = folderOrder(a);
  const ob = folderOrder(b);
  if (oa !== null && ob !== null && oa !== ob) return oa - ob;
  if ((oa === null) !== (ob === null)) return oa === null ? 1 : -1;
  return byTitle(a, b);
}

export const SPACES = ['notes', 'links', 'files', 'secrets'];
const TYPE_SPACE = { note: 'notes', link: 'links', file: 'files', secret: 'secrets' };
export const folderSpace = (f) => (SPACES.includes(f?.meta?.space) ? f.meta.space : 'notes');
export const spaceOf = (item) => (item.type === 'folder' ? folderSpace(item) : TYPE_SPACE[item.type] || '');
export const foldersIn = (space) => sync.list('folder').filter((f) => folderSpace(f) === space);

export function rawParent(item) {
  if (item.type === 'secret') return vault.plain.get(item.id)?.data?.folder || '';
  return item.parent || '';
}

// Folders hold the items and folders of their own space; notes hold sub-notes.
const validParent = (child, p) => !!p && ((p.type === 'folder' && folderSpace(p) === spaceOf(child)) || (p.type === 'note' && child.type === 'note'));

// The folders (and parent notes) above an item, outermost first. [] means top level.
export function ancestors(item) {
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

export const parentId = (item) => ancestors(item).at(-1)?.id || '';

export const pathLabel = (item) => ancestors(item).map(noteTitle).join(' / ');

// fid '' = not in a folder; otherwise the folder or any folder inside it.
export const inFolder = (item, fid) => (fid === '' ? parentId(item) === '' : ancestors(item).some((a) => a.id === fid));

// The folder tree of one space, with the number of that space's items in each folder.
export function buildTree(space = 'notes') {
  const kids = new Map();
  const empty = () => ({ folders: [], notes: [], links: 0, secrets: 0, files: 0 });
  const slot = (id) => kids.get(id) || kids.set(id, empty()).get(id);
  for (const f of foldersIn(space)) slot(parentId(f)).folders.push(f);
  if (space === 'notes') for (const n of sync.list('note')) slot(parentId(n)).notes.push(n);
  if (space === 'links') for (const l of sync.list('link')) slot(parentId(l)).links++;
  if (space === 'files') for (const x of sync.list('file')) slot(parentId(x)).files++;
  if (space === 'secrets' && vault.key) for (const s of sync.list('secret')) if (vault.plain.get(s.id)?.data) slot(parentId(s)).secrets++;
  for (const k of kids.values()) {
    k.folders.sort(byPosition);
    k.notes.sort(byPosition); // notes can be put in order by hand too
  }
  const get = (id) => kids.get(id) || empty();
  const count = (id) => {
    const k = get(id);
    return k.notes.length + k.links + k.secrets + k.files + k.folders.reduce((n, f) => n + count(f.id), 0)
      + k.notes.reduce((n, x) => n + count(x.id), 0);
  };
  return { get, count };
}

export let openSet;

try { openSet = new Set(JSON.parse(localStorage.getItem('mimnotes.open') || '[]')); } catch { openSet = new Set(); }

export function setOpen(id, on) {
  if (on) openSet.add(id);
  else openSet.delete(id);
  localStorage.setItem('mimnotes.open', JSON.stringify([...openSet].filter((x) => sync.get(x))));
}

// <option>s for a folder picker, indented to show the tree.
export function folderOptions(selected, { all = false, space = 'notes' } = {}) {
  const tree = buildTree(space);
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

// A folder filter that points at a deleted folder (or one of another space) goes back to "All".
export const liveFilter = (v, space) => (v === 'all' || v === '' || (sync.get(v)?.type === 'folder' && folderSpace(sync.get(v)) === space) ? v : 'all');

$('#moveFilter').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (!e.target.value.trim()) return;
  const opts = [...document.querySelectorAll('#moveList .move-opt')];
  (opts[1] || opts[0])?.click(); // first match (the top level is always listed first)
});

export const pathOrNone = (item) => {
  const p = parentId(item) ? [...ancestors(item)].map(noteTitle).join(' / ') : '';
  return p ? el('span', { class: 'item-path' }, ' · ', icon('folder'), p) : null;
};

// ---------- readable addresses: #/notes/shopping-list-3f335c27, #/journal/2026-11-28 ----------
// The title is for people; the short id at the end finds the note (titles repeat and change).
// Old addresses with the full id keep working. The part after # never reaches the server.

const alnum = (id) => id.replace(/[^A-Za-z0-9]/g, '');
const shortId = (id) => alnum(id).slice(0, 8);

export function slugify(title) {
  const s = (title || '').normalize('NFC').toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-') // keeps Bangla and other scripts, with their vowel signs
    .replace(/^-+|-+$/g, '');
  return [...s].slice(0, 60).join('').replace(/-+$/, '') || 'untitled';
}

const earliestOfDay = (day) => sync.list('journal').filter((j) => j.day === day).sort((a, b) => a.createdAt - b.createdAt)[0];

// The address part after #/<tab>/ for an item, or the encoded id when the item is not known yet.
export function routeSlug(tab, id) {
  const item = sync.get(id);
  if (tab === 'notes' && item?.type === 'note') {
    const short = shortId(id);
    const clash = short.length < 8 || sync.list('note').some((n) => n.id !== id && shortId(n.id) === short);
    return encodeURIComponent(`${slugify(noteTitle(item))}-${clash ? alnum(id) : short}`);
  }
  if (tab === 'journal' && item?.type === 'journal' && item.day) {
    return earliestOfDay(item.day)?.id === id ? item.day : `${item.day}-${shortId(id)}`;
  }
  return encodeURIComponent(id);
}

export const routeHash = (tab, id) => `#/${tab}${id ? `/${routeSlug(tab, id)}` : ''}`;

// Address part (decoded) back to an item id. Unknown ones come back unchanged.
export function resolveRoute(tab, part) {
  if (!part || sync.items.has(part)) return part;
  if (tab === 'journal') {
    const m = part.match(/^(\d{4}-\d{2}-\d{2})(?:-([A-Za-z0-9]+))?$/);
    if (m) {
      const hit = m[2] ? sync.list('journal').find((j) => j.day === m[1] && shortId(j.id) === m[2]) : earliestOfDay(m[1]);
      if (hit) return hit.id;
    }
    return part;
  }
  const tail = part.split('-').pop();
  if (tab === 'notes' && /^[A-Za-z0-9]{8,}$/.test(tail)) {
    const hit = sync.list('note').find((n) => (tail.length === 8 ? shortId(n.id) === tail : alnum(n.id) === tail));
    if (hit) return hit.id;
  }
  return part;
}
