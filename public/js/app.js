// mimnotes app entry: routing, rendering the current tab, sync events and startup.
import { api, AuthError } from './sync.js';
import { VAULT_ID } from './vault.js';
import { state, sync, vault } from './core.js';
import { applyFullWindow, flushEditor, refreshList, renderDetail } from './editor.js';
import { renderFileItems, renderFiles } from './files.js';
import { renderJournalList } from './journal.js';
import { renderLinkItems, renderLinks } from './links.js';
import { showApp, showLogin, showSetup } from './login.js';
import { renderNotesList } from './notes.js';
import { resyncPush } from './notifications.js';
import { restorePlayer } from './player.js';
import { checkReminders } from './reminders.js';
import { renderSecretItems, renderSecrets } from './secrets.js';
import { separateFolders } from './spaces.js';
import { resolveRoute, routeHash } from './tree.js';
import { $, el, fill, icon, toast } from './ui.js';
// Modules that only add event listeners (menu, import, layout).
import './menu.js';
import './importer.js';
import './layout.js';
import { takeSynced } from './appearance.js';
import './reorder.js';
import './trash.js';
import './logview.js';
import './restore.js';
import { devlog } from './devlog.js';

function parseRoute() {
  const [, t = 'notes', part = null] = location.hash.replace(/^#/, '').split('/');
  const tab = ['notes', 'journal', 'links', 'secrets', 'files'].includes(t) ? t : 'notes';
  let decoded = part;
  try { decoded = part && decodeURIComponent(part); } catch { /* badly encoded: use as is */ }
  return { tab, id: decoded ? resolveRoute(tab, decoded) : null };
}

// Show the readable address for the open item (after a rename, or when an old full-id link was used).
function fixAddress() {
  const { tab, id } = state.route;
  if (!id || !sync.get(id)) return;
  const want = routeHash(tab, id);
  if (location.hash !== want) history.replaceState(null, '', want);
}

export function go(tab, id = null, replace = false) {
  const hash = routeHash(tab, id);
  if (location.hash === hash) return render();
  if (replace) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
  render();
}

window.addEventListener('hashchange', render);

export function render() {
  flushEditor();
  state.route = parseRoute();
  fixAddress();
  const { tab, id } = state.route;
  const shell = $('#app');
  shell.dataset.tab = tab;
  shell.classList.toggle('has-detail', !!id || tab === 'links' || tab === 'secrets' || tab === 'files');
  applyFullWindow();
  // Files sub-menu: #/files/audio, #/files/docs, #/files/media (plain #/files opens the last one used).
  if (tab === 'files' && ['audio', 'docs', 'media'].includes(id)) {
    state.fileSection = id;
    localStorage.setItem('mimnotes.fileSection', id);
  }
  document.querySelectorAll('.rail a[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  document.querySelectorAll('.rail a.rail-sub').forEach((a) => {
    const on = tab === 'files' && a.dataset.section === state.fileSection;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (tab === 'notes') {
    renderNotesList();
    renderDetail();
  } else if (tab === 'journal') {
    renderJournalList();
    renderDetail();
  } else {
    fill($('#listPane'));
    if (tab === 'links') renderLinks();
    else if (tab === 'files') renderFiles();
    else renderSecrets();
  }
}

export function searchBox(tab, placeholder) {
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
      else if (tab === 'files') renderFileItems();
      else renderLinkItems();
      const again = document.querySelector(`.search[data-tab="${tab}"] input`);
      again?.focus();
      again?.setSelectionRange(pos, pos);
    },
  });
  return el('label', { class: 'search', 'data-tab': tab }, icon('search'), input);
}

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

$('#syncBtn').addEventListener('click', () => {
  flushEditor();
  if (sync.state === 'auth') return showLogin();
  sync.sync();
});

sync.addEventListener('state', updateSyncBadge);

// Sync trouble goes to the log (⋯ → Logs), once per new problem.
let lastSyncProblem = '';
sync.addEventListener('state', (e) => {
  const { state: s, message } = e.detail || {};
  const problem = s === 'auth' ? `Sync: signed out (${message || 'session ended'}); files and music cannot load until you sign in again`
    : s === 'error' ? `Sync failed: ${message}` : '';
  if (problem && problem !== lastSyncProblem) devlog(s === 'auth' ? 'warn' : 'error', problem);
  if (s === 'idle' && lastSyncProblem) devlog('info', 'Sync works again');
  if (s === 'idle' || problem) lastSyncProblem = problem;
});

sync.addEventListener('notice', (e) => toast(e.detail.message));

sync.addEventListener('change', (e) => {
  updateSyncBadge();
  separateFolders();
  if (state.route.id && e.detail.ids.includes(state.route.id)) fixAddress();
  if (!e.detail.remote) return;
  const ed = state.editor;
  // After everything was downloaded again (a restored backup), the open item may not exist any more.
  const goneAfterReload = ed && e.detail.all && !ed.draft && !sync.get(ed.id);
  if (ed && (e.detail.ids.includes(ed.id) || goneAfterReload) && !ed.dirty) {
    const item = sync.get(ed.id);
    if (!item) {
      toast(goneAfterReload ? 'This note is not in the restored data.' : 'This item was deleted on another device.');
      state.editor = null;
      return go(state.route.tab, null, true);
    }
    const ta = $('#bodyInput');
    const title = $('#titleInput');
    // Our own save coming back from the server changes nothing on screen: keep the editor as it is
    // (rebuilding it would drop edit mode, e.g. while a dialog opened from the note has the focus).
    const same = ta && ta.value === (item.body || '') && (!title || title.value === (item.title || ''));
    if (ta && !same && document.activeElement !== ta && document.activeElement !== title) {
      state.editor = null;
      renderDetail();
    }
  }
  if (state.route.tab === 'links') renderLinkItems();
  else if (state.route.tab === 'files') renderFileItems();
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
  takeSynced(); // appearance saved in the synced settings (another device, or a restored backup)
  let signedIn = false;
  try {
    await api.me();
    signedIn = true;
  } catch (err) {
    // Offline with data on the device: let the user keep working.
    if (!(err instanceof AuthError) && sync.items.size) signedIn = true;
  }
  if (!signedIn) {
    try {
      const { data } = await api.setupStatus();
      if (data.needed) return showSetup(data.open);
    } catch { /* offline: show sign-in */ }
    return showLogin();
  }
  showApp();
  separateFolders();
  sync.sync();
  checkReminders();
  resyncPush();
  restorePlayer();
})();
