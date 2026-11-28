// Sign-in screen and first-run setup (password and Secrets passphrase).
import { api } from './sync.js';
import { createVault, generatePassphrase, VAULT_ID } from './vault.js';
import { render } from './app.js';
import { sync, vault } from './core.js';
import { touchVault } from './secrets.js';
import { $, copyValue, el, toast } from './ui.js';

export function showLogin() {
  $('#app').hidden = true;
  $('#setup').hidden = true;
  $('#login').hidden = false;
  $('#password').focus();
}

function fillSetup() {
  $('#setupPass').value = generatePassphrase();
  $('#setupVault').value = generatePassphrase();
}

export function showSetup(open) {
  $('#app').hidden = true;
  $('#login').hidden = true;
  $('#setup').hidden = false;
  fillSetup();
  const err = $('#setupError');
  err.hidden = open;
  err.textContent = open ? '' : 'First-run setup closed for safety (it stays open for an hour after the server starts). Restart the server: docker compose restart mimnotes, then reload this page.';
  $('#setupForm button[type="submit"]').disabled = !open;
}

$('#setupNew').addEventListener('click', fillSetup);

for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', () => copyValue($(`#${b.dataset.copy}`).value));
}

$('#setupDownload').addEventListener('click', () => {
  const text = [
    'mimnotes',
    `Address: ${location.origin}`,
    `Made: ${new Date().toLocaleString()}`,
    '',
    `Sign-in password:   ${$('#setupPass').value}`,
    `Secrets passphrase: ${$('#setupVault').value}`,
    '',
    'Keep this file somewhere safe (a password manager is best), then delete it from Downloads.',
    'If the Secrets passphrase is lost, the secrets cannot be opened by anyone.',
  ].join('\n');
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'mimnotes-passwords.txt' });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});

$('#setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#setupError');
  err.hidden = true;
  const pass = $('#setupPass').value.trim();
  const phrase = $('#setupVault').value.trim();
  const fail = (m) => { err.textContent = m; err.hidden = false; };
  if (pass.length < 10 || phrase.length < 10) return fail('Both need at least 10 characters.');
  if (pass === phrase) return fail('Use a different passphrase for Secrets than for signing in.');
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Setting up…';
  try {
    await api.setup(pass);
    await sync.reset();
    await sync.sync();
    if (!sync.get(VAULT_ID)) {
      const { key, body } = await createVault(phrase);
      await sync.save({ id: VAULT_ID, type: 'vault', body });
      vault.key = key;
      touchVault();
    }
    $('#setup').hidden = true;
    $('#setupPass').value = '';
    $('#setupVault').value = '';
    showApp();
    sync.sync();
    toast('All set. Secrets are unlocked for now.');
  } catch (ex) {
    fail(ex instanceof TypeError ? 'Cannot reach the server.' : ex.message);
    btn.disabled = false;
    btn.textContent = 'Start using mimnotes';
  }
});

export function showApp() {
  $('#login').hidden = true;
  $('#setup').hidden = true;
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
