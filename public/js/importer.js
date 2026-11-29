// Import dialog: reads exports from other apps and saves them as notes and journal entries.
import { parseFiles } from './import.js';
import { render } from './app.js';
import { sync } from './core.js';
import { foldersIn, pathLabel } from './tree.js';
import { $, dayDate, el, fill, noteTitle, plural, toast } from './ui.js';

const importState = { items: [], busy: false, lastInput: null };

$('#importBtn').addEventListener('click', () => {
  $('#menu').close();
  importState.items = [];
  importState.lastInput = null;
  $('#importSummary').hidden = true;
  $('#importGo').disabled = true;
  $('#importGo').textContent = 'Import';
  $('#importFiles').value = '';
  $('#importFolder').value = '';
  // Folder picking is not available in phone browsers.
  $('#importFolderLabel').hidden = /Android|iPhone|iPad/i.test(navigator.userAgent);
  $('#importDialog').showModal();
});

async function onImportPick(input) {
  const files = [...input.files];
  if (!files.length) return;
  importState.lastInput = input;
  const summary = $('#importSummary');
  summary.hidden = false;
  summary.textContent = `Reading ${files.length} file(s)…`;
  $('#importGo').disabled = true;
  try {
    const { items, report } = await parseFiles(files, { journal: $('#importJournal').checked, folders: $('#importFolders').checked });
    importState.items = items;
    const notes = items.filter((i) => i.type === 'note').length;
    const days = items.filter((i) => i.type === 'journal').length;
    const folderCount = new Set(items.filter((i) => i.folders?.length).map((i) => i.folders.join('/'))).size;
    const skipped = [];
    if (report.media) skipped.push(`${report.media} photo/attachment file(s)`);
    if (report.other) skipped.push(`${report.other} other file(s)`);
    fill(summary, 
      el('strong', { text: `Found ${notes} note(s)${folderCount ? ` in ${plural(folderCount, 'folder')}` : ''} and ${days} journal entr${days === 1 ? 'y' : 'ies'}.` }),
      skipped.length ? el('div', { class: 'muted', text: `Skipped ${skipped.join(' and ')}.` }) : null,
      report.errors.length ? el('div', { class: 'error', text: `${report.errors.length} file(s) could not be read:` }) : null,
      report.errors.length ? el('ul', {}, report.errors.slice(0, 20).map((m) => el('li', { text: m }))) : null,
      items.length
        ? el('ul', {},
            items.slice(0, 8).map((i) => el('li', { text: i.type === 'journal' ? `Journal ${i.day}` : [...(i.folders || []), i.title].join(' / ') })),
            items.length > 8 ? el('li', { text: `…and ${items.length - 8} more` }) : null)
        : null,
    );
    $('#importGo').disabled = !items.length;
  } catch (err) {
    summary.textContent = `Could not read the files: ${err.message}`;
  }
}

$('#importFiles').addEventListener('change', (e) => onImportPick(e.target));

$('#importFolder').addEventListener('change', (e) => onImportPick(e.target));

for (const id of ['#importJournal', '#importFolders']) {
  $(id).addEventListener('change', () => {
    if (importState.lastInput) onImportPick(importState.lastInput);
  });
}

// Turns a list of folder names into a parent id, creating folders as needed. A name that matches a note
// at the same level puts the rest under that note as sub-notes (Notion sub-pages, Obsidian folder notes,
// Logseq "a/b" pages). Under a note, a missing name becomes an empty note, since notes hold notes, not folders.
function folderResolver() {
  const cache = new Map();
  const same = (a, b) => noteTitle(a).toLowerCase() === b.toLowerCase();
  return async (names) => {
    let parent = '';
    let key = '';
    for (const name of names) {
      key += `\u0000${name.toLowerCase()}`;
      if (cache.has(key)) { parent = cache.get(key); continue; }
      const here = (i) => (i.parent || '') === parent;
      const found = foldersIn('notes').find((f) => here(f) && same(f, name))
        || sync.list('note').find((n) => here(n) && same(n, name));
      const type = sync.get(parent)?.type === 'note' ? 'note' : 'folder';
      parent = found ? found.id : (await sync.save({ type, title: name, body: '', parent, ...(type === 'folder' ? { meta: { space: 'notes' } } : {}) })).id;
      cache.set(key, parent);
    }
    return parent;
  };
}

$('#importGo').addEventListener('click', async () => {
  if (importState.busy || !importState.items.length) return;
  importState.busy = true;
  const btn = $('#importGo');
  btn.disabled = true;
  const keyOf = (path, title, body) => `${path.toLowerCase()}\u0000${title.toLowerCase()}\u0000${body}`;
  const seen = new Set(sync.list('note').map((n) => keyOf(pathLabel(n), noteTitle(n), n.body)));
  const placeOf = folderResolver();
  let added = 0;
  let same = 0;
  let merged = 0;
  let moved = 0;
  const total = importState.items.length;
  try {
    // Outer notes first, so a page exists before the sub-pages that go under it.
    const ordered = [...importState.items].sort((a, b) => (a.folders?.length || 0) - (b.folders?.length || 0));
    for (const [i, item] of ordered.entries()) {
      if (i % 10 === 0) btn.textContent = `Importing ${i + 1} of ${total}…`;
      if (item.type === 'journal') {
        const existing = sync.list('journal').filter((j) => j.day === item.day).sort((a, b) => a.createdAt - b.createdAt)[0];
        if (existing) {
          if (existing.body.includes(item.body.trim())) { same++; continue; }
          await sync.save({ id: existing.id, type: 'journal', day: item.day, body: `${existing.body.trimEnd()}\n\n---\n\n${item.body}` });
          merged++;
        } else {
          await sync.save({ type: 'journal', day: item.day, title: '', body: item.body, createdAt: dayDate(item.day).getTime() });
          added++;
        }
        continue;
      }
      const parent = await placeOf(item.folders || []);
      const key = keyOf(parent ? pathLabel({ id: '', type: 'note', parent }) : '', item.title, item.body);
      if (seen.has(key)) { same++; continue; } // already imported earlier
      seen.add(key);
      // Imported earlier without folders: move that note into its folder instead of adding a copy.
      const flat = parent && sync.list('note').find((n) => !n.parent && n.body === item.body && noteTitle(n).toLowerCase() === item.title.toLowerCase());
      if (flat) {
        await sync.save({ id: flat.id, type: 'note', parent });
        moved++;
        continue;
      }
      const fields = { type: 'note', title: item.title, body: item.body, parent };
      if (item.createdAt && item.createdAt < Date.now()) fields.createdAt = item.createdAt;
      await sync.save(fields);
      added++;
    }
    const parts = [`Imported ${added}`];
    if (moved) parts.push(`moved ${moved} existing note(s) into their folders`);
    if (merged) parts.push(`added ${merged} to existing journal days`);
    if (same) parts.push(`skipped ${same} already here`);
    toast(`${parts.join(', ')}.`);
    $('#importDialog').close();
    sync.sync();
    render();
  } catch (err) {
    toast(`Import stopped: ${err.message}`);
  } finally {
    importState.busy = false;
    btn.textContent = 'Import';
    btn.disabled = false;
  }
});
