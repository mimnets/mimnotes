// Links page: add with preview, tags, filters, edit and delete.
import { linkCard, youtubeId, youtubePlayer } from './render.js';
import { api } from './sync.js';
import { cleanTag, suggestTags } from './tags.js';
import { searchBox } from './app.js';
import { state, sync } from './core.js';
import { folderFilter, moveItem, newFolder } from './folders.js';
import { folderOptions, inFolder, liveFilter, pathLabel, pathOrNone } from './tree.js';
import { dataTable, shortDate, sorted, viewBar, viewOf } from './views.js';
import { $, ago, confirmDialog, el, fill, icon, listHeader, matches, normalizeUrl, toast } from './ui.js';

const linkPrev = { url: '', data: null, timer: null, token: 0, tried: new Set(), queue: [], running: 0 };

// Preview images are loaded through the server (see /api/img), never straight from the site.
const proxied = (src) => `/api/img?url=${encodeURIComponent(src)}`;

const hostName = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
};

async function fetchPreview(url) {
  if (!navigator.onLine) return null;
  try {
    const { data } = await api.preview(url);
    return data && (data.title || data.description || data.image) ? data : null;
  } catch {
    return null;
  }
}

const metaOf = (p) => (p ? { description: p.description || '', image: p.image || '', site: p.site || '' } : undefined);

// Big card with picture, site, title and description (Open Graph style).
function richCard(url, title, meta, note, clickable = true) {
  const card = el(clickable ? 'a' : 'div', {
    class: 'link-rich',
    ...(clickable ? { href: url, target: '_blank', rel: 'noopener noreferrer' } : {}),
  });
  if (meta?.image) {
    const img = el('img', { class: 'link-image', src: proxied(meta.image), alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.remove(), { once: true });
    card.append(img);
  }
  card.append(
    el('div', { class: 'link-body' },
      el('span', { class: 'link-site', text: meta?.site || hostName(url) }),
      el('span', { class: 'link-title', text: title || url }),
      meta?.description ? el('span', { class: 'link-desc', text: meta.description }) : null,
      note ? el('span', { class: 'link-note', text: note }) : null,
    ),
  );
  return card;
}

// [tag, count] for every tag in use, most used first.
function tagCounts() {
  const m = new Map();
  for (const l of sync.list('link')) for (const t of l.meta?.tags || []) m.set(t, (m.get(t) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Tag picker: chosen tags as chips (tap to remove), a box to type new ones (Enter or comma),
// and suggestions made from the link to tap. context() returns { url, title, description, site }.
function tagEditor(initial, context) {
  const tags = [...initial];
  const chosen = el('div', { class: 'tag-chosen' });
  const input = el('input', { type: 'text', class: 'tag-input', placeholder: tags.length ? 'Add tag' : 'Tags: type and press Enter', 'aria-label': 'Add a tag', maxlength: 40, autocomplete: 'off', spellcheck: false });
  const sugg = el('div', { class: 'tag-suggest' });
  const add = (t) => {
    const tag = cleanTag(t);
    if (tag && !tags.includes(tag) && tags.length < 20) tags.push(tag);
    draw();
  };
  // The chips are swapped in front of the box; the box itself never moves, because taking it out
  // of the page (even for a moment) blurs it, and blur turns what was typed into a tag.
  chosen.append(input);
  const draw = () => {
    for (const b of [...chosen.querySelectorAll('.tag')]) b.remove();
    for (const t of tags) {
      input.before(el('button', {
        type: 'button', class: 'tag on', title: 'Remove tag', 'aria-label': `Remove tag ${t}`,
        onclick: () => { tags.splice(tags.indexOf(t), 1); draw(); input.focus(); },
      }, `#${t}`, el('span', { class: 'tag-x', 'aria-hidden': 'true', text: '×' })));
    }
    input.placeholder = tags.length ? 'Add tag' : 'Tags: type and press Enter';
    suggest();
  };
  const suggest = () => {
    const known = tagCounts().map(([t]) => t);
    const typed = cleanTag(input.value);
    const list = typed
      ? known.filter((t) => t.startsWith(typed) && !tags.includes(t)).slice(0, 8)
      : suggestTags(context(), known).filter((t) => !tags.includes(t));
    fill(sugg, ...(list.length
      ? [el('span', { class: 'muted small', text: typed ? 'Used before:' : 'Suggested:' }),
         ...list.map((t) => el('button', { type: 'button', class: 'tag', onclick: () => { input.value = ''; add(t); input.focus(); } }, `+ ${t}`))]
      : []));
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault(); // never submit the form from here
      if (input.value.trim()) { const v = input.value; input.value = ''; add(v); }
    } else if (e.key === 'Backspace' && !input.value && tags.length) {
      tags.pop();
      draw();
    }
  });
  input.addEventListener('input', suggest);
  const node = el('div', { class: 'tag-editor' }, chosen, sugg);
  // Leaving the tag area keeps what was typed; a click on a suggestion or a chip inside it does not.
  input.addEventListener('blur', (e) => {
    if (node.contains(e.relatedTarget)) return;
    if (input.value.trim()) { const v = input.value; input.value = ''; add(v); }
  });
  draw();
  return {
    node,
    get: () => { if (input.value.trim()) { add(input.value); input.value = ''; } return [...tags]; },
    refresh: draw,
  };
}

function tagChips(l) {
  const tags = l.meta?.tags || [];
  if (!tags.length) return null;
  return el('div', { class: 'link-tags' }, tags.map((t) => el('button', {
    type: 'button', class: `tag${state.linkTag === t ? ' on' : ''}`, title: `Show links tagged ${t}`,
    onclick: () => { state.linkTag = state.linkTag === t ? '' : t; renderLinks(); },
  }, `#${t}`)));
}

const hasPreview = (l) => !!(l.meta && (l.meta.image || l.meta.description || l.meta.site));

// Tags in use, most used first: tap one to show only those links.
function tagBar() {
  const all = tagCounts();
  if (!all.length) return null;
  return el('div', { class: 'tag-bar', role: 'group', 'aria-label': 'Filter by tag' },
    icon('tag'),
    el('button', { type: 'button', class: `tag${state.linkTag ? '' : ' on'}`, text: 'All tags', 'aria-pressed': String(!state.linkTag), onclick: () => { state.linkTag = ''; renderLinks(); } }),
    all.slice(0, 30).map(([t, n]) => el('button', {
      type: 'button', class: `tag${state.linkTag === t ? ' on' : ''}`, 'aria-pressed': String(state.linkTag === t),
      onclick: () => { state.linkTag = state.linkTag === t ? '' : t; renderLinks(); },
    }, `#${t}`, el('span', { class: 'tag-n', text: String(n) }))));
}

export function renderLinks() {
  state.editor = null;
  state.linkFolder = liveFilter(state.linkFolder, 'links');
  if (state.linkTag && !tagCounts().some(([t]) => t === state.linkTag)) state.linkTag = '';
  linkPrev.tagEd = tagEditor([], () => ({
    url: normalizeUrl($('#linkUrl')?.value) || '',
    title: $('#linkTitle')?.value || linkPrev.data?.title || '',
    description: linkPrev.data?.description || '',
    site: linkPrev.data?.site || '',
  }));
  const addTo = state.linkFolder === 'all' ? '' : state.linkFolder;
  linkPrev.url = '';
  linkPrev.data = null;
  const urlInput = el('input', {
    id: 'linkUrl',
    type: 'text',
    inputmode: 'url',
    placeholder: 'Paste a link: GitHub, YouTube, X, any website…',
    required: true,
    autocomplete: 'off',
    oninput: () => schedulePreview(),
    onpaste: () => schedulePreview(50),
  });
  const form = el('form', { class: 'add-link', id: 'addLinkForm', onsubmit: addLink },
    el('label', { for: 'linkUrl', class: 'sr-only', text: 'Link URL' }),
    urlInput,
    el('div', { id: 'linkPreview', class: 'link-preview', hidden: true }),
    el('div', { class: 'add-link-more' },
      el('input', { id: 'linkTitle', type: 'text', placeholder: 'Title (filled in automatically)', maxlength: 300, 'aria-label': 'Title' }),
      el('input', { id: 'linkNote', type: 'text', placeholder: 'Note (optional)', maxlength: 1000, 'aria-label': 'Note' }),
      el('label', { class: 'folder-pick' }, icon('folder'), el('span', { class: 'sr-only', text: 'Folder' }),
        el('select', { id: 'linkFolderPick', 'aria-label': 'Folder' }, folderOptions(addTo, { space: 'links' }))),
      linkPrev.tagEd.node,
    ),
    el('button', { class: 'btn primary', type: 'submit' }, icon('plus'), 'Add link'),
  );
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Filter links' },
    ['all', 'youtube', 'web'].map((f) =>
      el('button', {
        type: 'button',
        class: `chip${state.linkFilter === f ? ' on' : ''}`,
        'aria-pressed': String(state.linkFilter === f),
        text: { all: 'All', youtube: 'YouTube', web: 'Websites' }[f],
        onclick: () => {
          state.linkFilter = f;
          renderLinks();
        },
      }),
    ),
  );
  fill($('#detail'), 
    el('div', { class: 'links-page' },
      listHeader('Links'),
      form,
      el('div', { class: 'links-tools' }, chips, folderFilter(state.linkFolder, (v) => { state.linkFolder = v; renderLinks(); }, 'links'), searchBox('links', 'Search links'), el('div', { id: 'viewSlot' })),
      tagBar(),
      el('div', { id: 'linkItems', class: 'link-grid' }),
    ),
  );
  renderLinkItems();
}

function schedulePreview(delay = 500) {
  clearTimeout(linkPrev.timer);
  linkPrev.timer = setTimeout(async () => {
    const box = $('#linkPreview');
    if (!box) return;
    const url = normalizeUrl($('#linkUrl').value);
    if (!url || !/\.[a-z]{2,}|localhost|\d+\.\d+/i.test(new URL(url).hostname)) {
      box.hidden = true;
      linkPrev.url = '';
      linkPrev.data = null;
      $('#linkTitle').placeholder = 'Title (filled in automatically)';
      return;
    }
    if (url === linkPrev.url) return;
    const token = ++linkPrev.token;
    linkPrev.url = url;
    linkPrev.data = null;
    box.hidden = false;
    fill(box, el('span', { class: 'muted small', text: 'Getting preview…' }));
    const data = await fetchPreview(url);
    if (token !== linkPrev.token || !$('#linkPreview')) return;
    linkPrev.data = data;
    if (!data) {
      fill(box, el('span', { class: 'muted small', text: 'No preview for this link. You can still add it.' }));
      return;
    }
    $('#linkTitle').placeholder = data.title || 'Title (optional)';
    linkPrev.tagEd?.refresh();
    const yt = youtubeId(url);
    fill(box, yt
      ? richCard(url, data.title, { ...metaOf(data), image: `https://i.ytimg.com/vi/${yt.id}/hqdefault.jpg` }, '', false)
      : richCard(url, data.title, metaOf(data), '', false));
  }, delay);
}

const siteOf = (l) => l.meta?.site || (() => { try { return new URL(l.url).hostname.replace(/^www\./, ''); } catch { return l.url; } })();

// Cards (grid), one line each (list) or a table; and the order (views.js).
const LINK_VIEWS = {
  views: [['grid', 'Cards', 'grid'], ['list', 'List', 'list'], ['table', 'Table', 'table']],
  sorts: {
    date: { label: 'Added', desc: 'newest first', asc: 'oldest first', first: 'desc', get: (l) => l.createdAt },
    name: { label: 'Title', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (l) => l.title || l.url },
    site: { label: 'Site', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: siteOf },
    folder: { label: 'Folder', asc: 'A–Z', desc: 'Z–A', first: 'asc', get: (l) => pathLabel(l) },
  },
  view: 'grid',
  sort: 'date',
};

export function renderLinkItems() {
  const box = $('#linkItems');
  if (!box) return;
  const { view } = viewOf('links', LINK_VIEWS);
  fill($('#viewSlot'), viewBar('links', LINK_VIEWS, renderLinkItems));
  box.className = { grid: 'link-grid', list: 'link-rows', table: 'link-table' }[view];
  const q = state.query.links.trim().toLowerCase();
  const links = sorted(sync
    .list('link')
    .filter((l) => {
      const yt = !!youtubeId(l.url);
      if (state.linkFilter === 'youtube' && !yt) return false;
      if (state.linkFilter === 'web' && yt) return false;
      if (state.linkFolder !== 'all' && !inFolder(l, state.linkFolder)) return false;
      if (state.linkTag && !(l.meta?.tags || []).includes(state.linkTag)) return false;
      return matches(q, l.title, l.url, l.body, l.meta?.description, l.meta?.site, (l.meta?.tags || []).map((t) => `#${t}`).join(' '));
    }), 'links', LINK_VIEWS);

  if (!links.length) {
    fill(box, el('p', { class: 'empty', text: q || state.linkFilter !== 'all' || state.linkTag || state.linkFolder !== 'all' ? 'No links match.' : 'No links yet. Paste one above.' }));
    return;
  }
  const buttons = (l) => [
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Move link to a folder', title: 'Move to a folder', onclick: () => moveItem(l.id) }, icon('move')),
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Edit link', title: 'Edit', onclick: () => editLink(l.id) }, icon('edit')),
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Delete link', title: 'Delete', onclick: () => deleteLink(l.id) }, icon('trash')),
  ];
  const titleLink = (l) => el('a', { class: 'link-title', href: l.url, target: '_blank', rel: 'noopener noreferrer', text: l.title || l.url });
  const tagsText = (l) => (l.meta?.tags || []).map((t) => `#${t}`).join(' ');
  if (view === 'table') {
    fill(box, dataTable('links', LINK_VIEWS, links, [
      { key: 'name', label: 'Title', cls: 'col-name', cell: (l) => el('span', { class: 'cell-name' }, el('span', { class: 'link-badge small', 'aria-hidden': 'true', text: youtubeId(l.url) ? '▶' : siteOf(l).charAt(0).toUpperCase() }), titleLink(l)) },
      { key: 'site', label: 'Site', cls: 'col-opt', cell: siteOf },
      { key: null, label: 'Tags', cls: 'col-opt', cell: tagsText },
      { key: 'folder', label: 'Folder', cls: 'col-opt', cell: (l) => pathLabel(l) || '—' },
      { key: 'date', label: 'Added', cls: 'col-date', cell: (l) => shortDate(l.createdAt) },
    ], renderLinkItems, { actions: (l) => el('span', { class: 'row-btns' }, buttons(l)) }));
    backfillPreviews(links);
    return;
  }
  if (view === 'list') {
    fill(box, ...links.map((l) => el('div', { class: 'link-row' },
      el('span', { class: 'link-badge', 'aria-hidden': 'true', text: youtubeId(l.url) ? '▶' : siteOf(l).charAt(0).toUpperCase() }),
      el('div', { class: 'link-row-main' },
        titleLink(l),
        el('span', { class: 'muted small' }, [siteOf(l), ago(l.createdAt)].join(' · '), pathOrNone(l), tagsText(l) ? ` · ${tagsText(l)}` : '')),
      el('div', { class: 'row-btns' }, buttons(l)))));
    backfillPreviews(links);
    return;
  }
  fill(box,
    ...links.map((l) => {
      const yt = youtubeId(l.url);
      const actions = el('div', { class: 'link-actions' },
        el('span', { class: 'muted small' }, ago(l.createdAt), pathOrNone(l)),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Move link to a folder', title: 'Move to a folder', onclick: () => moveItem(l.id) }, icon('move')),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Edit link', title: 'Edit', onclick: () => editLink(l.id) }, icon('edit')),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Delete link', title: 'Delete', onclick: () => deleteLink(l.id) }, icon('trash')),
      );
      if (yt) {
        return el('article', { class: 'link-item video' },
          youtubePlayer(yt, l.title),
          el('div', { class: 'link-info' },
            el('span', { class: 'link-site', text: l.meta?.site || 'YouTube' }),
            el('a', { class: 'link-title', href: l.url, target: '_blank', rel: 'noopener noreferrer', text: l.title || 'YouTube video' }),
            l.body ? el('p', { class: 'link-note', text: l.body }) : null,
            tagChips(l),
            actions,
          ),
        );
      }
      if (l.meta?.image || l.meta?.description) {
        return el('article', { class: 'link-item rich' }, richCard(l.url, l.title, l.meta, l.body), tagChips(l), actions);
      }
      return el('article', { class: 'link-item' }, linkCard(l.url, l.title, l.body), tagChips(l), actions);
    }),
  );
  backfillPreviews(links);
}

// Links saved before previews existed (or saved offline) get their preview once, in the background.
function backfillPreviews(links) {
  if (!navigator.onLine) return;
  for (const l of links) {
    if (hasPreview(l) || linkPrev.tried.has(l.id)) continue;
    linkPrev.tried.add(l.id);
    linkPrev.queue.push(l.id);
  }
  const next = async () => {
    if (linkPrev.running >= 2 || !linkPrev.queue.length) return;
    linkPrev.running++;
    const id = linkPrev.queue.shift();
    try {
      const l = sync.get(id);
      const data = l && !hasPreview(l) ? await fetchPreview(l.url) : null;
      const now = sync.get(id);
      if (data && now && !hasPreview(now)) {
        await sync.save({ id, type: 'link', url: now.url, body: now.body, title: now.title || data.title || '', meta: { ...metaOf(data), tags: now.meta?.tags } });
        if (state.route.tab === 'links') renderLinkItems();
      }
    } finally {
      linkPrev.running--;
      next();
    }
  };
  next();
  next();
}

async function addLink(e) {
  e.preventDefault();
  const urlInput = $('#linkUrl');
  const url = normalizeUrl(urlInput.value);
  if (!url) {
    toast('That does not look like a web link.');
    urlInput.focus();
    return;
  }
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.lastChild.textContent = 'Adding…';
  try {
    clearTimeout(linkPrev.timer);
    const data = linkPrev.url === url && linkPrev.data ? linkPrev.data : await fetchPreview(url);
    const title = $('#linkTitle').value.trim() || data?.title || '';
    const tags = linkPrev.tagEd?.get() || [];
    await sync.save({ type: 'link', url, title, body: $('#linkNote').value.trim(), meta: { ...metaOf(data), tags }, parent: $('#linkFolderPick').value });
    state.linkFilter = 'all';
    renderLinks();
    toast('Link added');
  } finally {
    btn.disabled = false;
  }
}

function editLink(id) {
  const l = sync.get(id);
  if (!l) return;
  const d = $('#linkDialog');
  $('#editUrl').value = l.url;
  $('#editTitle').value = l.title;
  $('#editNote').value = l.body;
  $('#editRefresh').checked = !hasPreview(l);
  const tagEd = tagEditor(l.meta?.tags || [], () => ({ url: $('#editUrl').value, title: $('#editTitle').value, description: l.meta?.description, site: l.meta?.site }));
  fill($('#editTagsBox'), tagEd.node);
  const inFolder = sync.get(l.parent)?.type === 'folder' ? l.parent : '';
  fill($('#editFolder'), folderOptions(inFolder, { space: 'links' }));
  d.returnValue = '';
  d.showModal();
  d.addEventListener('close', async () => {
    if (d.returnValue !== 'save') return;
    const url = normalizeUrl($('#editUrl').value);
    if (!url) return toast('That does not look like a web link.');
    let title = $('#editTitle').value.trim();
    const tags = tagEd.get();
    let meta = l.meta ? { ...l.meta } : undefined;
    if (url !== l.url || $('#editRefresh').checked) {
      const data = await fetchPreview(url);
      if (data) {
        meta = metaOf(data);
        if (!title || url !== l.url) title = title && url === l.url ? title : data.title || title;
      } else if (url !== l.url) {
        meta = undefined;
      }
    }
    const parent = $('#editFolder').value;
    await sync.save({ id, type: 'link', url, title, body: $('#editNote').value.trim(), meta: { ...meta, tags }, parent });
    renderLinkItems();
  }, { once: true });
}

// New folder from the edit dialog: created where the list points now, then picked.
$('#editNewFolder').addEventListener('click', async () => {
  const sel = $('#editFolder');
  const f = await newFolder(sel.value, 'links');
  if (f) fill(sel, folderOptions(f.id, { space: 'links' }));
  sel.focus();
});

async function deleteLink(id) {
  const l = sync.get(id);
  if (!l) return;
  if (!(await confirmDialog('Delete link?', `${l.title || l.url} You can restore it from ⋯ Settings → Tools → Trash for 30 days.`))) return;
  await sync.remove(id);
  renderLinkItems();
  toast('Link deleted');
}
