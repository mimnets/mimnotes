// ⋯ → Logs: the server's log and what devices reported (uploads, the player, sync, page errors), newest
// first. Filter to problems, uploads or the player; copy or download it to share. Lines of this device
// that are not on the server yet (offline) are shown too.
import { apiCall } from './sync.js';
import { deviceLines, flush } from './devlog.js';
import { $, confirmDialog, copyValue, el, fill, icon, toast } from './ui.js';

const FILTERS = [['all', 'All'], ['problems', 'Problems'], ['uploads', 'Uploads'], ['player', 'Player'], ['server', 'Server only']];
const ui = { filter: 'all', q: '', entries: [], error: '' };
let dialog = null;

const when = (t) => {
  const d = new Date(t);
  const today = d.toDateString() === new Date().toDateString();
  return `${today ? '' : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} `}${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
};
const sourceLabel = (s) => (s === 'server' ? 'Server' : s.replace(/^this device: /, 'This device · ').replace(/^device: /, ''));
const asText = (list) => list.map((e) => `${new Date(e.t).toISOString()} [${e.level}] ${sourceLabel(e.source)}: ${e.msg}`).join('\n');

function shown() {
  const q = ui.q.trim().toLowerCase();
  return ui.entries.filter((e) => {
    if (ui.filter === 'problems' && e.level === 'info') return false;
    if (ui.filter === 'uploads' && !/upload/i.test(e.msg)) return false;
    if (ui.filter === 'player' && !/^Player:/.test(e.msg)) return false;
    if (ui.filter === 'server' && e.source !== 'server') return false;
    return !q || e.msg.toLowerCase().includes(q) || e.source.toLowerCase().includes(q);
  });
}

function draw() {
  fill($('#logFilters'), ...FILTERS.map(([k, label]) => el('button', {
    class: `chip${ui.filter === k ? ' on' : ''}`, type: 'button', 'aria-pressed': String(ui.filter === k), text: label,
    onclick: () => { ui.filter = k; draw(); },
  })));
  const list = shown();
  const box = $('#logList');
  if (ui.error) {
    fill(box, el('p', { class: 'error small', text: ui.error }), ...list.map(row));
    return;
  }
  fill(box, ...(list.length ? list.map(row) : [el('p', { class: 'empty', text: ui.entries.length ? 'Nothing matches.' : 'The log is empty.' })]));
}

function row(e) {
  return el('div', { class: `log-row level-${e.level}` },
    el('span', { class: 'log-time', text: when(e.t) }),
    el('span', { class: `log-level ${e.level}`, text: e.level === 'info' ? 'info' : e.level === 'warn' ? 'warning' : 'problem' }),
    el('span', { class: 'log-source', text: sourceLabel(e.source) }),
    el('span', { class: 'log-msg', text: e.msg }));
}

async function load() {
  fill($('#logList'), el('p', { class: 'muted small', text: 'Loading…' }));
  await flush(); // this device's newest lines first, so they are in the list
  ui.error = '';
  let server = [];
  try {
    server = (await apiCall('GET', '/api/logs?limit=1500')).data?.entries || [];
  } catch (err) {
    ui.error = navigator.onLine ? `The server's log could not be loaded: ${err.message}. Showing this device only.` : 'Offline: showing this device only.';
  }
  // This device's lines that did not reach the server (offline, or the server is down).
  const seen = new Set(server.map((e) => `${e.t}|${e.msg}`));
  const local = deviceLines().filter((e) => !seen.has(`${e.t}|${e.msg}`));
  ui.entries = [...server, ...local].sort((a, b) => b.t - a.t);
  draw();
}

function ensureDialog() {
  if (dialog) return;
  dialog = el('dialog', { class: 'sheet wide-sheet log-dialog', 'aria-labelledby': 'logTitle' },
    el('div', { class: 'attach-head' },
      el('h2', { id: 'logTitle', text: 'Logs' }),
      el('div', { class: 'row-btns' },
        el('button', { class: 'icon-btn', type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: load }, icon('repeat')),
        el('button', { class: 'icon-btn', type: 'button', title: 'Copy what is shown', 'aria-label': 'Copy what is shown', onclick: () => copyValue(asText(shown())) }, icon('copy')),
        el('button', { class: 'icon-btn', type: 'button', title: 'Download as a text file', 'aria-label': 'Download as a text file', onclick: download }, icon('import')),
        el('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => dialog.close() }, icon('close')))),
    el('p', { class: 'muted small', text: 'What the server and your devices noticed: uploads, the music player, sync, backups, sign-ins and errors. Newest first.' }),
    el('div', { class: 'log-tools' },
      el('div', { class: 'chips', id: 'logFilters', role: 'group', 'aria-label': 'Show' }),
      el('input', { class: 'log-search', type: 'search', placeholder: 'Search the log', 'aria-label': 'Search the log', oninput: (e) => { ui.q = e.target.value; draw(); } })),
    el('div', { class: 'log-list', id: 'logList' }),
    el('div', { class: 'row end' },
      el('button', { class: 'btn danger-text small', type: 'button', onclick: clearLog }, icon('trash'), 'Clear the log')));
  document.body.append(dialog);
}

function download() {
  const blob = new Blob([`mimnotes log, ${new Date().toISOString()}\n\n${asText(shown())}\n`], { type: 'text/plain' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `mimnotes-log-${new Date().toISOString().slice(0, 10)}.txt` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function clearLog() {
  if (!(await confirmDialog('Clear the log?', 'All lines from the server and your devices are removed. New lines start from now.', 'Clear'))) return;
  try {
    await apiCall('DELETE', '/api/logs');
    toast('Log cleared');
    load();
  } catch (err) {
    toast(err.message);
  }
}

export function openLogs(filter = null) {
  ensureDialog();
  if (filter) ui.filter = filter;
  dialog.showModal();
  load();
}

$('#logsBtn')?.addEventListener('click', () => {
  $('#menu').close();
  openLogs();
});
