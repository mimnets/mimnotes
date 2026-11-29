// Order by hand, for folders and for notes: drag by the grip up or down (a folder onto another folder
// puts it inside; a note onto a folder moves it there), or Move up / Move down in the ⋯ menu, or the
// arrow keys on a grip. The order is saved on each item (meta.order) and syncs; items without one come
// after the ordered ones, A–Z. Pointer events, so the same code works with a mouse, a pen and a finger.
import { sync } from './core.js';
import { render } from './app.js';
import { ancestors, buildTree, folderOrder, folderSpace, parentId, setOpen } from './tree.js';
import { $, noteTitle, toast } from './ui.js';

// The folders next to each other in `parent` ('' = top level) of one space.
const siblings = (parent, space = parent ? folderSpace(sync.get(parent)) : 'notes') => buildTree(space).get(parent).folders;
// The notes next to each other in `parent` (a folder, a note for sub-notes, or '' = top level).
const noteSiblings = (parent) => buildTree('notes').get(parent).notes;
// The items next to `item`, folders or notes.
const levelOf = (item, parent = parentId(item)) => (item.type === 'note' ? noteSiblings(parent) : siblings(parent, folderSpace(item)));

// Can `id` go inside `parent` ('' = top level)? Not into itself or into anything inside it; a note only
// into a Notes folder or under another note, a folder only into a folder.
function allowedIn(id, parent) {
  if (!parent) return true;
  const p = sync.get(parent);
  if (!p || p.id === id || ancestors(p).some((a) => a.id === id)) return false;
  const item = sync.get(id);
  if (item?.type === 'note') return p.type === 'note' || (p.type === 'folder' && folderSpace(p) === 'notes');
  return p.type === 'folder';
}

// Order for a folder added at the bottom of `parent`: null when the folders there are still A–Z.
export function bottomOrder(parent, exceptId = null, space = undefined) {
  const orders = siblings(parent, space).filter((f) => f.id !== exceptId).map(folderOrder).filter((o) => o !== null);
  return orders.length ? Math.max(...orders) + 1 : null;
}

// Put folder or note `id` in `parent` at `index` among its kind there, and number them all 1, 2, 3…
export async function placeItem(id, parent, index) {
  const item = sync.get(id);
  if (!item || (item.type !== 'folder' && item.type !== 'note')) return;
  if (!allowedIn(id, parent)) return toast(item.type === 'note' ? 'A note cannot go under itself.' : 'A folder cannot go inside itself.');
  const list = levelOf(item, parent).filter((x) => x.id !== id);
  list.splice(Math.max(0, Math.min(index, list.length)), 0, item);
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    const moving = x.id === id && (x.parent || '') !== parent;
    if (folderOrder(x) === i + 1 && !moving) continue;
    await sync.save({ id: x.id, type: x.type, ...(x.id === id ? { parent } : {}), meta: { ...(x.meta || {}), order: i + 1 } });
  }
  if (parent) setOpen(parent, true);
  render();
}
export const placeFolder = placeItem;

export async function moveFolderBy(id, delta) {
  const item = sync.get(id);
  if (!item) return;
  const parent = parentId(item);
  const list = levelOf(item);
  const i = list.findIndex((x) => x.id === id);
  const to = i + delta;
  if (i < 0 || to < 0 || to >= list.length) return;
  await placeItem(id, parent, to);
}

// Back to A–Z for the folders (or notes) next to `id`.
export async function sortLevel(id) {
  const item = sync.get(id);
  if (!item) return;
  for (const x of levelOf(item)) {
    if (folderOrder(x) === null) continue;
    const { order, ...rest } = x.meta || {};
    await sync.save({ id: x.id, type: x.type, meta: rest });
  }
  render();
  toast(item.type === 'note' ? 'Notes sorted A–Z' : 'Folders sorted A–Z');
}

export function canMove(id, delta) {
  const item = sync.get(id);
  const list = item ? levelOf(item) : [];
  const i = list.findIndex((x) => x.id === id);
  return i >= 0 && i + delta >= 0 && i + delta < list.length;
}

// Is the level of `id` in a hand-set order (so "Sort A–Z" makes sense)?
export const isOrdered = (id) => { const item = sync.get(id); return !!item && levelOf(item).some((x) => folderOrder(x) !== null); };

// ---------- dragging ----------

let drag = null;
let justDragged = false;
const DROP = ['drop-before', 'drop-after', 'drop-inside'];
const ROWS = '#listPane .tree-row.folder, #listPane .tree-row.note';

function clearMarks() {
  document.querySelectorAll('.tree-row.drop-before, .tree-row.drop-after, .tree-row.drop-inside').forEach((r) => r.classList.remove(...DROP));
}

// Where would the dragged item land if dropped at (x, y)? { row, where: before|after|inside, targetId } or null.
// A folder: onto folder rows (top/bottom = next to it, middle = inside). A note: next to other notes, or
// onto a folder row = into that folder.
function targetAt(x, y) {
  const row = document.elementFromPoint(x, y)?.closest(ROWS);
  const tid = row?.dataset.id;
  if (!tid || tid === drag.id) return null;
  const onFolder = row.classList.contains('folder');
  const r = row.getBoundingClientRect();
  const rel = (y - r.top) / r.height;
  if (drag.type === 'folder') {
    if (!onFolder || !allowedIn(drag.id, tid)) return null;
    const where = rel < 0.3 ? 'before' : rel > 0.7 ? 'after' : 'inside';
    if (where !== 'inside' && !allowedIn(drag.id, parentId(sync.get(tid)))) return null;
    return { row, where, targetId: tid };
  }
  if (onFolder) return allowedIn(drag.id, tid) ? { row, where: 'inside', targetId: tid } : null;
  if (!allowedIn(drag.id, parentId(sync.get(tid)))) return null;
  return { row, where: rel < 0.5 ? 'before' : 'after', targetId: tid };
}

function autoScroll() {
  if (!drag?.active) return;
  const pane = $('#listPane');
  const r = pane.getBoundingClientRect();
  const edge = 48;
  if (drag.y < r.top + edge) pane.scrollTop -= Math.ceil((r.top + edge - drag.y) / 4);
  else if (drag.y > r.bottom - edge) pane.scrollTop += Math.ceil((drag.y - (r.bottom - edge)) / 4);
  drag.frame = requestAnimationFrame(autoScroll);
}

function onMove(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.y = e.clientY;
  if (!drag.active) {
    if (Math.abs(e.clientY - drag.startY) < 5) return;
    drag.active = true;
    drag.row.classList.add('dragging');
    document.body.classList.add('drag-active');
    drag.frame = requestAnimationFrame(autoScroll);
  }
  clearMarks();
  drag.target = targetAt(e.clientX, e.clientY);
  if (drag.target) drag.target.row.classList.add(`drop-${drag.target.where}`);
}

function endDrag(apply) {
  if (!drag) return;
  const d = drag;
  drag = null;
  cancelAnimationFrame(d.frame);
  clearMarks();
  d.row.classList.remove('dragging');
  document.body.classList.remove('drag-active');
  if (d.active) { justDragged = true; setTimeout(() => { justDragged = false; }, 0); }
  if (!apply || !d.active || !d.target) return;
  const t = sync.get(d.target.targetId);
  const item = sync.get(d.id);
  if (!t || !item) return;
  if (d.target.where === 'inside') {
    placeItem(d.id, t.id, Infinity);
    toast(`Moved into ${noteTitle(t)}`);
    return;
  }
  const parent = parentId(t);
  const list = levelOf(item, parent).filter((x) => x.id !== d.id);
  const i = list.findIndex((x) => x.id === t.id);
  placeItem(d.id, parent, d.target.where === 'before' ? i : i + 1);
}

// Start on the grip (any pointer), or with a mouse or pen anywhere on the name. On touch the name is
// left alone, so a swipe still scrolls the list and a tap still opens.
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const grip = e.target.closest?.('.tree-grip');
  const name = !grip && e.pointerType !== 'touch' ? e.target.closest?.('#listPane .tree-main') : null;
  const handle = grip || name;
  const row = handle?.closest('.tree-row.folder, .tree-row.note');
  if (!row) return;
  e.preventDefault(); // no text selection while dragging; a click still opens
  handle.setPointerCapture(e.pointerId);
  drag = { id: row.dataset.id, type: row.classList.contains('note') ? 'note' : 'folder', row, pointerId: e.pointerId, startY: e.clientY, y: e.clientY, active: false, target: null, frame: 0 };
});
// The browser's own link dragging would take over (and cancel ours): rows are moved by the code above.
document.addEventListener('dragstart', (e) => { if (e.target.closest?.('#listPane .tree-row')) e.preventDefault(); });
// After a real drag, the release must not also open the note or select the folder.
document.addEventListener('click', (e) => {
  if (!justDragged || !e.target.closest?.('#listPane .tree-row')) return;
  justDragged = false;
  e.preventDefault();
  e.stopPropagation();
}, true);
document.addEventListener('pointermove', onMove);
document.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.pointerId) endDrag(true); });
document.addEventListener('pointercancel', () => endDrag(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && drag) endDrag(false);
  // Keyboard: arrow keys on a grip move that folder or note.
  const grip = e.target.closest?.('.tree-grip');
  if (!grip || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const id = grip.closest('.tree-row')?.dataset.id;
  moveFolderBy(id, e.key === 'ArrowUp' ? -1 : 1).then(() => $(`#listPane .tree-row[data-id="${id}"] .tree-grip`)?.focus());
});
