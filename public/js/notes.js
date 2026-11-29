// Notes list: folder tree view, recent view and search.
import { go, searchBox } from './app.js';
import { newId, state, sync } from './core.js';
import { currentFolder, folderMenu, folderOf, newFolder, newNoteHere, noteMenu, openForEditing, renameFolder, setCurrentFolder } from './folders.js';
import { ancestors, buildTree, byTitle, foldersIn, openSet, pathLabel, routeHash, setOpen } from './tree.js';
import { dataTable, setView, shortDate, sorted, viewBar, viewOf } from './views.js';
import { $, ago, el, fill, icon, listHeader, matches, noteTitle, snippet, withStyle } from './ui.js';

function noteRowFlat(n) {
  const where = pathLabel(n);
  return el(
    'a',
    { class: `row-item${state.route.id === n.id ? ' active' : ''}`, href: routeHash('notes', n.id), ondblclick: (e) => { e.preventDefault(); openForEditing(n.id); } },
    el('span', { class: 'row-title', text: noteTitle(n) }),
    el('span', { class: 'row-meta', text: ago(n.updatedAt) }),
    where ? el('span', { class: 'row-path' }, icon('folder'), where) : null,
    el('span', { class: 'row-snippet', text: snippet(n.body) || 'No text yet' }),
  );
}

// Folders (the tree), List, Cards or Table; and the order for all but the tree (views.js).
const NOTE_VIEWS = {
  views: [['tree', 'Folders', 'folder'], ['list', 'List', 'list'], ['grid', 'Cards', 'grid'], ['table', 'Table', 'table']],
  sorts: {
    edited: { label: 'Edited', desc: 'newest first', asc: 'oldest first', first: 'desc', get: (n) => n.updatedAt },
    created: { label: 'Created', desc: 'newest first', asc: 'oldest first', first: 'desc', get: (n) => n.createdAt },
    name: { label: 'Title', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (n) => noteTitle(n) },
    folder: { label: 'Folder', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (n) => pathLabel(n) },
  },
  view: localStorage.getItem('mimnotes.notesView') === 'recent' ? 'list' : 'tree', // the older Folders / Recent switch
  sort: 'edited',
};

// Back to the folder tree (after picking a folder elsewhere, or making a note in one).
export const showFolderTree = () => setView('notes', { view: 'tree' });

function noteCard(n) {
  const where = pathLabel(n);
  return el('a', { class: `note-card${state.route.id === n.id ? ' active' : ''}`, href: routeHash('notes', n.id), ondblclick: (e) => { e.preventDefault(); openForEditing(n.id); } },
    el('span', { class: 'note-card-title', text: noteTitle(n) }),
    el('span', { class: 'note-card-text', text: snippet(n.body, 140) || 'Empty note' }),
    el('span', { class: 'muted small' }, ago(n.updatedAt), where ? ` · ${where}` : ''));
}

// Folder tree: folders first, then notes, each in the order set by hand, the rest A–Z. Notes with
// sub-notes open like folders.
function treeRows(tree, pid, depth, out) {
  const k = tree.get(pid);
  const toggle = (id, open) => (e) => {
    e.preventDefault();
    setOpen(id, !open);
    renderNotesList();
  };
  for (const f of k.folders) {
    const open = openSet.has(f.id);
    const selected = state.currentFolder === f.id;
    out.push(withStyle(el('div', { class: `tree-row folder${selected ? ' selected' : ''}`, 'data-id': f.id },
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
      el('button', { class: 'icon-btn tree-grip', type: 'button', title: 'Drag to move up or down, or onto a folder to put it inside', 'aria-label': `Move folder ${noteTitle(f)}: drag, or use the up and down arrow keys` }, icon('grip')),
      el('button', { class: 'icon-btn tree-more', type: 'button', title: 'Folder options', 'aria-label': `Options for folder ${noteTitle(f)}`, onclick: () => folderMenu(f.id) }, icon('menu')),
    ), { '--depth': depth }));
    if (!open) continue;
    const before = out.length;
    treeRows(tree, f.id, depth + 1, out);
    if (out.length === before) {
      out.push(withStyle(el('div', { class: 'tree-row empty-row' },
        el('span', { class: 'tree-chev' }),
        el('button', { class: 'linkish', type: 'button', text: 'Empty · add a note', onclick: () => newNote('', f.id) })), { '--depth': depth + 1 }));
    }
  }
  for (const n of k.notes) {
    const open = openSet.has(n.id);
    const hasKids = tree.get(n.id).notes.length > 0;
    out.push(withStyle(el('div', { class: `tree-row note${state.route.id === n.id ? ' active' : ''}`, 'data-id': n.id },
      hasKids
        ? el('button', { class: 'tree-chev', type: 'button', 'aria-expanded': String(open), 'aria-label': `${open ? 'Hide' : 'Show'} sub-notes of ${noteTitle(n)}`, onclick: toggle(n.id, open) }, icon(open ? 'chev-down' : 'chev-right'))
        : el('span', { class: 'tree-chev' }),
      el('a', { class: 'tree-main', href: routeHash('notes', n.id), 'aria-label': noteTitle(n), title: `${noteTitle(n)} · double-click to edit`, ondblclick: (e) => { e.preventDefault(); openForEditing(n.id); } },
        icon('note'),
        el('span', { class: 'tree-name', text: noteTitle(n) }),
        hasKids ? el('span', { class: 'tree-count', text: String(tree.count(n.id)) }) : null,
      ),
      el('button', { class: 'icon-btn tree-grip', type: 'button', title: 'Drag to move up or down, or onto a folder to put it there', 'aria-label': `Move note ${noteTitle(n)}: drag, or use the up and down arrow keys` }, icon('grip')),
      el('button', { class: 'icon-btn tree-more', type: 'button', title: 'Note options', 'aria-label': `Options for ${noteTitle(n)}`, onclick: () => noteMenu(n.id) }, icon('menu')),
    ), { '--depth': depth }));
    if (hasKids && open) treeRows(tree, n.id, depth + 1, out);
  }
}

export function renderNotesList() {
  const q = state.query.notes.trim().toLowerCase();
  // Show where the open note lives.
  const current = state.route.id && sync.get(state.route.id);
  if (current?.type === 'note') {
    for (const a of ancestors(current)) openSet.add(a.id);
    if (folderOf(current) && state.lastSeenNote !== current.id) setCurrentFolder(folderOf(current));
    state.lastSeenNote = current.id;
  }

  const { view } = viewOf('notes', NOTE_VIEWS);
  let content;
  if (q) {
    const folders = foldersIn('notes').filter((f) => matches(q, f.title)).sort(byTitle);
    const notes = sync.list('note').filter((n) => matches(q, n.title, n.body)).sort((a, b) => b.updatedAt - a.updatedAt);
    const rows = [
      ...folders.map((f) => el('button', {
        class: 'row-item folder-hit',
        type: 'button',
        onclick: () => {
          for (const a of [...ancestors(f), f]) setOpen(a.id, true);
          state.query.notes = '';
          showFolderTree();
          renderNotesList();
        },
      }, el('span', { class: 'row-title' }, icon('folder'), noteTitle(f)), pathLabel(f) ? el('span', { class: 'row-path', text: pathLabel(f) }) : null)),
      ...notes.map(noteRowFlat),
    ];
    content = rows.length ? el('div', { class: 'rows' }, rows) : el('p', { class: 'empty', text: 'Nothing matches your search.' });
  } else if (view !== 'tree') {
    const notes = sorted(sync.list('note'), 'notes', NOTE_VIEWS);
    if (!notes.length) content = el('p', { class: 'empty', text: 'No notes yet. Tap New to write one.' });
    else if (view === 'grid') content = el('div', { class: 'note-cards' }, notes.map(noteCard));
    else if (view === 'table') {
      content = dataTable('notes', NOTE_VIEWS, notes, [
        { key: 'name', label: 'Title', cls: 'col-name', cell: (n) => el('a', { class: 'link-title', href: routeHash('notes', n.id), text: noteTitle(n) }) },
        { key: 'folder', label: 'Folder', cls: 'col-opt', cell: (n) => pathLabel(n) || '—' },
        { key: 'edited', label: 'Edited', cls: 'col-date', cell: (n) => shortDate(n.updatedAt) },
      ], renderNotesList, { rowAttrs: (n) => ({ class: state.route.id === n.id ? 'active' : '' }) });
    } else content = el('div', { class: 'rows' }, notes.map(noteRowFlat));
  } else {
    const out = [];
    treeRows(buildTree(), '', 0, out);
    content = out.length
      ? el('div', { class: 'tree', role: 'tree' }, out)
      : el('p', { class: 'empty', text: 'No notes yet. Tap New to write one, or add a folder.' });
  }

  const views = viewBar('notes', NOTE_VIEWS, renderNotesList, { hideSort: (v) => v === 'tree' });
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

export function newNote(title = '', parent = '') {
  state.editor = null;
  const id = newId();
  state.pendingNew = { id, type: 'note', title: typeof title === 'string' ? title : '', body: '', parent: typeof parent === 'string' ? parent : '' };
  if (state.pendingNew.parent) setOpen(state.pendingNew.parent, true);
  go('notes', id);
}
