// Secrets folders keep their names encrypted. The folder item's title is "enc:" + the name encrypted
// with the vault key (the same encryption as the secrets), so the server and the backups only see that
// a folder exists and where, never what it is called. Names are opened once after unlocking and kept
// in memory (until the vault locks); ui.js noteTitle() asks here for them.
import { decrypt, encrypt } from './vault.js';
import { sync, vault } from './core.js';
import { isSealed, titleHooks } from './ui.js';

const names = new Map(); // sealed title -> name, or null when it can't be opened with this key
const MAX = 500; // the server's title limit

titleHooks.sealed = (title) => {
  if (!vault.key) return 'Locked folder';
  const name = names.get(title);
  return name === undefined ? 'Folder' : name ?? 'Folder (saved with another passphrase)';
};

const sealedFolders = () => sync.list('folder').filter((f) => isSealed(f.title));

// The title to save for a Secrets folder called `name`. Very long names (over ~300 letters, fewer in
// Bangla) are shortened to fit.
export async function sealName(name, key = vault.key) {
  let chars = [...name.trim()];
  for (;;) {
    const plain = chars.join('');
    const title = `enc:${await encrypt(key, plain)}`;
    if (title.length <= MAX || chars.length < 2) {
      if (key === vault.key) names.set(title, plain);
      return title;
    }
    chars = chars.slice(0, Math.max(1, chars.length - 20));
  }
}

// The plain name of a folder (the name itself for folders of other pages).
export const nameOf = (f) => (isSealed(f.title) ? names.get(f.title) ?? null : f.title || '');

export const namesPending = () => !!vault.key && sealedFolders().some((f) => !names.has(f.title));

// Opens the names of all Secrets folders not opened yet.
export async function openNames() {
  if (!vault.key) return;
  for (const f of sealedFolders()) {
    if (names.has(f.title)) continue;
    try {
      const name = await decrypt(vault.key, f.title.slice(4));
      names.set(f.title, typeof name === 'string' ? name : null);
    } catch {
      names.set(f.title, null);
    }
  }
}

export const forgetNames = () => names.clear();
