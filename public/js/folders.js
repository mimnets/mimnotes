// Folder and sub-note actions: current folder, new, rename, move, delete, item menus.
import { encrypt } from './vault.js';
import { go, render } from './app.js';
import { state, sync, vault } from './core.js';
import { deleteItem, renderEditorExtras, setMode } from './editor.js';
import { newNote } from './notes.js';
import { bottomOrder, canMove, moveFolderBy, sortLevel } from './reorder.js';
import { ancestors, buildTree, byTitle, folderOptions, folderOrder, parentId, pathLabel, setOpen } from './tree.js';
import { $, actionSheet, askName, confirmDialog, el, fill, icon, matches, noteTitle, plural, toast, withStyle } from './ui.js';

export function setCurrentFolder(id) {
  state.currentFolder = id || '';
  localStorage.setItem('mimnotes.folder', state.currentFolder);
}

export const currentFolder = () => (sync.get(state.currentFolder)?.type === 'folder' ? state.currentFolder : '');

// Nearest folder above an item (a sub-note's folder is its parent note's folder).
export const folderOf = (item) => [...ancestors(item)].reverse().find((a) => a.type === 'folder')?.id || '';

// With no folder selected, new notes go to "Inbox" (made the first time it is needed).
async function defaultFolder() {
  const inbox = sync.list('folder').find((f) => !parentId(f) && noteTitle(f).toLowerCase() === 'inbox');
  if (inbox) return inbox.id;
  return (await sync.save({ type: 'folder', title: 'Inbox', parent: '' })).id;
}

// "New": a note in the current folder, with that folder opened and selected.
export async function newNoteHere(title = '') {
  const id = currentFolder() || (await defaultFolder());
  setCurrentFolder(id);
  const f = sync.get(id);
  for (const a of [...ancestors(f), f]) setOpen(a.id, true);
  state.notesView = 'tree';
  localStorage.setItem('mimnotes.notesView', 'tree');
  newNote(typeof title === 'string' ? title : '', id);
}

export async function newFolder(parent = '') {
  const name = await askName(parent ? `New folder in "${noteTitle(sync.get(parent))}"` : 'New folder', '', 'Create');
  if (!name) return null;
  const order = bottomOrder(parent); // folders put in order by hand: the new one goes at the bottom
  const f = await sync.save({ type: 'folder', title: name, parent, ...(order !== null ? { meta: { order } } : {}) });
  if (parent) setOpen(parent, true);
  setOpen(f.id, true);
  setCurrentFolder(f.id);
  toast('Folder created');
  return f;
}

export async function renameFolder(id) {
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

export async function moveItem(id) {
  const item = sync.get(id);
  if (!item) return;
  const dest = await pickDestination(item);
  if (dest === null || dest === parentId(item)) return;
  if (item.type === 'secret') {
    const p = vault.plain.get(id);
    if (!vault.key || !p?.data) return toast('Unlock Secrets first.');
    await sync.save({ id, type: 'secret', body: await encrypt(vault.key, { ...p.data, folder: dest }) });
  } else if (item.type === 'folder') {
    const order = bottomOrder(dest, id);
    const { order: _old, ...rest } = item.meta || {};
    await sync.save({ id, type: 'folder', parent: dest, meta: order !== null ? { ...rest, order } : rest });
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
  const inside = [...sync.list('folder'), ...sync.list('note'), ...sync.list('link'), ...sync.list('file')].filter((i) => i.id !== id && parentId(i) === id);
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
  if (state.fileFolder === id) state.fileFolder = 'all';
  if (state.currentFolder === id) setCurrentFolder(up);
  if (vault.folder === id) vault.folder = 'all';
  toast('Folder deleted');
  render();
}

const whereText = (item) => (pathLabel(item) ? `In ${pathLabel(item)}` : 'At the top level');

export async function noteMenu(id) {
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
export function openForEditing(id) {
  if (state.editor?.id === id && $('.editor')) {
    setMode('write');
    $('#bodyInput').focus();
    return;
  }
  state.openInEdit = id;
  go('notes', id);
}

export async function folderMenu(id) {
  const f = sync.get(id);
  if (!f) return;
  const ordered = buildTree().get(parentId(f)).folders.some((x) => folderOrder(x) !== null);
  const act = await actionSheet(noteTitle(f), whereText(f), [
    { value: 'note', label: 'New note here', icon: 'plus' },
    { value: 'folder', label: 'New folder inside', icon: 'folder-plus' },
    { value: 'link', label: 'Add or see links here', icon: 'link' },
    { value: 'files', label: 'Upload or see files here', icon: 'file' },
    { value: 'rename', label: 'Rename', icon: 'edit' },
    canMove(id, -1) ? { value: 'up', label: 'Move up', icon: 'up' } : null,
    canMove(id, 1) ? { value: 'down', label: 'Move down', icon: 'down' } : null,
    ordered ? { value: 'az', label: 'Sort these folders A–Z', icon: 'sort' } : null,
    { value: 'move', label: 'Move to another folder…', icon: 'move' },
    { value: 'delete', label: 'Delete folder', icon: 'trash', danger: true },
  ].filter(Boolean));
  if (act === 'note') newNote('', id);
  else if (act === 'folder') { if (await newFolder(id)) render(); }
  else if (act === 'link') { state.linkFolder = id; go('links'); }
  else if (act === 'files') { state.fileFolder = id; go('files'); }
  else if (act === 'rename') renameFolder(id);
  else if (act === 'up') moveFolderBy(id, -1);
  else if (act === 'down') moveFolderBy(id, 1);
  else if (act === 'az') sortLevel(id);
  else if (act === 'move') moveItem(id);
  else if (act === 'delete') deleteFolder(id);
}

// Folder filter for Links and Secrets, with a shortcut to make a new folder.
export function folderFilter(value, onChange) {
  const sel = el('select', { 'aria-label': 'Folder', onchange: (e) => onChange(e.target.value) }, folderOptions(value, { all: true }));
  return el('div', { class: 'folder-filter' },
    el('label', { class: 'folder-pick' }, icon('folder'), sel),
    el('button', { class: 'icon-btn', type: 'button', title: 'New folder', 'aria-label': 'New folder', onclick: async () => {
      const f = await newFolder(value === 'all' ? '' : value);
      if (f) onChange(f.id);
    } }, icon('folder-plus')));
}
