// Secrets inside notes. The note keeps only a reference, {{secret:<id>|label}}; the value stays
// encrypted in Secrets. In the note it shows as a locked chip: click it to unlock (fingerprint, one
// tap or the passphrase) and the value appears right there, with Copy and Hide.
import { decrypt, encrypt } from './vault.js';
import { sync, vault } from './core.js';
import { ensureUnlocked } from './secrets.js';
import { folderOptions } from './tree.js';
import { askName, copyValue, el, fill, icon, toast } from './ui.js';

export const SECRET_REF = /\{\{secret:([\w-]+)(?:\|([^}\n]*))?\}\}/;
const cleanLabel = (s) => s.replace(/[{}|\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
export const secretToken = (id, label) => `{{secret:${id}|${cleanLabel(label)}}}`;

// Marked inline extension: the reference becomes a placeholder span; render.js swaps in the chip.
export const secretRefExtension = {
  name: 'secretref',
  level: 'inline',
  start(src) { const i = src.indexOf('{{secret:'); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = new RegExp(`^${SECRET_REF.source}`).exec(src);
    if (!m) return undefined;
    return { type: 'secretref', raw: m[0], id: m[1], label: (m[2] || '').trim() };
  },
  renderer(t) {
    const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    return `<span class="secret-ref" data-secret-id="${esc(t.id)}" data-label="${esc(t.label)}"></span>`;
  },
};

// The live chip for one reference.
export function secretChip(id, label) {
  const chip = el('span', { class: 'secret-ref', 'data-secret-id': id });
  const name = label || 'Secret';
  const lockedView = () => fill(chip,
    el('button', { class: 'secret-ref-btn', type: 'button', title: 'Show (unlocks Secrets)', 'aria-label': `Show secret ${name}`, onclick: open },
      icon('lock'), el('span', { class: 'secret-ref-name', text: name }), el('span', { class: 'secret-ref-dots', text: '••••••' })));
  async function open() {
    if (!(await ensureUnlocked())) return;
    const item = sync.get(id);
    let data = null;
    if (item?.type === 'secret') { try { data = await decrypt(vault.key, item.body); } catch { /* other passphrase */ } }
    if (!data) {
      return fill(chip, el('span', { class: 'secret-ref-btn missing' }, icon('key'), el('span', { class: 'secret-ref-name', text: name }),
        el('span', { class: 'muted', text: item ? 'cannot be opened' : 'not in Secrets (deleted?)' })));
    }
    fill(chip,
      el('span', { class: 'secret-ref-btn open' }, icon('key'), el('span', { class: 'secret-ref-name', text: label || data.name }),
        el('span', { class: 'secret-ref-value', text: data.value })),
      el('button', { class: 'icon-btn small', type: 'button', title: 'Copy value', 'aria-label': `Copy ${name}`, onclick: () => copyValue(data.value) }, icon('copy')),
      el('button', { class: 'icon-btn small', type: 'button', title: 'Hide', 'aria-label': `Hide ${name}`, onclick: lockedView }, icon('lock')));
  }
  chip.hideValue = lockedView;
  lockedView();
  return chip;
}

// When Secrets lock (by hand or after 10 minutes), every shown value in the page is hidden again.
window.addEventListener('mimnotes:vault-locked', () => {
  document.querySelectorAll('.secret-ref').forEach((c) => c.hideValue?.());
});

// Editor: the selected text becomes a secret in the vault, and the note keeps only a reference.
// `getTa` gives the note's text box at that moment: the editor can be redrawn while the dialog is open.
export async function moveSelectionToSecrets(getTa, onChange) {
  let ta = getTa();
  if (!ta) return;
  const [from, to] = [ta.selectionStart, ta.selectionEnd];
  const value = ta.value.slice(from, to);
  if (!value.trim()) return toast('Select the secret text in the note first (a password, API key…).');
  if (SECRET_REF.test(value)) return toast('That is already in Secrets.');
  if (!(await ensureUnlocked())) return;
  const where = folderOptions('', { space: 'secrets' });
  const got = await askName('Move to Secrets — name it', '', 'Move to Secrets', where, 'Secrets folder');
  if (!got || !vault.key) return;
  const data = { name: got.name, kind: 'secret', value, note: '', folder: sync.get(got.where)?.type === 'folder' ? got.where : '' };
  const item = await sync.save({ type: 'secret', body: await encrypt(vault.key, data) });
  ta = getTa();
  if (ta?.value.slice(from, to) !== value) return toast('Saved to Secrets, but the note changed meanwhile; the text was left as it was.');
  ta.focus();
  ta.setRangeText(secretToken(item.id, got.name), from, to, 'end');
  onChange();
  toast('Moved to Secrets. The note now only holds a locked reference.');
}
