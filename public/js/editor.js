// Note and journal editor, full window mode, deleting notes.
import { renderMarkdown } from './render.js';
import { fileMarkdown, openFileFrom, pickFile, uploadIntoNote } from './attach.js';
import { go, render } from './app.js';
import { state, sync } from './core.js';
import { moveItem, newNoteHere, setCurrentFolder } from './folders.js';
import { openDay, renderJournalList } from './journal.js';
import { applyLayout, showBangla, switchBangla } from './layout.js';
import { newNote, renderNotesList, showFolderTree } from './notes.js';
import { openReminder } from './reminders.js';
import { moveSelectionToSecrets } from './secretref.js';
import { ancestors, byTitle, parentId, routeHash, setOpen } from './tree.js';
import { $, actionSheet, ago, confirmDialog, el, fill, icon, longDay, normalizeUrl, noteTitle, plural, snippet, toast } from './ui.js';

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
        // Tab or Enter in the title goes straight to the text, past the formatting bar.
        onkeydown: (e) => {
          if ((e.key !== 'Tab' && e.key !== 'Enter') || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          const ta = $('#bodyInput');
          ta?.focus();
          ta?.setSelectionRange(0, 0);
        },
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
    onpaste: onPasteFiles,
    ondragover: (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); },
    ondrop: onDropFiles,
  });
  const preview = el('div', { class: 'preview md', id: 'preview' });
  preview.addEventListener('click', onPreviewClick);

  const status = el('span', { class: 'save-status muted small', id: 'saveStatus', text: fresh ? '' : `Edited ${ago(item.updatedAt)}` });

  const tool = (name, label, fn) => el('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, onclick: fn }, icon(name));
  const wide = (node) => { node.classList.add('wide-only'); return node; };
  const modeBtn = el('button', { class: 'btn small mode-btn', type: 'button', id: 'modeBtn', onclick: toggleMode });

  fill(detail, 
    el('div', { class: `editor${splitOn() ? ' split' : ''}`, 'data-mode': startMode },
      el('div', { class: 'editor-bar' },
        el('a', { class: 'icon-btn back', href: `#/${isJournal ? 'journal' : 'notes'}`, 'aria-label': 'Back to list' }, icon('back')),
        status,
        // When the note area is narrow (phone, or a wide list), the buttons marked wide-only move into ⋯.
        isJournal ? wide(tool('bell', 'Add a reminder for this day', () => openReminder(null, item.day))) : null,
        isJournal ? null : wide(tool('subnote', 'Add a sub-note', () => { flushEditor(); newNote('', id); })),
        isJournal ? null : wide(tool('move', 'Move to a folder', () => { flushEditor(); moveItem(id); })),
        modeBtn,
        el('button', { class: 'icon-btn list-btn wide-only', type: 'button', id: 'listBtn', onclick: toggleList }),
        el('button', { class: 'icon-btn wide-only', type: 'button', id: 'fullBtn', onclick: toggleFullWindow }),
        wide(tool('trash', 'Delete', () => deleteItem(id))),
        el('button', { class: 'icon-btn more-btn', type: 'button', title: 'More', 'aria-label': 'More actions', onclick: () => editorMenu(id, isJournal, item.day) }, icon('menu')),
      ),
      el('div', { class: 'editor-body' },
        isJournal ? null : el('div', { class: 'crumbs', id: 'crumbs' }),
        titleNode,
        formatBar(tool, () => moveSelectionToSecrets(
          () => (state.editor?.id === id ? $('#bodyInput') : null),
          () => { queueSave(); if (state.editor?.mode === 'read') setMode('read'); })),
        el('div', { class: 'write-area' }, body, preview),
        isJournal ? null : el('div', { class: 'subnotes', id: 'subnotes' })),
    ),
  );
  const bar = detail.querySelector('.editor-bar');
  new ResizeObserver(() => detail.querySelector('.editor')?.style.setProperty('--bar-h', `${bar.offsetHeight}px`)).observe(bar);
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

// Side-by-side: while writing, the formatted note shows next to the text and follows the typing.
// Only where the note area is wide enough (CSS); the choice is kept on this device.
const splitOn = () => localStorage.getItem('mimnotes.split') === '1';
let previewTimer = null;

function livePreview() {
  if (!splitOn() || state.editor?.mode !== 'write') return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const ta = $('#bodyInput');
    if (ta && state.editor?.mode === 'write') renderMarkdown(ta.value || '*Nothing written yet.*', $('#preview'));
  }, 200);
}

function splitButton() {
  const on = splitOn();
  const b = el('button', { class: `icon-btn split-btn${on ? ' on' : ''}`, type: 'button', title: 'Preview side by side', 'aria-label': 'Preview side by side', 'aria-pressed': String(on), onclick: () => {
    const next = !splitOn();
    localStorage.setItem('mimnotes.split', next ? '1' : '0');
    $('.editor')?.classList.toggle('split', next);
    b.classList.toggle('on', next);
    b.setAttribute('aria-pressed', String(next));
    if (next) livePreview();
    $('#bodyInput')?.focus();
  } }, icon('split'));
  return b;
}

export function setMode(mode) {
  const ed = state.editor;
  if (!ed) return;
  ed.mode = mode;
  const wrap = $('.editor');
  wrap.dataset.mode = mode;
  const btn = $('#modeBtn');
  fill(btn, icon(mode === 'read' ? 'edit' : 'eye'), el('span', { class: 'mode-label', text: mode === 'read' ? 'Edit' : 'Done' }));
  btn.setAttribute('aria-label', mode === 'read' ? 'Edit' : 'Done editing');
  if (mode === 'read' || splitOn()) {
    const text = $('#bodyInput').value;
    renderMarkdown(text || '*Nothing written yet.*', $('#preview'));
  }
}

// The ⋯ menu of the editor bar on narrow screens: the actions that don't fit there.
async function editorMenu(id, isJournal, day) {
  const listHidden = localStorage.getItem('mimnotes.listHidden') === '1';
  const act = await actionSheet(isJournal ? 'This day' : noteTitle(sync.get(id) || {}), '', [
    isJournal ? { value: 'reminder', label: 'Add a reminder for this day', icon: 'bell' } : null,
    isJournal ? null : { value: 'subnote', label: 'Add a sub-note', icon: 'subnote' },
    isJournal ? null : { value: 'move', label: 'Move to a folder…', icon: 'move' },
    window.innerWidth > 700 ? { value: 'list', label: listHidden ? 'Show the list' : 'Hide the list', icon: 'sidebar' } : null,
    { value: 'full', label: state.fullWindow ? 'Exit full window' : 'Full window', icon: state.fullWindow ? 'collapse' : 'expand' },
    { value: 'delete', label: 'Delete', icon: 'trash', danger: true },
  ].filter(Boolean));
  if (act === 'reminder') openReminder(null, day);
  else if (act === 'subnote') { flushEditor(); newNote('', id); }
  else if (act === 'move') { flushEditor(); moveItem(id); }
  else if (act === 'list') toggleList();
  else if (act === 'full') toggleFullWindow();
  else if (act === 'delete') deleteItem(id);
}

function toggleMode() {
  const next = state.editor?.mode === 'read' ? 'write' : 'read';
  if (next === 'read') flushEditor();
  setMode(next);
  if (next === 'write') $('#bodyInput').focus();
}

// While writing, a press outside the note (the list, the menu, the empty space beside the note)
// saves it and shows it read. Not for presses in the note or its toolbar, in a dialog or popup the
// note opened, on a scrollbar, or a selection that started in the note and ended outside.
document.addEventListener('pointerdown', (e) => {
  const ed = state.editor;
  const t = e.target;
  if (!ed || ed.mode !== 'write' || e.button > 0 || !(t instanceof Element) || !$('.editor')) return;
  if (t.closest('.editor-body, .editor-bar, dialog, #toast, .player')) return;
  if (e.offsetX > t.clientWidth || e.offsetY > t.clientHeight) return; // its scrollbar
  flushEditor();
  setMode('read');
});

function queueSave() {
  const ed = state.editor;
  if (!ed) return;
  ed.dirty = true;
  $('#saveStatus').textContent = 'Saving…';
  clearTimeout(ed.saveTimer);
  ed.saveTimer = setTimeout(flushEditor, 500);
  livePreview();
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
// Folder path above a note: go to that folder (or the top, for "Notes"). It is selected (new notes
// go there), opened and highlighted in the folder tree. When the list is not on screen (phone, or
// the list hidden), the note closes so the list shows.
function goToFolder(id) {
  flushEditor();
  const f = id ? sync.get(id) : null;
  setCurrentFolder(f ? id : '');
  for (const x of f ? [...ancestors(f), f] : []) setOpen(x.id, true);
  showFolderTree();
  // Wide screen with the list hidden (or full window): bring the list back next to the note.
  if (state.fullWindow) toggleFullWindow();
  if (localStorage.getItem('mimnotes.listHidden') === '1') toggleList();
  const list = $('#listPane');
  if (!list || !list.offsetWidth) go('notes'); // phone: the list and the note take turns
  else renderNotesList();
  requestAnimationFrame(() => {
    const row = f ? document.querySelector(`.tree-row[data-id="${id}"]`) : document.querySelector('#listPane .tree-row');
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1200);
  });
}

export function renderEditorExtras() {
  const ed = state.editor;
  const crumbs = $('#crumbs');
  if (!ed || ed.type !== 'note' || !crumbs) return;
  const item = sync.get(ed.id) || (state.pendingNew?.id === ed.id ? state.pendingNew : { id: ed.id, type: 'note', parent: ed.parent });
  const path = ancestors(item);
  fill(crumbs, 
    el('button', { class: 'crumb crumb-home', type: 'button', title: 'Go to the top of Notes', 'aria-label': 'Notes, top level', onclick: () => goToFolder('') }, icon('home'), 'Notes'),
    ...path.flatMap((a) => [
      el('span', { class: 'crumb-sep', text: '/' }),
      a.type === 'note'
        ? el('a', { class: 'crumb', href: routeHash('notes', a.id), text: noteTitle(a) })
        : el('button', { class: 'crumb', type: 'button', title: `Go to the folder ${noteTitle(a)}`, onclick: () => goToFolder(a.id) }, icon('folder'), noteTitle(a)),
    ]),
    path.length ? null : el('span', { class: 'crumb-sep muted', text: '· not in a folder' }),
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

// ---------- formatting toolbar (inside the note, above the text) ----------

// The formatting bar, shown while writing. Each button also undoes itself (bold on bold text makes
// it plain again); Ctrl+B, Ctrl+I, Ctrl+K and Ctrl+E do the same as their buttons.
function formatBar(tool, secret) {
  const group = (...kids) => el('div', { class: 'fmt-group' }, ...kids);
  return el('div', { class: 'format-bar write-only', role: 'toolbar', 'aria-label': 'Formatting' },
    group(
      tool('heading', 'Heading (press again for a smaller one)', cycleHeading),
      tool('bold', 'Bold (Ctrl+B)', () => wrapSel('**', '**', 'bold text')),
      tool('italic', 'Italic (Ctrl+I)', () => wrapSel('_', '_', 'italic text')),
      tool('strike', 'Strikethrough', () => wrapSel('~~', '~~', 'text'))),
    group(
      tool('list', 'Bullet list', () => prefixLines('ul')),
      tool('ol', 'Numbered list', () => prefixLines('ol')),
      tool('task', 'Checklist', () => prefixLines('task')),
      tool('quote', 'Quote', () => prefixLines('quote'))),
    group(
      tool('code', 'Code (Ctrl+E)', () => wrapSel('`', '`', 'code')),
      tool('codeblock', 'Code block (for commands)', codeBlock),
      tool('link', 'Link (Ctrl+K)', insertLink),
      tool('table', 'Table', () => insertBlock('| Column 1 | Column 2 |\n| --- | --- |\n|  |  |')),
      tool('divider', 'Divider line', () => insertBlock('---')),
      splitButton()),
    group(
      tool('attach', 'Add a file (picture, audio, PDF…)', attachFile),
      tool('lock', 'Secret: move the selected text to Secrets, or insert one', secret),
      el('button', { class: 'icon-btn lang-btn', type: 'button', 'data-lang': '', onclick: switchBangla })));
}

// Typing through the browser keeps Ctrl+Z working for toolbar changes.
function replaceRange(ta, text, from, to) {
  ta.focus();
  ta.setSelectionRange(from, to);
  if (!document.execCommand('insertText', false, text)) ta.setRangeText(text, from, to, 'end');
  queueSave();
}

// Puts `before`/`after` around the selection (or a placeholder, selected so you can type over it).
// If they are already there, takes them away.
function wrapSel(before, after, placeholder) {
  const ta = $('#bodyInput');
  if (!ta) return;
  const v = ta.value;
  const [s, e] = [ta.selectionStart, ta.selectionEnd];
  const sel = v.slice(s, e);
  if (v.slice(s - before.length, s) === before && v.slice(e, e + after.length) === after) {
    replaceRange(ta, sel, s - before.length, e + after.length);
    return ta.setSelectionRange(s - before.length, s - before.length + sel.length);
  }
  if (sel.length >= before.length + after.length && sel.startsWith(before) && sel.endsWith(after)) {
    const inner = sel.slice(before.length, sel.length - after.length);
    replaceRange(ta, inner, s, e);
    return ta.setSelectionRange(s, s + inner.length);
  }
  const inner = sel || placeholder;
  replaceRange(ta, before + inner + after, s, e);
  ta.setSelectionRange(s + before.length, s + before.length + inner.length);
}

// The whole lines the selection touches.
function selectedLines(ta) {
  const v = ta.value;
  const start = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
  const last = ta.selectionEnd > ta.selectionStart && v[ta.selectionEnd - 1] === '\n' ? ta.selectionEnd - 1 : ta.selectionEnd;
  let end = v.indexOf('\n', last);
  if (end < 0) end = v.length;
  return { start, end, lines: v.slice(start, end).split('\n') };
}

const LINE_MARK = /^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+[.)] |> ?)/;
const IS = { ul: /^\s*[-*+] (?!\[[ xX]\] )/, ol: /^\s*\d+[.)] /, task: /^\s*[-*+] \[[ xX]\] /, quote: /^\s*>/ };

// Bullet, numbered, checklist or quote on every selected line; again takes it off. Switching
// from one kind to another replaces the old mark.
function prefixLines(kind) {
  const ta = $('#bodyInput');
  if (!ta) return;
  const { start, end, lines } = selectedLines(ta);
  const filled = lines.filter((l) => l.trim());
  const on = filled.length > 0 && filled.every((l) => IS[kind].test(l));
  let n = 0;
  const out = lines.map((l) => {
    if (!l.trim() && lines.length > 1) return l;
    const bare = l.replace(LINE_MARK, '$1');
    if (on) return bare;
    const [, indent, rest] = bare.match(/^(\s*)([\s\S]*)$/);
    const mark = kind === 'ul' ? '- ' : kind === 'ol' ? `${++n}. ` : kind === 'task' ? '- [ ] ' : '> ';
    return indent + mark + rest;
  }).join('\n');
  replaceRange(ta, out, start, end);
  if (lines.length > 1) ta.setSelectionRange(start, start + out.length);
}

// Heading: none → big → medium → small → none, on the line with the cursor.
function cycleHeading() {
  const ta = $('#bodyInput');
  if (!ta) return;
  const { start, end, lines } = selectedLines(ta);
  const line = lines.join('\n');
  const level = (line.match(/^(#{1,6}) /)?.[1] || '').length;
  const bare = line.replace(/^#{1,6} /, '');
  const next = level === 0 ? 1 : level >= 3 ? 0 : level + 1;
  const out = next ? `${'#'.repeat(next)} ${bare}` : bare;
  replaceRange(ta, out, start, end);
}

// Code block around the selected lines (or an empty one to type a command into).
function codeBlock() {
  const ta = $('#bodyInput');
  if (!ta) return;
  if (ta.selectionStart === ta.selectionEnd) {
    insertBlock('```\n\n```');
    const p = ta.value.lastIndexOf('\n```', ta.selectionStart);
    if (p >= 0) ta.setSelectionRange(p, p);
    return;
  }
  const { start, end, lines } = selectedLines(ta);
  const text = lines.join('\n');
  const m = text.match(/^```[^\n]*\n([\s\S]*)\n```$/);
  replaceRange(ta, m ? m[1] : `\`\`\`\n${text}\n\`\`\``, start, end);
}

function insertText(text, selectFrom, selectTo) {
  const ta = $('#bodyInput');
  ta.focus();
  const start = ta.selectionStart;
  ta.setRangeText(text, start, ta.selectionEnd, 'end');
  if (selectFrom !== undefined) ta.setSelectionRange(start + selectFrom, start + selectTo);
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

// ---------- files in the note (attach.js) ----------

// Puts text on lines of its own at the cursor.
function insertBlock(text) {
  const ta = $('#bodyInput');
  if (!ta) return;
  const before = ta.value.slice(0, ta.selectionStart);
  const after = ta.value.slice(ta.selectionEnd);
  const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const tail = after.startsWith('\n') ? '' : '\n';
  insertText(`${lead}${text}${tail}`);
}

// Swaps an upload placeholder for the file (or removes it), in the open editor or in the saved note.
async function replaceInNote(id, token, text) {
  const ta = $('#bodyInput');
  if (state.editor?.id === id && ta) {
    const i = ta.value.indexOf(token);
    if (i < 0) return;
    const end = !text && ta.value.startsWith('\n\n', i + token.length) ? i + token.length + 2 : i + token.length;
    ta.setRangeText(text, i, end, 'preserve');
    queueSave();
    if (state.editor.mode === 'read') setMode('read');
    return;
  }
  const item = sync.get(id);
  if (!item?.body?.includes(token)) return;
  await sync.save({ id, type: item.type, body: item.body.replace(text ? token : `${token}\n\n`, text).replace(token, text) });
}

async function attachFile() {
  const ta = $('#bodyInput');
  const id = state.editor?.id;
  if (!ta || !id) return;
  const [from, to] = [ta.selectionStart, ta.selectionEnd];
  const r = await pickFile();
  if (!r || state.editor?.id !== id) return;
  ta.focus();
  ta.setSelectionRange(from, to);
  if (r.pick) insertBlock(fileMarkdown(r.pick));
  else uploadIntoNote(r.upload, id, insertBlock, replaceInNote);
}

// Pasting a picture (a screenshot) or dropping files into the text uploads them. Copied text that
// also carries a picture (Word, web pages) is pasted as text.
function onPasteFiles(e) {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length || e.clipboardData.getData('text/plain').trim()) return;
  e.preventDefault();
  uploadIntoNote(files, state.editor.id, insertBlock, replaceInNote);
}

function onDropFiles(e) {
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  uploadIntoNote(files, state.editor.id, insertBlock, replaceInNote);
}

function editorKeys(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    flushEditor();
    sync.sync();
  }
  const keys = { b: () => wrapSel('**', '**', 'bold text'), i: () => wrapSel('_', '_', 'italic text'), k: insertLink, e: () => wrapSel('`', '`', 'code') };
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && keys[e.key.toLowerCase()]) {
    e.preventDefault();
    return keys[e.key.toLowerCase()]();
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
  if (openFileFrom(e.target, $('#preview'))) return e.preventDefault();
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
  if (!(await confirmDialog('Delete this?', `${name} will be deleted on all your devices.${kidsText} You can restore it from ⋯ Settings → Tools → Trash for 30 days.`))) return;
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
