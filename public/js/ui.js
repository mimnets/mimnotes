// Small DOM and text helpers, toasts and simple dialogs. Imports nothing from the app.

export const $ = (sel, root = document) => root.querySelector(sel);

export function el(tag, props = {}, ...children) {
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
export function fill(node, ...kids) {
  node.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  return node;
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export const pad = (n) => String(n).padStart(2, '0');

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const dayDate = (day) => new Date(`${day}T12:00:00`);

export const longDay = (day) => dayDate(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export const shortDay = (day) => dayDate(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });

export const monthLabel = (day) => dayDate(day).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export function ago(ts) {
  const s = (ts - Date.now()) / 1000;
  const abs = Math.abs(s);
  if (abs < 60) return 'just now';
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 7 * 86400) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function snippet(md, len = 110) {
  return (md || '')
    .replace(/^---[\s\S]*?\n---\n?/, '')
    .replace(/\{\{secret:[\w-]+(?:\|([^}\n]*))?\}\}/g, (_, l) => `🔒 ${l || 'secret'}`)
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[[ xX]\]/g, '')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, len);
}

// Secrets folders have encrypted names ("enc:…"); sealed.js tells how to show them.
export const isSealed = (t) => typeof t === 'string' && t.startsWith('enc:');
export const titleHooks = { sealed: null };
export const noteTitle = (n) => (n.type === 'folder' && isSealed(n.title) ? titleHooks.sealed?.(n.title) || 'Locked folder' : n.title?.trim() || 'Untitled');

export const matches = (q, ...fields) => !q || fields.some((f) => (f || '').toLowerCase().includes(q));

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Inline style attributes are blocked by the Content-Security-Policy; setting them from script is allowed.
export function withStyle(node, props) {
  for (const [k, v] of Object.entries(props)) node.style.setProperty(k, v);
  return node;
}

// Asks for a name. With `where`, also asks which folder it goes in and resolves with { name, where }
// instead of just the name. where = { options(selectedId) → <option>s, selected, label, create }.
// With `create(parentId, name)` → new folder id, a button next to the list makes a new folder
// (inside the one picked) without leaving the dialog.
let nameWhere = null;
export function askName(title, value = '', yesLabel = 'Save', where = null) {
  const d = $('#nameDialog');
  nameWhere = where;
  $('#nameTitle').textContent = title;
  $('#nameInput').value = value;
  $('#nameYes').textContent = yesLabel;
  $('#nameWhereRow').hidden = !where;
  $('#nameNewRow').hidden = true;
  if (where) {
    fill($('#nameWhere'), ...where.options(where.selected ?? ''));
    $('#nameWhereLabel').textContent = where.label || 'Create in';
    $('#nameWhereNew').hidden = !where.create;
  }
  d.returnValue = '';
  d.showModal();
  $('#nameInput').select();
  return new Promise((resolve) => d.addEventListener('close', () => {
    const v = $('#nameInput').value.trim().slice(0, 300);
    const ok = d.returnValue === 'yes' && v;
    resolve(!ok ? null : where ? { name: v, where: $('#nameWhere').value } : v);
  }, { once: true }));
}

// Enter in a dialog's text box would press its first button (Cancel): handle it here instead.
$('#nameInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  $('#nameDialog').close('yes');
});

$('#nameWhereNew').addEventListener('click', () => {
  const row = $('#nameNewRow');
  row.hidden = !row.hidden;
  if (row.hidden) return;
  const sel = $('#nameWhere');
  const inside = sel.value ? sel.selectedOptions[0]?.textContent.trim() : '';
  $('#nameNewInput').placeholder = inside ? `New folder in "${inside}"` : 'New folder name';
  $('#nameNewInput').focus();
});

async function addWhereFolder() {
  const input = $('#nameNewInput');
  const name = input.value.trim().slice(0, 300);
  if (!name || !nameWhere?.create) return input.focus();
  $('#nameNewAdd').disabled = true;
  try {
    const id = await nameWhere.create($('#nameWhere').value, name);
    if (!id) return;
    fill($('#nameWhere'), ...nameWhere.options(id));
    input.value = '';
    $('#nameNewRow').hidden = true;
    $('#nameInput').focus();
  } finally {
    $('#nameNewAdd').disabled = false;
  }
}
$('#nameNewAdd').addEventListener('click', addWhereFolder);
$('#nameNewInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  addWhereFolder();
});

// Sheets marked "dismissable" (menus, pickers, questions) close when you click the dimmed area
// around them. The press has to start there too, so selecting text and letting go outside does not
// close anything. Sheets you type into are not marked, so a stray click never loses what you typed.
const outsideOf = (d, e) => {
  const r = d.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
};
let pressedOutside = null;
document.addEventListener('pointerdown', (e) => {
  const d = e.target;
  pressedOutside = d instanceof HTMLDialogElement && d.open && outsideOf(d, e) ? d : null;
});
document.addEventListener('click', (e) => {
  const d = e.target;
  if (d === pressedOutside && d.classList.contains('dismissable') && outsideOf(d, e)) d.close();
  pressedOutside = null;
});

// A small sheet of actions; resolves with the chosen action's value ('' when closed).
export function actionSheet(title, subtitle, actions) {
  const d = $('#actionSheet');
  $('#actionTitle').textContent = title;
  $('#actionSub').textContent = subtitle;
  fill($('#actionList'), ...actions.map((a) =>
    el('button', { class: `btn wide${a.danger ? ' danger-text' : ''}`, value: a.value }, icon(a.icon), a.label)));
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue), { once: true }));
}

let toastTimer;

export function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}

export function confirmDialog(title, text, yesLabel = 'Delete') {
  const d = $('#confirm');
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmYes').textContent = yesLabel;
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true }));
}

export function normalizeUrl(raw) {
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

export function listHeader(title, action) {
  return el('div', { class: 'list-head' }, el('h1', { text: title }), action);
}

export function formError(form, message) {
  const p = form.querySelector('.error');
  p.textContent = message;
  p.hidden = !message;
}

export async function copyValue(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast('Copied. Remember to clear it from your clipboard when done.');
  } catch {
    toast('Could not copy on this device.');
  }
}
