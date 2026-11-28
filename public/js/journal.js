// Journal list and opening a day.
import { go, searchBox } from './app.js';
import { newId, state, sync } from './core.js';
import { openReminder, reminderSection } from './reminders.js';
import { routeHash } from './tree.js';
import { $, el, fill, icon, listHeader, longDay, matches, monthLabel, shortDay, snippet, today } from './ui.js';

export function renderJournalList() {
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
        { class: `row-item day-item${state.route.id === j.id ? ' active' : ''}`, href: routeHash('journal', j.id) },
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
  fill($('#listPane'), 
    listHeader('Journal', el('div', { class: 'head-actions' },
      el('button', { class: 'icon-btn', type: 'button', title: 'New reminder', 'aria-label': 'New reminder', onclick: () => openReminder(null, today()) }, icon('bell')),
      el('button', { class: 'btn primary small', type: 'button', onclick: () => openDay(today()) }, icon('plus'), 'Today'))),
    el('div', { class: 'date-row' }, el('span', { class: 'muted small', text: 'Go to date' }), dateInput),
    searchBox('journal', 'Search journal'),
    reminderSection(q),
    groups.length
      ? el('div', { class: 'rows' }, groups.map((g) => [el('h2', { class: 'group', text: g.label }), ...g.items]))
      : el('p', { class: 'empty', text: q ? 'No entries match your search.' : 'No journal entries yet. Tap Today to start.' }),
  );
}

export function openDay(day) {
  const existing = sync.list('journal').filter((j) => j.day === day).sort((a, b) => a.createdAt - b.createdAt)[0];
  if (existing) return go('journal', existing.id);
  const id = newId();
  state.pendingNew = { id, type: 'journal', day, title: '', body: '' };
  go('journal', id);
}
