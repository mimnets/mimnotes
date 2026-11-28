import { Sync, AuthError, api } from './sync.js';
import { renderMarkdown, youtubeId, youtubePlayer, linkCard } from './render.js';
import { VAULT_ID, createVault, unlockVault, encrypt, decrypt, generatePassphrase } from './vault.js';
import { parseFiles } from './import.js';

const $ = (sel, root = document) => root.querySelector(sel);
const sync = new Sync();
const newId = () => crypto.randomUUID().replace(/-/g, '');

const state = {
  route: { tab: 'notes', id: null },
  query: { notes: '', journal: '', links: '', secrets: '' },
  linkFilter: 'all',
  editor: null, // { id, type, day, draft, dirty, mode }
  fullWindow: localStorage.getItem('mimnotes.fullWindow') === '1',
};

// ---------- small helpers ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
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
    $('#listPane').replaceChildren();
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

function renderNotesList() {
  const q = state.query.notes.trim().toLowerCase();
  const notes = sync
    .list('note')
    .filter((n) => matches(q, n.title, n.body))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const items = notes.map((n) =>
    el(
      'a',
      { class: `row-item${state.route.id === n.id ? ' active' : ''}`, href: `#/notes/${encodeURIComponent(n.id)}` },
      el('span', { class: 'row-title', text: noteTitle(n) }),
      el('span', { class: 'row-snippet', text: snippet(n.body) || 'No text yet' }),
      el('span', { class: 'row-meta', text: ago(n.updatedAt) }),
    ),
  );
  $('#listPane').replaceChildren(
    listHeader('Notes', el('button', { class: 'btn primary small', type: 'button', onclick: newNote }, icon('plus'), 'New')),
    searchBox('notes', 'Search notes'),
    items.length
      ? el('div', { class: 'rows' }, items)
      : el('p', { class: 'empty', text: q ? 'No notes match your search.' : 'No notes yet. Tap New to write one.' }),
  );
}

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
  $('#listPane').replaceChildren(
    listHeader('Journal', el('button', { class: 'btn primary small', type: 'button', onclick: () => openDay(today()) }, icon('plus'), 'Today')),
    el('div', { class: 'date-row' }, el('span', { class: 'muted small', text: 'Go to date' }), dateInput),
    searchBox('journal', 'Search journal'),
    groups.length
      ? el('div', { class: 'rows' }, groups.map((g) => [el('h2', { class: 'group', text: g.label }), ...g.items]))
      : el('p', { class: 'empty', text: q ? 'No entries match your search.' : 'No journal entries yet. Tap Today to start.' }),
  );
}

function newNote(title = '') {
  state.editor = null;
  const id = newId();
  state.pendingNew = { id, type: 'note', title: typeof title === 'string' ? title : '', body: '' };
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
    detail.replaceChildren(
      el('div', { class: 'placeholder' },
        icon(tab === 'journal' ? 'journal' : 'note'),
        el('p', { text: tab === 'journal' ? 'Pick a day, or start today\'s entry.' : 'Pick a note, or write a new one.' })),
    );
    return;
  }

  let item = sync.get(id);
  const fresh = !item && state.pendingNew?.id === id ? state.pendingNew : null;
  if (!item && !fresh) {
    detail.replaceChildren(el('div', { class: 'placeholder' }, el('p', { text: 'This item was deleted or does not exist.' })));
    return;
  }
  item = item || fresh;

  // Keep the current editor if it is already showing this item (e.g. list refresh).
  if (state.editor?.id === id && detail.querySelector('.editor')) return;

  const startMode = !item.body?.trim() ? 'write' : 'read';
  state.editor = { id, type: item.type, day: item.day, draft: !!fresh, dirty: false, mode: startMode, saveTimer: null };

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

  detail.replaceChildren(
    el('div', { class: 'editor', 'data-mode': startMode },
      el('div', { class: 'editor-bar' },
        el('a', { class: 'icon-btn back', href: `#/${isJournal ? 'journal' : 'notes'}`, 'aria-label': 'Back to list' }, icon('back')),
        status,
        el('div', { class: 'tools write-only' },
          tool('heading', 'Heading', () => insertAtLineStart('## ')),
          tool('task', 'To-do item', () => insertAtLineStart('- [ ] ')),
          tool('link', 'Insert link', insertLink),
        ),
        modeBtn,
        el('button', { class: 'icon-btn list-btn', type: 'button', id: 'listBtn', onclick: toggleList }),
        el('button', { class: 'icon-btn', type: 'button', id: 'fullBtn', onclick: toggleFullWindow }),
        tool('trash', 'Delete', () => deleteItem(id)),
      ),
      el('div', { class: 'editor-body' }, titleNode, body, preview),
    ),
  );
  setMode(startMode);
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
    btn.replaceChildren(icon(on ? 'collapse' : 'expand'));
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
  btn.replaceChildren(icon(mode === 'read' ? 'edit' : 'eye'), mode === 'read' ? 'Edit' : 'Done');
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
  newNote(a.dataset.wikilink.trim());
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
  if (!(await confirmDialog('Delete this?', `${name} will be deleted on all your devices. Older copies stay in your Google Drive backups.`))) return;
  if (ed?.id === id) {
    clearTimeout(ed.saveTimer);
    state.editor = null;
  }
  await sync.remove(id);
  toast('Deleted');
  go(item.type === 'journal' ? 'journal' : 'notes', null, true);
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

function renderLinks() {
  state.editor = null;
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
  $('#detail').replaceChildren(
    el('div', { class: 'links-page' },
      listHeader('Links'),
      form,
      el('div', { class: 'links-tools' }, chips, searchBox('links', 'Search links')),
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
    box.replaceChildren(el('span', { class: 'muted small', text: 'Getting preview…' }));
    const data = await fetchPreview(url);
    if (token !== linkPrev.token || !$('#linkPreview')) return;
    linkPrev.data = data;
    if (!data) {
      box.replaceChildren(el('span', { class: 'muted small', text: 'No preview for this link. You can still add it.' }));
      return;
    }
    $('#linkTitle').placeholder = data.title || 'Title (optional)';
    const yt = youtubeId(url);
    box.replaceChildren(yt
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
      return matches(q, l.title, l.url, l.body, l.meta?.description, l.meta?.site);
    })
    .sort((a, b) => b.createdAt - a.createdAt);

  if (!links.length) {
    box.replaceChildren(el('p', { class: 'empty', text: q || state.linkFilter !== 'all' ? 'No links match.' : 'No links yet. Paste one above.' }));
    return;
  }
  box.replaceChildren(
    ...links.map((l) => {
      const yt = youtubeId(l.url);
      const actions = el('div', { class: 'link-actions' },
        el('span', { class: 'muted small', text: ago(l.createdAt) }),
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
            actions,
          ),
        );
      }
      if (l.meta?.image || l.meta?.description) {
        return el('article', { class: 'link-item rich' }, richCard(l.url, l.title, l.meta, l.body), actions);
      }
      return el('article', { class: 'link-item' }, linkCard(l.url, l.title, l.body), actions);
    }),
  );
  backfillPreviews(links);
}

// Links saved before previews existed (or saved offline) get their preview once, in the background.
function backfillPreviews(links) {
  if (!navigator.onLine) return;
  for (const l of links) {
    if (l.meta || linkPrev.tried.has(l.id)) continue;
    linkPrev.tried.add(l.id);
    linkPrev.queue.push(l.id);
  }
  const next = async () => {
    if (linkPrev.running >= 2 || !linkPrev.queue.length) return;
    linkPrev.running++;
    const id = linkPrev.queue.shift();
    try {
      const l = sync.get(id);
      const data = l && !l.meta ? await fetchPreview(l.url) : null;
      const now = sync.get(id);
      if (data && now && !now.meta) {
        await sync.save({ id, type: 'link', url: now.url, body: now.body, title: now.title || data.title || '', meta: metaOf(data) });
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
    await sync.save({ type: 'link', url, title, body: $('#linkNote').value.trim(), meta: metaOf(data) });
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
  $('#editRefresh').checked = !l.meta;
  d.returnValue = '';
  d.showModal();
  d.addEventListener('close', async () => {
    if (d.returnValue !== 'save') return;
    const url = normalizeUrl($('#editUrl').value);
    if (!url) return toast('That does not look like a web link.');
    let title = $('#editTitle').value.trim();
    let meta = l.meta || undefined;
    if (url !== l.url || $('#editRefresh').checked) {
      const data = await fetchPreview(url);
      if (data) {
        meta = metaOf(data);
        if (!title || url !== l.url) title = title && url === l.url ? title : data.title || title;
      } else if (url !== l.url) {
        meta = undefined;
      }
    }
    await sync.save({ id, type: 'link', url, title, body: $('#editNote').value.trim(), meta });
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

const vault = { key: null, plain: new Map(), lockTimer: null, editing: null, filter: 'all', revealed: new Set(), changing: false, renderToken: 0 };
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
      out.replaceChildren(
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
    detail.replaceChildren(el('div', { class: 'secrets-page' }, form));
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
    detail.replaceChildren(el('div', { class: 'secrets-page' }, form));
    $('#unlockPass').focus();
    return;
  }

  const editing = vault.editing ? vault.plain.get(vault.editing)?.data : null;
  const form = el('form', { class: 'secret-form', id: 'secretForm', onsubmit: saveSecret },
    el('input', { id: 'secretName', type: 'text', placeholder: 'Name, e.g. OPENAI_API_KEY', maxlength: 200, required: true, autocomplete: 'off', spellcheck: false, 'aria-label': 'Name', value: editing?.name || '' }),
    el('select', { id: 'secretKind', 'aria-label': 'Type' },
      el('option', { value: 'secret', text: 'Secret (hidden)', selected: editing ? editing.kind !== 'variable' : true }),
      el('option', { value: 'variable', text: 'Variable (shown)', selected: editing?.kind === 'variable' }),
    ),
    el('textarea', { id: 'secretValue', placeholder: 'Value', required: true, spellcheck: false, autocomplete: 'off', 'aria-label': 'Value', value: editing?.value || '' }),
    el('input', { class: 'note-input', id: 'secretNote', type: 'text', placeholder: 'Note (optional), e.g. where it is used', maxlength: 1000, 'aria-label': 'Note', value: editing?.note || '' }),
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

  detail.replaceChildren(
    el('div', { class: 'secrets-page' },
      listHeader('Secrets', el('div', { class: 'head-actions' },
        el('button', { class: 'btn small', type: 'button', text: 'Change passphrase', onclick: () => { vault.changing = true; renderSecrets(); } }),
        el('button', { class: 'btn small', type: 'button', onclick: () => lockVault(true) }, icon('lock'), 'Lock'),
      )),
      changeForm,
      el('p', { class: 'muted small', text: 'Encrypted on this device with your vault passphrase. The server and backups only store scrambled data.' }),
      form,
      el('div', { class: 'links-tools' }, chips, searchBox('secrets', 'Search by name or note')),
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
      if (p.error) return vault.filter === 'all' && !q;
      if (vault.filter !== 'all' && (p.data.kind === 'variable' ? 'variable' : 'secret') !== vault.filter) return false;
      return matches(q, p.data.name, p.data.note);
    })
    .sort((a, b) => (a.p.data?.name || '').localeCompare(b.p.data?.name || ''));

  if (!rows.length) {
    box.replaceChildren(el('p', { class: 'empty', text: q || vault.filter !== 'all' ? 'Nothing matches.' : 'No secrets yet. Add one above.' }));
    return;
  }
  box.replaceChildren(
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
        el('span', { class: 'secret-name' }, d.name, el('span', { class: `badge${isSecret ? ' secret' : ''}`, text: isSecret ? 'Secret' : 'Variable' })),
        el('div', { class: 'secret-actions' },
          isSecret ? el('button', { class: 'btn', type: 'button', text: shown ? 'Hide' : 'Show', onclick: () => { shown ? vault.revealed.delete(it.id) : vault.revealed.add(it.id); renderSecretItems(); } }) : null,
          el('button', { class: 'icon-btn', type: 'button', title: 'Copy value', 'aria-label': `Copy ${d.name}`, onclick: () => copyValue(d.value) }, icon('copy')),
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
  $('#login').hidden = false;
  $('#password').focus();
}

function showApp() {
  $('#login').hidden = true;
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
  const counts = { note: sync.list('note').length, journal: sync.list('journal').length, link: sync.list('link').length };
  $('#menuStats').textContent = `${counts.note} notes · ${counts.journal} journal entries · ${counts.link} links on this device`;
  $('#menu').showModal();
  try {
    const { data } = await api.me();
    $('#backupInfo').textContent = describeBackup(data.backup);
  } catch {
    $('#backupInfo').textContent = 'Server not reachable';
  }
});

$('#backupBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Backing up…';
  try {
    flushEditor();
    await sync.sync();
    const { data } = await api.backup();
    $('#backupInfo').textContent = describeBackup(data.backup);
    toast('Backup saved. It is copied to Google Drive within the hour.');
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
    btn.replaceChildren(icon('sidebar'));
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
    const skipped = [];
    if (report.media) skipped.push(`${report.media} photo/attachment file(s)`);
    if (report.other) skipped.push(`${report.other} other file(s)`);
    summary.replaceChildren(
      el('strong', { text: `Found ${notes} note(s) and ${days} journal entr${days === 1 ? 'y' : 'ies'}.` }),
      skipped.length ? el('div', { class: 'muted', text: `Skipped ${skipped.join(' and ')}.` }) : null,
      report.errors.length ? el('div', { class: 'error', text: `${report.errors.length} file(s) could not be read:` }) : null,
      report.errors.length ? el('ul', {}, report.errors.slice(0, 20).map((m) => el('li', { text: m }))) : null,
      items.length
        ? el('ul', {},
            items.slice(0, 8).map((i) => el('li', { text: i.type === 'journal' ? `Journal ${i.day}` : i.title })),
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

$('#importGo').addEventListener('click', async () => {
  if (importState.busy || !importState.items.length) return;
  importState.busy = true;
  const btn = $('#importGo');
  btn.disabled = true;
  const seen = new Set(sync.list('note').map((n) => `${noteTitle(n).toLowerCase()}\u0000${n.body}`));
  let added = 0;
  let same = 0;
  let merged = 0;
  const total = importState.items.length;
  try {
    for (const [i, item] of importState.items.entries()) {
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
      const key = `${item.title.toLowerCase()}\u0000${item.body}`;
      if (seen.has(key)) { same++; continue; } // already imported earlier
      seen.add(key);
      const fields = { type: 'note', title: item.title, body: item.body };
      if (item.createdAt && item.createdAt < Date.now()) fields.createdAt = item.createdAt;
      await sync.save(fields);
      added++;
    }
    const parts = [`Imported ${added}`];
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
  if (!signedIn) return showLogin();
  showApp();
  sync.sync();
})();
