// Each page (Notes, Links, Files, Secrets) has its own folders (meta.space on the folder). Folders made
// before that were shared by all pages. This splits them, once, on whichever device runs first:
// 1. A shared folder becomes a folder of the page whose items it holds (notes first; else the page with
//    the most items; empty = notes). An empty-looking one waits while Secrets are locked, since it
//    may hold secrets the app can't see yet.
// 2. Items (and folders) sitting in a folder of another page move into a copy of that folder for their
//    own page: same name, same place, same order. The copy's id is the folder's id + "-links" (etc.),
//    so two devices doing this at the same time make the same copy, not two.
// Nothing is deleted. It runs again after every change, which also fixes items an old app version
// puts into a folder of another page; when nothing needs doing it changes nothing.
import { encrypt } from './vault.js';
import { nameOf, openNames, sealName } from './sealed.js';
import { render } from './app.js';
import { state, sync, vault } from './core.js';
import { renderNotesList } from './notes.js';
import { folderSpace, rawParent, SPACES, spaceOf } from './tree.js';
import { isSealed, toast } from './ui.js';

const hasSpace = (f) => SPACES.includes(f?.meta?.space);
const SUFFIX = /-(notes|links|files|secrets)$/;

let timer = null;
let running = false;
let again = false;
let split = 0;
let saves = 0; // changes made by this run: the open page is drawn again after it

export function separateFolders() {
  clearTimeout(timer);
  timer = setTimeout(run, 800);
}

async function run() {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      await pass();
    } while (again);
    // Show the new folders (local saves don't redraw the page). Notes: only the list, not the open note.
    // Not while something is typed into the page (a new secret or link): that would clear it.
    // The item lists still update; the folder pickers catch up on the next visit to the page.
    const typing = [...document.querySelectorAll('#detail input:not([type=search]):not([type=file]), #detail textarea')].some((x) => x.value.trim());
    if (saves) {
      if (state.route.tab === 'notes') renderNotesList();
      else if (state.route.tab !== 'journal' && !typing) render();
    }
    if (split) toast(`Each page now has its own folders. Folders that held links, files or secrets as well were copied to those pages (${split} cop${split === 1 ? 'y' : 'ies'}).`);
  } catch (err) {
    console.warn('Separating folders failed', err);
  } finally {
    split = 0;
    saves = 0;
    running = false;
  }
}

// Notes, links, files and (when unlocked) secrets, with the folder each one sits in directly.
function placedItems() {
  const out = [...sync.list('note'), ...sync.list('link'), ...sync.list('file')];
  if (vault.key) for (const s of sync.list('secret')) if (vault.plain.get(s.id)?.data) out.push(s);
  return out;
}

async function pass() {
  const folders = sync.list('folder');
  if (!folders.length) return;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const secrets = sync.list('secret');
  const secretsKnown = secrets.every((s) => vault.key && vault.plain.has(s.id));
  const items = placedItems();

  // 1. Decide the page of each shared folder from what is inside it (and in its sub-folders).
  const legacy = folders.filter((f) => !hasSpace(f));
  if (legacy.length) {
    const inside = new Map(); // folder id -> Map(space -> count)
    const add = (fid, space) => {
      const seen = new Set();
      for (let cur = byId.get(fid); cur && !seen.has(cur.id); cur = byId.get(cur.parent || '')) {
        seen.add(cur.id);
        const m = inside.get(cur.id) || inside.set(cur.id, new Map()).get(cur.id);
        m.set(space, (m.get(space) || 0) + 1);
      }
    };
    for (const it of items) {
      // A sub-note counts for the folder of the note it sits under.
      let p = sync.get(rawParent(it));
      const seen = new Set([it.id]);
      while (p && p.type === 'note' && it.type === 'note' && !seen.has(p.id)) { seen.add(p.id); p = sync.get(p.parent); }
      if (p?.type === 'folder') add(p.id, spaceOf(it));
    }
    for (const f of legacy) {
      const m = inside.get(f.id);
      const space = !m ? (secretsKnown ? 'notes' : null) : m.has('notes') ? 'notes' : [...m].sort((a, b) => b[1] - a[1])[0][0];
      if (space) { await sync.save({ id: f.id, type: 'folder', meta: { ...(f.meta || {}), space } }); saves++; }
    }
  }

  // 2. Move whatever sits in a folder of another page into that folder's copy for its own page.
  const movers = [...items, ...sync.list('folder').filter(hasSpace)];
  for (const x of movers) {
    const p = sync.get(rawParent(x));
    if (p?.type !== 'folder' || !hasSpace(p)) continue;
    const space = spaceOf(x);
    if (folderSpace(p) === space) continue;
    if (space === 'secrets' && !vault.key) continue; // its copy's name must be encrypted: wait for unlock
    const dest = await twin(p, space, new Set());
    if (x.type === 'secret') {
      const data = vault.plain.get(x.id)?.data;
      if (!vault.key || !data) continue;
      const next = { ...data, folder: dest };
      const saved = await sync.save({ id: x.id, type: 'secret', body: await encrypt(vault.key, next) });
      saves++;
      vault.plain.set(x.id, { sig: `${saved.version}:${saved.updatedAt}:${saved.body.length}`, data: next }); // same sig as decryptAll
    } else {
      await sync.save({ id: x.id, type: x.type, parent: dest });
      saves++;
    }
  }

  // 3. Secrets folders with a plain name (made before names were encrypted): encrypt it.
  if (vault.key) {
    await openNames();
    for (const f of sync.list('folder')) {
      if (!hasSpace(f) || folderSpace(f) !== 'secrets' || isSealed(f.title)) continue;
      await sync.save({ id: f.id, type: 'folder', title: await sealName(f.title || 'Folder') });
      saves++;
    }
  }
}

// The folder for `space` standing in for folder `f`: made (with its parents) if needed.
async function twin(f, space, seen) {
  const base = f.id.replace(SUFFIX, '');
  const id = `${base.slice(0, 55)}-${space}`;
  for (const c of [base, id]) {
    const g = sync.get(c);
    if (g?.type === 'folder' && hasSpace(g) && folderSpace(g) === space) return c;
  }
  seen.add(f.id);
  const up = sync.get(f.parent || '');
  let parent = '';
  if (up?.type === 'folder' && hasSpace(up) && !seen.has(up.id)) parent = folderSpace(up) === space ? up.id : await twin(up, space, seen);
  const order = Number.isFinite(f.meta?.order) ? { order: f.meta.order } : {};
  const plain = isSealed(f.title) ? nameOf(f) || 'Folder' : f.title;
  const title = space === 'secrets' ? await sealName(plain) : plain;
  await sync.save({ id, type: 'folder', title, parent, meta: { space, ...order } });
  split++;
  return id;
}
