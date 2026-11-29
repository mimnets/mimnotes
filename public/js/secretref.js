// Secrets inside notes. The note keeps only a reference, {{secret:<id>|label}}; the value stays
// encrypted in Secrets. In the note it shows as a locked chip: click it to unlock (fingerprint, one
// tap or the passphrase) and the value appears right there, with Copy and Hide.
import { decrypt, encrypt } from './vault.js';
import { sync, vault } from './core.js';
import { decryptAll, ensureUnlocked } from './secrets.js';
import { folderOptions, pathLabel } from './tree.js';
import { actionSheet, askName, copyValue, el, fill, icon, matches, toast } from './ui.js';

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
      el('span', { class: 'secret-ref-btn open' }, icon('key'), el('span', { class: 'secret-ref-name', text: data.name || label }),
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

// Lock button in the editor. With text selected: that text goes to Secrets (or links to the secret
// that already has the same value), and every copy of it in this note becomes the same chip. With
// nothing selected: pick a secret from the vault and put its chip at the cursor, so one secret can
// be shown in any number of places and notes, and all of them always show its current value.
// `getTa` gives the note's text box at that moment: the editor can be redrawn while a dialog is open.
export async function moveSelectionToSecrets(getTa, onChange) {
  let ta = getTa();
  if (!ta) return;
  const [from, to] = [ta.selectionStart, ta.selectionEnd];
  const value = ta.value.slice(from, to);
  if (SECRET_REF.test(value)) return toast('That is already in Secrets.');
  if (!(await ensureUnlocked())) return;
  const items = (await decryptAll()).map((it) => ({ it, d: vault.plain.get(it.id)?.data })).filter((x) => x.d);

  if (!value.trim()) {
    const pick = await pickSecret(items);
    ta = getTa();
    if (!pick || !ta) return;
    const at = Math.min(from, ta.value.length);
    ta.focus();
    ta.setRangeText(secretToken(pick.it.id, pick.d.name), at, at, 'end');
    onChange();
    return toast(`Linked "${pick.d.name}". It shows its value from Secrets, wherever you put it.`);
  }

  let id = null;
  let name = '';
  const same = items.find((x) => x.d.value === value);
  if (same) {
    const act = await actionSheet('This value is already in Secrets', `As "${same.d.name}"${pathLabel(same.it) ? ` in ${pathLabel(same.it)}` : ''}.`, [
      { value: 'link', label: `Link to "${same.d.name}"`, icon: 'link' },
      { value: 'new', label: 'Save as a new secret anyway', icon: 'plus' },
    ]);
    if (!act) return;
    if (act === 'link') { id = same.it.id; name = same.d.name; }
  }
  if (!id) {
    const where = folderOptions('', { space: 'secrets' });
    const got = await askName('Move to Secrets — name it', '', 'Move to Secrets', where, 'Secrets folder');
    if (!got || !vault.key) return;
    const data = { name: got.name, kind: 'secret', value, note: '', folder: sync.get(got.where)?.type === 'folder' ? got.where : '' };
    id = (await sync.save({ type: 'secret', body: await encrypt(vault.key, data) })).id;
    name = got.name;
  }
  ta = getTa();
  if (ta?.value.slice(from, to) !== value) return toast('Saved to Secrets, but the note changed meanwhile; the text was left as it was.');

  // The same text elsewhere in this note (not inside other chips) becomes the same chip too.
  const tok = secretToken(id, name);
  let others = 0;
  const swap = (text) => text.split(/(\{\{secret:[^}\n]*\}\})/).map((part, i) => {
    if (i % 2 || value.length < 4) return part;
    const n = part.split(value).length - 1;
    others += n;
    return n ? part.split(value).join(tok) : part;
  }).join('');
  const before = swap(ta.value.slice(0, from));
  const after = swap(ta.value.slice(to));
  ta.focus();
  ta.setRangeText(before + tok + after, 0, ta.value.length, 'start');
  ta.setSelectionRange(before.length + tok.length, before.length + tok.length);
  onChange();
  const where = others ? ` (and ${others} other place${others === 1 ? '' : 's'} in this note)` : '';
  toast(`${same && id === same.it.id ? `Linked to "${name}"` : 'Moved to Secrets'}${where}. The note now only holds a locked reference.`);
}

// Searchable list of the vault's secrets; resolves with the chosen { it, d } or null.
function pickSecret(items) {
  if (!items.length) { toast('Secrets is empty. Select a password or key in the note to move it there.'); return Promise.resolve(null); }
  return new Promise((resolve) => {
    let chosen = null;
    const d = el('dialog', { class: 'sheet wide-sheet' });
    const list = el('div', { class: 'move-list' });
    const filter = el('input', { type: 'search', autocomplete: 'off', placeholder: 'Find a secret', 'aria-label': 'Find a secret' });
    const sortedItems = [...items].sort((a, b) => a.d.name.localeCompare(b.d.name));
    const draw = () => {
      const q = filter.value.trim().toLowerCase();
      const shown = sortedItems.filter((x) => matches(q, x.d.name, x.d.note, pathLabel(x.it)));
      fill(list, ...shown.map((x) => el('button', { class: 'move-opt', type: 'button', onclick: () => { chosen = x; d.close(); } },
        icon('key'), el('span', { class: 'move-name', text: x.d.name }),
        el('span', { class: 'move-sub', text: [pathLabel(x.it), x.d.kind === 'variable' ? 'variable' : ''].filter(Boolean).join(' · ') }))),
      shown.length ? null : el('p', { class: 'muted small', text: 'Nothing matches.' }));
    };
    filter.addEventListener('input', draw);
    filter.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); list.querySelector('.move-opt')?.click(); } });
    d.append(el('form', { method: 'dialog' },
      el('h2', { text: 'Insert a secret' }),
      el('p', { class: 'muted small', text: 'The note shows it as a locked chip. The value stays in Secrets, so changing it there changes it everywhere it is shown.' }),
      el('label', { class: 'search' }, icon('search'), filter),
      list,
      el('div', { class: 'row end' }, el('button', { class: 'btn', value: 'cancel', text: 'Cancel' }))));
    document.body.append(d);
    d.addEventListener('close', () => { d.remove(); resolve(chosen); }, { once: true });
    draw();
    d.showModal();
    filter.focus();
  });
}
