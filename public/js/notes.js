// Notes list: folder tree view, recent view and search.
import { go, searchBox } from './app.js';
import { newId, state, sync, vault } from './core.js';
import { currentFolder, folderMenu, folderOf, newFolder, newNoteHere, noteMenu, openForEditing, renameFolder, setCurrentFolder } from './folders.js';
import { ancestors, buildTree, byTitle, openSet, pathLabel, routeHash, setOpen } from './tree.js';
import { $, ago, el, fill, icon, listHeader, matches, noteTitle, plural, snippet, withStyle } from './ui.js';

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
    const extra = (href, ic, text, onclick) =>
      withStyle(el('a', { class: 'tree-row extra', href, onclick }, el('span', { class: 'tree-chev' }), icon(ic), el('span', { class: 'tree-name', text })), { '--depth': depth + 1 });
    if (sub.links) out.push(extra('#/links', 'link', plural(sub.links, 'link'), () => { state.linkFolder = f.id; }));
    if (sub.files) out.push(extra('#/files', 'file', plural(sub.files, 'file'), () => { state.fileFolder = f.id; }));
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
      el('a', { class: 'tree-main', href: routeHash('notes', n.id), 'aria-label': noteTitle(n), title: `${noteTitle(n)} · double-click to edit`, ondblclick: (e) => { e.preventDefault(); openForEditing(n.id); } },
        icon('note'),
        el('span', { class: 'tree-name', text: noteTitle(n) }),
        hasKids ? el('span', { class: 'tree-count', text: String(tree.count(n.id)) }) : null,
      ),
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

export function newNote(title = '', parent = '') {
  state.editor = null;
  const id = newId();
  state.pendingNew = { id, type: 'note', title: typeof title === 'string' ? title : '', body: '', parent: typeof parent === 'string' ? parent : '' };
  if (state.pendingNew.parent) setOpen(state.pendingNew.parent, true);
  go('notes', id);
}
