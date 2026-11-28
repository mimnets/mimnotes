// Folder order: drag a folder by its grip up or down (or onto another folder to put it inside),
// or use Move up / Move down in its ⋯ menu. The order is saved on each folder (meta.order) and syncs.
// Pointer events, so the same code works with a mouse, a pen and a finger.
import { sync } from './core.js';
import { renderNotesList } from './notes.js';
import { ancestors, buildTree, folderOrder, parentId, setOpen } from './tree.js';
import { $, noteTitle, toast } from './ui.js';

const siblings = (parent) => buildTree().get(parent).folders;

// Can `id` go inside `parent` ('' = top level)? Not into itself or into a folder inside it.
function allowedIn(id, parent) {
  if (!parent) return true;
  const p = sync.get(parent);
  return !!p && p.id !== id && !ancestors(p).some((a) => a.id === id);
}

// Order for a folder added at the bottom of `parent`: null when the folders there are still A–Z.
export function bottomOrder(parent, exceptId = null) {
  const orders = siblings(parent).filter((f) => f.id !== exceptId).map(folderOrder).filter((o) => o !== null);
  return orders.length ? Math.max(...orders) + 1 : null;
}

// Put folder `id` in `parent` at `index` among the folders there, and number them all 1, 2, 3…
export async function placeFolder(id, parent, index) {
  const f = sync.get(id);
  if (!f || f.type !== 'folder') return;
  if (!allowedIn(id, parent)) return toast('A folder cannot go inside itself.');
  const list = siblings(parent).filter((x) => x.id !== id);
  list.splice(Math.max(0, Math.min(index, list.length)), 0, f);
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    const moving = x.id === id && (x.parent || '') !== parent;
    if (folderOrder(x) === i + 1 && !moving) continue;
    await sync.save({ id: x.id, type: 'folder', ...(x.id === id ? { parent } : {}), meta: { ...(x.meta || {}), order: i + 1 } });
  }
  if (parent) setOpen(parent, true);
  renderNotesList();
}

export async function moveFolderBy(id, delta) {
  const f = sync.get(id);
  if (!f) return;
  const parent = parentId(f);
  const i = siblings(parent).findIndex((x) => x.id === id);
  const to = i + delta;
  if (i < 0 || to < 0 || to >= siblings(parent).length) return;
  await placeFolder(id, parent, to);
}

// Back to A–Z for the folders next to `id`.
export async function sortLevel(id) {
  const parent = parentId(sync.get(id));
  for (const x of siblings(parent)) {
    if (folderOrder(x) === null) continue;
    const { order, ...rest } = x.meta || {};
    await sync.save({ id: x.id, type: 'folder', meta: rest });
  }
  renderNotesList();
  toast('Folders sorted A–Z');
}

export function canMove(id, delta) {
  const f = sync.get(id);
  const list = f ? siblings(parentId(f)) : [];
  const i = list.findIndex((x) => x.id === id);
  return i >= 0 && i + delta >= 0 && i + delta < list.length;
}

// ---------- dragging ----------

let drag = null;
const DROP = ['drop-before', 'drop-after', 'drop-inside'];

function clearMarks() {
  document.querySelectorAll('.tree-row.drop-before, .tree-row.drop-after, .tree-row.drop-inside').forEach((r) => r.classList.remove(...DROP));
}

// Where would the folder land if dropped at (x, y)? { row, where: before|after|inside, folderId } or null.
function targetAt(x, y) {
  const row = document.elementFromPoint(x, y)?.closest('#listPane .tree-row.folder');
  const tid = row?.dataset.id;
  if (!tid || tid === drag.id || !allowedIn(drag.id, tid)) return null;
  const r = row.getBoundingClientRect();
  const rel = (y - r.top) / r.height;
  const where = rel < 0.3 ? 'before' : rel > 0.7 ? 'after' : 'inside';
  if (where !== 'inside' && !allowedIn(drag.id, parentId(sync.get(tid)))) return null;
  return { row, where, folderId: tid };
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
  if (!apply || !d.active || !d.target) return;
  const t = sync.get(d.target.folderId);
  if (!t) return;
  if (d.target.where === 'inside') {
    placeFolder(d.id, t.id, Infinity);
    toast(`Moved into ${noteTitle(t)}`);
    return;
  }
  const parent = parentId(t);
  const list = siblings(parent).filter((x) => x.id !== d.id);
  const i = list.findIndex((x) => x.id === t.id);
  placeFolder(d.id, parent, d.target.where === 'before' ? i : i + 1);
}

document.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest?.('.tree-grip');
  if (!grip || e.button !== 0) return;
  const row = grip.closest('.tree-row.folder');
  if (!row) return;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  drag = { id: row.dataset.id, row, pointerId: e.pointerId, startY: e.clientY, y: e.clientY, active: false, target: null, frame: 0 };
});
document.addEventListener('pointermove', onMove);
document.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.pointerId) endDrag(true); });
document.addEventListener('pointercancel', () => endDrag(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && drag) endDrag(false);
  // Keyboard: arrow keys on a grip move that folder.
  const grip = e.target.closest?.('.tree-grip');
  if (!grip || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const id = grip.closest('.tree-row.folder')?.dataset.id;
  moveFolderBy(id, e.key === 'ArrowUp' ? -1 : 1).then(() => $(`#listPane .tree-row.folder[data-id="${id}"] .tree-grip`)?.focus());
});
