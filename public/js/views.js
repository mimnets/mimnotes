// How a page shows its items: list, grid or table, and in which order. One choice per page (and per Files
// section), remembered on this device. Pages give their sort keys; table headers sort by their column
// (a second click turns the order around).
import { el, icon } from './ui.js';

const KEY = 'mimnotes.views';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }

// cfg: { views: [[id, label, icon]], sorts: { key: { label, asc: 'A–Z', desc: 'Z–A', first: 'asc'|'desc', get } },
//        view, sort, desc } (the last three are the defaults).
export function viewOf(page, cfg) {
  const s = saved[page] || {};
  const view = cfg.views.some(([v]) => v === s.view) ? s.view : cfg.view;
  const sort = cfg.sorts[s.sort] ? s.sort : cfg.sort;
  const desc = typeof s.desc === 'boolean' && cfg.sorts[s.sort] ? s.desc : cfg.desc ?? cfg.sorts[sort].first === 'desc';
  return { view, sort, desc };
}

export function setView(page, patch) {
  saved[page] = { ...(saved[page] || {}), ...patch };
  localStorage.setItem(KEY, JSON.stringify(saved));
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const compare = (a, b) => (typeof a === 'string' || typeof b === 'string' ? collator.compare(String(a ?? ''), String(b ?? '')) : (a ?? 0) - (b ?? 0));

// A sorted copy of `list` by the page's current sort.
export function sorted(list, page, cfg) {
  const { sort, desc } = viewOf(page, cfg);
  const get = cfg.sorts[sort].get;
  return [...list].sort((x, y) => (desc ? -1 : 1) * compare(get(x), get(y)) || collator.compare(String(cfg.sorts.name?.get(x) ?? ''), String(cfg.sorts.name?.get(y) ?? '')));
}

// List / Grid / Table buttons and the Sort menu. onChange() redraws the items. hideSort(view) hides the
// menu for views with their own order (the Notes folder tree).
export function viewBar(page, cfg, onChange, { hideSort = () => false } = {}) {
  const cur = viewOf(page, cfg);
  const options = [];
  for (const [key, s] of Object.entries(cfg.sorts)) {
    const order = s.first === 'desc' ? [true, false] : [false, true];
    for (const desc of order) {
      const label = desc ? s.desc : s.asc;
      if (label) options.push(el('option', { value: `${key}:${desc ? 'd' : 'a'}`, text: `${s.label}: ${label}`, selected: cur.sort === key && cur.desc === desc }));
    }
  }
  return el('div', { class: 'view-bar' },
    el('div', { class: 'view-switch', role: 'group', 'aria-label': 'View' },
      cfg.views.map(([v, label, ic]) => el('button', {
        class: `icon-btn${cur.view === v ? ' on' : ''}`, type: 'button', title: label, 'aria-label': `${label} view`, 'aria-pressed': String(cur.view === v),
        onclick: () => { setView(page, { view: v }); onChange(); },
      }, icon(ic)))),
    hideSort(cur.view) ? null : el('label', { class: 'view-sort' }, icon('sort'), el('span', { class: 'sr-only', text: 'Sort' }),
      el('select', { 'aria-label': 'Sort by', onchange: (e) => {
        const [sort, d] = e.target.value.split(':');
        setView(page, { sort, desc: d === 'd' });
        onChange();
      } }, options)));
}

// A table. columns: [{ key (a sort key, or null), label, cell(item) → node|string, cls }]; actions(item) → node.
// Clicking a sortable header sorts by it; clicking it again turns the order around.
export function dataTable(page, cfg, items, columns, onChange, { actions = null, rowAttrs = () => ({}) } = {}) {
  const cur = viewOf(page, cfg);
  const head = el('tr', {}, columns.map((c) => {
    const on = c.key && cur.sort === c.key;
    const label = c.key
      ? el('button', { class: 'th-sort', type: 'button', onclick: () => {
          const desc = on ? !cur.desc : cfg.sorts[c.key].first === 'desc';
          setView(page, { sort: c.key, desc });
          onChange();
        } }, c.label, on ? el('span', { class: 'th-dir', 'aria-hidden': 'true', text: cur.desc ? '↓' : '↑' }) : null)
      : c.label;
    return el('th', { class: c.cls || '', scope: 'col', 'aria-sort': on ? (cur.desc ? 'descending' : 'ascending') : null }, label);
  }), actions ? el('th', { class: 'col-actions' }, el('span', { class: 'sr-only', text: 'Actions' })) : null);
  const body = items.map((it) => el('tr', rowAttrs(it), columns.map((c) => {
    const v = c.cell(it);
    return el('td', { class: c.cls || '' }, v ?? '');
  }), actions ? el('td', { class: 'col-actions' }, actions(it)) : null));
  return el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' }, el('thead', {}, head), el('tbody', {}, body)));
}

export const shortDate = (ts) => new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(ts).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

