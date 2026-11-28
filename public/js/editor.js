// Note and journal editor, full window mode, deleting notes.
import { renderMarkdown } from './render.js';
import { go, render } from './app.js';
import { state, sync } from './core.js';
import { moveItem, newNoteHere } from './folders.js';
import { openDay, renderJournalList } from './journal.js';
import { applyLayout, showBangla, switchBangla } from './layout.js';
import { newNote, renderNotesList } from './notes.js';
import { openReminder } from './reminders.js';
import { ancestors, byTitle, parentId, routeHash, setOpen } from './tree.js';
import { $, ago, confirmDialog, el, fill, icon, longDay, normalizeUrl, noteTitle, plural, snippet, toast } from './ui.js';

export function renderDetail() {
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
export function applyFullWindow() {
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

export function toggleList() {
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

export function setMode(mode) {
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

export function flushEditor() {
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

export function refreshList() {
  if (state.route.tab === 'notes') renderNotesList();
  else if (state.route.tab === 'journal') renderJournalList();
  renderEditorExtras();
}

// Above the title: where the note lives (click to move). Below the text: its sub-notes.
export function renderEditorExtras() {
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
            ? el('a', { class: 'crumb', href: routeHash('notes', a.id), text: noteTitle(a) })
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
         ...kids.map((n) => el('a', { class: 'subnote', href: routeHash('notes', n.id) }, icon('note'), el('span', { text: noteTitle(n) }), el('span', { class: 'muted small', text: snippet(n.body, 80) })))]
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

export async function deleteItem(id) {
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
