// Settings (⋯): tabs for appearance, backup, reminders, account and tools; the last tab used opens again.
import { api } from './sync.js';
import { generatePassphrase } from './vault.js';
import { forgetQuickUnlock } from './quickunlock.js';
import { resetPlayer } from './player.js';
import { state, sync, vault } from './core.js';
import { showDriveInfo } from './drive.js';
import { flushEditor } from './editor.js';
import { showLogin } from './login.js';
import { disablePush, showPushInfo } from './notifications.js';
import { lockVault } from './secrets.js';
import { foldersIn } from './tree.js';
import { $, ago, confirmDialog, copyValue, el, fill, icon, plural, toast } from './ui.js';

function describeBackup(b) {
  if (!b) return 'No backup yet';
  return `Last backup ${ago(Date.parse(b.at))} · ${b.notes} notes, ${b.journal} journal, ${b.links} links${b.reminders ? `, ${b.reminders} reminders` : ''}`;
}

const TAB_KEY = 'mimnotes.settingsTab';
function showPane(name, focus = false) {
  const tabs = [...document.querySelectorAll('.settings-tabs [role="tab"]')];
  const tab = tabs.find((t) => t.dataset.pane === name) || tabs[0];
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(`#pane-${t.dataset.pane}`).hidden = !on;
  }
  localStorage.setItem(TAB_KEY, tab.dataset.pane);
  if (focus) tab.focus();
}
document.querySelector('.settings-tabs').addEventListener('click', (e) => {
  const t = e.target.closest('[role="tab"]');
  if (t) showPane(t.dataset.pane);
});
// Arrow keys move between tabs (Up/Down in the side list, Left/Right on top).
document.querySelector('.settings-tabs').addEventListener('keydown', (e) => {
  const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  const to = step ? (i + step + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
  if (to < 0) return;
  e.preventDefault();
  showPane(tabs[to].dataset.pane, true);
});
showPane(localStorage.getItem(TAB_KEY) || 'look');

$('#menuBtn').addEventListener('click', async () => {
  const counts = { note: sync.list('note').length, journal: sync.list('journal').length, link: sync.list('link').length, folder: foldersIn('notes').length };
  $('#menuStats').textContent = `${counts.note} notes in ${plural(counts.folder, 'folder')} · ${counts.journal} journal entries · ${counts.link} links`;
  $('#menu').showModal();
  document.querySelector('.settings-tabs [aria-selected="true"]')?.focus();
  showPushInfo();
  try {
    const { data } = await api.me();
    state.passwordFromEnv = !!data.passwordFromEnv;
    $('#backupInfo').textContent = describeBackup(data.backup);
    showDriveInfo(data.drive);
  } catch {
    $('#backupInfo').textContent = 'Server not reachable';
    $('#driveInfo').textContent = '';
  }
});

$('#passwordBtn').addEventListener('click', () => {
  $('#menu').close();
  $('#passwordForm').reset();
  $('#pwSignOut').checked = true;
  $('#passwordError').hidden = true;
  $('#pwGenOut').hidden = true;
  $('#pwGenerate').textContent = 'Generate a strong password';
  $('#passwordEnvNote').hidden = !state.passwordFromEnv;
  $('#passwordDialog').showModal();
  $('#pwCurrent').focus();
});

$('#pwGenerate').addEventListener('click', () => {
  const pass = generatePassphrase();
  $('#pwNew').value = pass;
  $('#pwNew2').value = pass;
  fill($('#pwGenOut'),
    el('code', { class: 'gen-out', text: pass }),
    el('button', { class: 'btn small', type: 'button', onclick: () => copyValue(pass) }, icon('copy'), 'Copy'),
    el('p', { class: 'muted small', text: 'Save it in your password manager before you change it.' }));
  $('#pwGenOut').hidden = false;
  $('#pwGenerate').textContent = 'Generate another';
});

// Enter in a field would press the first button (Cancel): change the password instead.
$('#passwordForm').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
  e.preventDefault();
  e.currentTarget.requestSubmit($('#passwordSave'));
});

$('#passwordForm').addEventListener('submit', async (e) => {
  if (e.submitter?.id !== 'passwordSave') return; // Cancel closes the dialog
  e.preventDefault();
  const err = $('#passwordError');
  const showError = (m) => { err.textContent = m; err.hidden = false; };
  err.hidden = true;
  const current = $('#pwCurrent').value;
  const next = $('#pwNew').value;
  if (next.length < 10) return showError('Use at least 10 characters.');
  if (next !== $('#pwNew2').value) return showError('The two new passwords do not match.');
  if (next === current) return showError('The new password is the same as the current one.');
  const btn = $('#passwordSave');
  btn.disabled = true;
  btn.textContent = 'Changing…';
  try {
    const { data } = await api.changePassword(current, next, $('#pwSignOut').checked);
    $('#passwordDialog').close();
    toast(`Password changed${data.signedOut ? `, ${plural(data.signedOut, 'other device')} signed out` : ''}. Update it in your password manager.`);
  } catch (ex) {
    showError(ex instanceof TypeError ? 'Cannot reach the server.' : ex.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Change password';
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
    showDriveInfo(data.drive);
    toast(data.drive?.connected ? 'Backup saved. Copying it to Google Drive now.' : 'Backup saved on the server. Set up Google Drive to keep a copy there.');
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
  await disablePush().catch(() => {}); // a signed-out device should not get reminders
  try { await api.logout(); } catch { /* offline: still clear locally */ }
  lockVault(false);
  resetPlayer();
  await forgetQuickUnlock().catch(() => {}); // also tells the password manager the passkey is unused
  vault.quick = undefined;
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
