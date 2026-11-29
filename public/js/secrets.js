// Secrets and variables, encrypted on this device with the vault passphrase.
import { createVault, decrypt, encrypt, generatePassphrase, unlockVault, unlockVaultRaw, VAULT_ID } from './vault.js';
import { enableQuickUnlock, forgetQuickUnlock, prfSupport, quickKind, quickUnlock } from './quickunlock.js';
import { go, searchBox } from './app.js';
import { state, sync, vault } from './core.js';
import { folderFilter, moveItem } from './folders.js';
import { separateFolders } from './spaces.js';
import { forgetNames, nameOf, namesPending, openNames, sealName } from './sealed.js';
import { folderOptions, inFolder, liveFilter, pathLabel, pathOrNone } from './tree.js';
import { dataTable, shortDate, sorted, viewBar, viewOf } from './views.js';
import { $, confirmDialog, copyValue, el, fill, formError, icon, listHeader, matches, toast } from './ui.js';

const AUTO_LOCK_MS = 10 * 60 * 1000;

export function touchVault() {
  if (!vault.key) return;
  clearTimeout(vault.lockTimer);
  vault.lockTimer = setTimeout(() => lockVault(true), AUTO_LOCK_MS);
}

for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, touchVault, { passive: true });

export function lockVault(rerender = true) {
  clearTimeout(vault.lockTimer);
  vault.key = null;
  vault.plain.clear();
  forgetNames();
  vault.revealed.clear();
  vault.editing = null;
  vault.changing = false;
  if (vault.pendingRaw) vault.pendingRaw.fill(0);
  vault.pendingRaw = null;
  if (rerender && state.route.tab === 'secrets') renderSecrets();
  window.dispatchEvent(new Event('mimnotes:vault-locked')); // hides values shown in notes
}

// Password managers save and fill a password best next to a username; this one names the vault
// so it is kept apart from the sign-in password.
const vaultUser = () => el('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: 'mimnotes Secrets', readonly: true, tabindex: '-1', 'aria-hidden': 'true' });

// Quick unlock state for this device: vault.quick is 'prf', 'tap' or null, vault.prf whether
// fingerprint unlock can work (true, false, or null = maybe). undefined = not read yet.
export async function loadQuick() {
  const [kind, prf] = await Promise.all([quickKind(), prfSupport()]);
  vault.quick = kind;
  vault.prf = prf;
}

// Unlocks Secrets from anywhere (a secret in a note): fingerprint or one tap when this device has it,
// otherwise (or if that fails or is cancelled) the passphrase. Resolves true when unlocked.
export async function ensureUnlocked() {
  if (vault.key) { touchVault(); return true; }
  const cfg = sync.get(VAULT_ID);
  if (!cfg) { toast('Set up Secrets first, on the Secrets page.'); return false; }
  if (vault.quick === undefined) await loadQuick();
  if (vault.quick) {
    try { vault.key = await quickUnlock(cfg.body); } catch { await loadQuick(); }
  }
  if (!vault.key) {
    const key = await askPassphrase(cfg.body);
    if (!key || vault.key) return !!vault.key;
    vault.key = key;
  }
  touchVault();
  await openNames();
  if (state.route.tab === 'secrets') renderSecrets();
  return true;
}

function askPassphrase(vaultBody) {
  return new Promise((resolve) => {
    const input = el('input', { id: 'refPass', type: 'password', name: 'password', autocomplete: 'current-password', required: true });
    const err = el('p', { class: 'error', role: 'alert', hidden: true });
    const yes = el('button', { class: 'btn primary', type: 'submit', text: 'Unlock' });
    const d = el('dialog', { class: 'sheet dismissable' });
    const form = el('form', { onsubmit: async (e) => {
      e.preventDefault();
      yes.disabled = true;
      try {
        resolve(await unlockVault(input.value, vaultBody));
        d.close();
      } catch (x) {
        err.textContent = x.message;
        err.hidden = false;
        yes.disabled = false;
        input.select();
      }
    } },
    el('h2', { text: 'Unlock Secrets' }),
    vaultUser(),
    el('label', { for: 'refPass', text: 'Vault passphrase' }),
    input, err,
    el('div', { class: 'row end' },
      el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => d.close() }),
      yes));
    d.append(form);
    document.body.append(d);
    d.addEventListener('close', () => { d.remove(); resolve(null); }, { once: true });
    d.showModal();
    input.focus();
  });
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
      fill(out, 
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

export function renderSecrets() {
  state.editor = null;
  const detail = $('#detail');
  const cfg = sync.get(VAULT_ID);

  if (!cfg) {
    const form = el('form', { class: 'vault-card', onsubmit: setupVault },
      vaultUser(),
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
    fill(detail, el('div', { class: 'secrets-page' }, form));
    $('#vaultPass').focus();
    return;
  }

  if (!vault.key) {
    if (vault.quick === undefined) {
      loadQuick().then(() => { if (state.route.tab === 'secrets' && !vault.key) renderSecrets(); });
      fill(detail, el('div', { class: 'secrets-page' }));
      return;
    }
    const quick = vault.quick;
    const offer = !quick;
    const form = el('form', { class: 'vault-card', onsubmit: unlock },
      icon('lock'),
      el('h2', { text: 'Secrets are locked' }),
      quick ? el('button', { class: 'btn primary', type: 'button', id: 'quickBtn', onclick: unlockQuick },
        icon(quick === 'prf' ? 'key' : 'lock'), quick === 'prf' ? 'Unlock with fingerprint or face' : 'Unlock') : null,
      quick ? el('p', { class: 'error', id: 'quickError', role: 'alert', hidden: true }) : null,
      quick ? el('p', { class: 'muted small', text: 'Or type the passphrase:' }) : null,
      vaultUser(),
      el('label', { for: 'unlockPass', text: 'Vault passphrase' }),
      el('input', { id: 'unlockPass', type: 'password', name: 'password', autocomplete: 'current-password', required: true }),
      offer ? el('label', { class: 'check' },
        el('input', { id: 'quickRemember', type: 'checkbox', checked: vault.prf !== false }),
        vault.prf === false ? 'Remember on this device (unlock with one tap)' : 'Unlock with fingerprint or face on this device next time') : null,
      offer && vault.prf === false ? el('p', { class: 'muted small', text: 'This device has no fingerprint unlock for web apps, so anyone using it while you are signed in could open Secrets with one tap.' }) : null,
      el('p', { class: 'error', role: 'alert', hidden: true }),
      el('button', { class: quick ? 'btn' : 'btn primary', type: 'submit', text: 'Unlock' }),
      el('p', { class: 'muted small', text: 'Locks again after 10 minutes without activity.' }),
    );
    fill(detail, el('div', { class: 'secrets-page' }, form));
    if (quick) $('#quickBtn').focus();
    else $('#unlockPass').focus();
    return;
  }

  // Folder names are encrypted: open them before drawing the folder pickers.
  if (namesPending()) {
    openNames().then(() => { if (state.route.tab === 'secrets' && vault.key) renderSecrets(); });
    fill(detail, el('div', { class: 'secrets-page' }));
    return;
  }
  const editing = vault.editing ? vault.plain.get(vault.editing)?.data : null;
  vault.folder = liveFilter(vault.folder, 'secrets');
  const secretFolder = editing ? (liveFilter(editing.folder || '', 'secrets') === 'all' ? '' : editing.folder || '') : vault.folder === 'all' ? '' : vault.folder;
  const form = el('form', { class: 'secret-form', id: 'secretForm', onsubmit: saveSecret },
    el('input', { id: 'secretName', type: 'text', placeholder: 'Name, e.g. OPENAI_API_KEY', maxlength: 200, required: true, autocomplete: 'off', spellcheck: false, 'aria-label': 'Name', value: editing?.name || '' }),
    el('select', { id: 'secretKind', 'aria-label': 'Type' },
      el('option', { value: 'secret', text: 'Secret (hidden)', selected: editing ? editing.kind !== 'variable' : true }),
      el('option', { value: 'variable', text: 'Variable (shown)', selected: editing?.kind === 'variable' }),
    ),
    el('textarea', { id: 'secretValue', placeholder: 'Value', required: true, spellcheck: false, autocomplete: 'off', 'aria-label': 'Value', value: editing?.value || '' }),
    el('input', { class: 'note-input', id: 'secretNote', type: 'text', placeholder: 'Note (optional), e.g. where it is used', maxlength: 1000, 'aria-label': 'Note', value: editing?.note || '' }),
    el('label', { class: 'folder-pick note-input' }, icon('folder'), el('select', { id: 'secretFolder', 'aria-label': 'Folder' }, folderOptions(secretFolder, { space: 'secrets' }))),
    el('div', { class: 'row' },
      el('button', { class: 'btn primary', type: 'submit' }, icon(editing ? 'edit' : 'plus'), editing ? 'Save changes' : 'Add'),
      editing ? el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { vault.editing = null; renderSecrets(); } }) : null,
    ),
  );

  const changeForm = vault.changing
    ? el('form', { class: 'vault-card', onsubmit: changePassphrase },
        vaultUser(),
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

  fill(detail, 
    el('div', { class: 'secrets-page' },
      listHeader('Secrets', el('div', { class: 'head-actions' },
        el('button', { class: 'btn small', type: 'button', text: 'Change passphrase', onclick: () => { vault.changing = true; renderSecrets(); } }),
        el('button', { class: 'btn small', type: 'button', onclick: () => lockVault(true) }, icon('lock'), 'Lock'),
      )),
      changeForm,
      quickNotice(),
      el('p', { class: 'muted small', text: 'Encrypted on this device with your vault passphrase. The server and backups only store scrambled data.' }),
      form,
      el('div', { class: 'links-tools' }, chips, folderFilter(vault.folder, (v) => { vault.folder = v; renderSecrets(); }, 'secrets'), searchBox('secrets', 'Search by name or note'), el('div', { id: 'viewSlot' })),
      el('div', { id: 'secretItems', class: 'secret-list' }),
    ),
  );
  if (editing) $('#secretValue').focus();
  renderSecretItems();
}

export async function decryptAll() {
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
  await openNames(); // folders that arrived from another device
  separateFolders(); // secrets in a shared folder can only be moved while unlocked
  return items;
}

// One card per row (list), cards side by side (grid) or a table; and the order (views.js).
const SECRET_VIEWS = {
  views: [['list', 'List', 'list'], ['grid', 'Grid', 'grid'], ['table', 'Table', 'table']],
  sorts: {
    name: { label: 'Name', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (r) => r.p.data?.name || '' },
    date: { label: 'Changed', desc: 'newest first', asc: 'oldest first', first: 'desc', get: (r) => r.it.updatedAt },
    kind: { label: 'Type', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (r) => (r.p.data?.kind === 'variable' ? 'Variable' : 'Secret') },
    folder: { label: 'Folder', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (r) => pathLabel(r.it) },
  },
  view: 'list',
  sort: 'name',
};

export async function renderSecretItems() {
  const box = $('#secretItems');
  if (!box || !vault.key) return;
  const { view } = viewOf('secrets', SECRET_VIEWS);
  fill($('#viewSlot'), viewBar('secrets', SECRET_VIEWS, renderSecretItems));
  box.className = { list: 'secret-list', grid: 'secret-grid', table: 'secret-table' }[view];
  const token = ++vault.renderToken;
  const items = await decryptAll();
  if (token !== vault.renderToken || !vault.key) return;
  const q = (state.query.secrets || '').trim().toLowerCase();
  const rows = sorted(items
    .map((it) => ({ it, p: vault.plain.get(it.id) }))
    .filter(({ p }) => {
      if (p.error) return vault.filter === 'all' && vault.folder === 'all' && !q;
      if (vault.filter !== 'all' && (p.data.kind === 'variable' ? 'variable' : 'secret') !== vault.filter) return false;
      if (vault.folder !== 'all' && !inFolder(it, vault.folder)) return false;
      return matches(q, p.data.name, p.data.note);
    }), 'secrets', SECRET_VIEWS);

  if (!rows.length) {
    fill(box, el('p', { class: 'empty', text: q || vault.filter !== 'all' ? 'Nothing matches.' : 'No secrets yet. Add one above.' }));
    return;
  }
  const reveal = (id, shown) => { shown ? vault.revealed.delete(id) : vault.revealed.add(id); renderSecretItems(); };
  if (view === 'table') {
    const ok = rows.filter(({ p }) => !p.error);
    return fill(box, dataTable('secrets', SECRET_VIEWS, ok, [
      { key: 'name', label: 'Name', cls: 'col-name', cell: ({ p }) => el('span', { class: 'secret-name' }, p.data.name) },
      { key: 'kind', label: 'Type', cls: 'col-opt', cell: ({ p }) => el('span', { class: `badge${p.data.kind !== 'variable' ? ' secret' : ''}`, text: p.data.kind !== 'variable' ? 'Secret' : 'Variable' }) },
      { key: null, label: 'Value', cls: 'col-value', cell: ({ it, p }) => {
        const shown = p.data.kind === 'variable' || vault.revealed.has(it.id);
        return el('span', { class: `secret-value inline${shown ? '' : ' masked'}`, text: shown ? p.data.value : '••••••••' });
      } },
      { key: 'folder', label: 'Folder', cls: 'col-opt', cell: ({ it }) => pathLabel(it) || '—' },
      { key: null, label: 'Note', cls: 'col-opt col-note', cell: ({ p }) => p.data.note || '' },
      { key: 'date', label: 'Changed', cls: 'col-date', cell: ({ it }) => shortDate(it.updatedAt) },
    ], renderSecretItems, {
      actions: ({ it, p }) => {
        const d = p.data;
        const shown = d.kind === 'variable' || vault.revealed.has(it.id);
        return el('span', { class: 'row-btns' },
          d.kind !== 'variable' ? el('button', { class: 'icon-btn', type: 'button', title: shown ? 'Hide' : 'Show', 'aria-label': `${shown ? 'Hide' : 'Show'} ${d.name}`, onclick: () => reveal(it.id, shown) }, icon('eye')) : null,
          el('button', { class: 'icon-btn', type: 'button', title: 'Copy value', 'aria-label': `Copy ${d.name}`, onclick: () => copyValue(d.value) }, icon('copy')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Edit', 'aria-label': `Edit ${d.name}`, onclick: () => { vault.editing = it.id; renderSecrets(); } }, icon('edit')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Delete', 'aria-label': `Delete ${d.name}`, onclick: () => deleteSecret(it.id, d.name) }, icon('trash')));
      },
    }));
  }
  fill(box,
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
        el('span', { class: 'secret-name' }, d.name, el('span', { class: `badge${isSecret ? ' secret' : ''}`, text: isSecret ? 'Secret' : 'Variable' }), pathOrNone(it)),
        el('div', { class: 'secret-actions' },
          isSecret ? el('button', { class: 'btn', type: 'button', text: shown ? 'Hide' : 'Show', onclick: () => reveal(it.id, shown) }) : null,
          el('button', { class: 'icon-btn', type: 'button', title: 'Copy value', 'aria-label': `Copy ${d.name}`, onclick: () => copyValue(d.value) }, icon('copy')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Move to a folder', 'aria-label': `Move ${d.name} to a folder`, onclick: () => moveItem(it.id) }, icon('move')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Edit', 'aria-label': `Edit ${d.name}`, onclick: () => { vault.editing = it.id; renderSecrets(); } }, icon('edit')),
          el('button', { class: 'icon-btn', type: 'button', title: 'Delete', 'aria-label': `Delete ${d.name}`, onclick: () => deleteSecret(it.id, d.name) }, icon('trash')),
        ),
        el('div', { class: `secret-value${shown ? '' : ' masked'}`, text: shown ? d.value : '••••••••••••' }),
        d.note ? el('div', { class: 'secret-note', text: d.note }) : null,
        usedIn(it.id),
      );
    }),
  );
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
  const remember = $('#quickRemember')?.checked;
  const body = sync.get(VAULT_ID).body;
  btn.disabled = true;
  btn.textContent = 'Unlocking…';
  try {
    if (remember) {
      const { key, raw } = await unlockVaultRaw($('#unlockPass').value, body);
      vault.key = key;
      vault.pendingRaw = raw;
    } else {
      vault.key = await unlockVault($('#unlockPass').value, body);
    }
  } catch (err) {
    formError(form, err.message);
    btn.disabled = false;
    btn.textContent = 'Unlock';
    $('#unlockPass').select();
    return;
  }
  touchVault();
  renderSecrets();
  if (remember) await turnOnQuick();
}

async function unlockQuick() {
  $('#quickBtn').disabled = true;
  try {
    vault.key = await quickUnlock(sync.get(VAULT_ID).body);
    touchVault();
    renderSecrets();
  } catch (err) {
    await loadQuick();
    if (state.route.tab !== 'secrets' || vault.key) return;
    renderSecrets(); // if quick unlock was forgotten (passphrase changed), this shows the plain form
    const box = $('#quickError') || $('#detail form .error');
    if (box) { box.textContent = err.message; box.hidden = false; } else toast(err.message);
  }
}

// Uses the raw key kept from the unlock just now; afterwards it is wiped.
async function turnOnQuick() {
  const raw = vault.pendingRaw;
  if (!raw || !vault.key) return;
  vault.quickError = null;
  try {
    const { kind, fellBack } = await enableQuickUnlock(raw, sync.get(VAULT_ID).body, vault.prf === false ? 'tap' : 'prf');
    raw.fill(0);
    if (vault.pendingRaw === raw) vault.pendingRaw = null;
    vault.quick = kind;
    toast(kind === 'prf' ? 'Fingerprint unlock is on for this device'
      : fellBack ? 'This device cannot use fingerprint unlock here, so it will unlock with one tap instead.'
      : 'This device will unlock Secrets with one tap');
  } catch (err) {
    vault.quickError = err.message;
  }
  if (vault.key && state.route.tab === 'secrets') renderSecrets();
}

async function turnOffQuick() {
  if (!(await confirmDialog('Turn off quick unlock?', 'This device will ask for the vault passphrase again next time.', 'Turn off'))) return;
  await forgetQuickUnlock();
  vault.quick = null;
  renderSecrets();
  toast('Quick unlock turned off on this device');
}

function quickNotice() {
  if (vault.pendingRaw) {
    return el('div', { class: 'warn quick-note' },
      el('span', { text: vault.quickError || 'Setting up quick unlock…' }),
      vault.quickError ? el('div', { class: 'row' },
        el('button', { class: 'btn small', type: 'button', text: 'Try again', onclick: turnOnQuick }),
        el('button', { class: 'btn small', type: 'button', text: 'Not now', onclick: () => { vault.pendingRaw?.fill(0); vault.pendingRaw = null; renderSecrets(); } }),
      ) : null,
    );
  }
  if (!vault.quick) return null;
  return el('p', { class: 'muted small quick-note' },
    vault.quick === 'prf' ? 'Fingerprint or face unlock is on for this device.' : 'One-tap unlock is on for this device.',
    el('button', { class: 'linkish', type: 'button', text: 'Turn off', onclick: turnOffQuick }),
  );
}

async function saveSecret(e) {
  e.preventDefault();
  if (!vault.key) return renderSecrets();
  const data = {
    name: $('#secretName').value.trim(),
    kind: $('#secretKind').value === 'variable' ? 'variable' : 'secret',
    value: $('#secretValue').value,
    note: $('#secretNote').value.trim(),
    folder: $('#secretFolder').value,
  };
  if (!data.name) return toast('Give it a name.');
  const body = await encrypt(vault.key, data);
  const id = vault.editing || undefined;
  await sync.save({ ...(id ? { id } : {}), type: 'secret', body });
  vault.editing = null;
  renderSecrets();
  toast(id ? 'Saved' : 'Added');
}

// Notes and journal days that show this secret as a chip ({{secret:<id>…}}).
export const notesUsing = (id) =>
  [...sync.list('note'), ...sync.list('journal')].filter((n) => n.body?.includes(`{{secret:${id}`));

function usedIn(id) {
  const notes = notesUsing(id);
  if (!notes.length) return null;
  return el('div', { class: 'secret-note secret-used' }, 'Used in ',
    ...notes.flatMap((n, i) => [i ? ', ' : null, el('a', { href: '#', text: n.type === 'journal' ? n.day : n.title?.trim() || 'Untitled',
      onclick: (e) => { e.preventDefault(); go(n.type === 'journal' ? 'journal' : 'notes', n.id); } })]));
}

async function deleteSecret(id, name) {
  const used = notesUsing(id).length;
  const also = used ? ` It is shown in ${used === 1 ? '1 note' : `${used} notes`}; there it will say "not in Secrets" (restoring it brings it back).` : '';
  if (!(await confirmDialog('Delete this?', `"${name}" will be deleted on all your devices. You can restore it from ⋯ → Trash for 30 days.${also}`))) return;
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
  await openNames();
  const folders = sync.list('folder').filter((f) => f.meta?.space === 'secrets');
  if (folders.some((f) => nameOf(f) === null)) {
    btn.disabled = false;
    btn.textContent = 'Change passphrase';
    return formError(form, 'Some folder names cannot be opened with the current passphrase, so the passphrase was not changed.');
  }
  const { key, body } = await createVault(p1);
  for (const it of items) {
    await sync.save({ id: it.id, type: 'secret', body: await encrypt(key, vault.plain.get(it.id).data) });
  }
  for (const f of folders) await sync.save({ id: f.id, type: 'folder', title: await sealName(nameOf(f) || 'Folder', key) });
  await sync.save({ id: VAULT_ID, type: 'vault', body });
  vault.key = key;
  vault.plain.clear();
  forgetNames();
  vault.changing = false;
  const hadQuick = vault.quick;
  if (hadQuick) {
    await forgetQuickUnlock();
    vault.quick = null;
  }
  renderSecrets();
  toast(hadQuick ? 'Passphrase changed. Quick unlock is off: turn it on again when you next unlock.' : 'Passphrase changed');
}

sync.addEventListener('vault-replaced', () => lockVault(true));
