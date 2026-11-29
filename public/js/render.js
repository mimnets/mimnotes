// Markdown to safe HTML, with [[wiki links]], YouTube players, link cards and files from the Files page
// (/api/files/<id>: pictures, videos, audio and file cards). Other images are not shown.
import { Marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';
import { sync } from './core.js';
import { thumbImage, thumbUrl } from './thumbs.js';
import { chipsInCode, copyWithSecrets, secretChip, secretRefExtension } from './secretref.js';
import { el, icon } from './ui.js';

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const wikilink = {
  name: 'wikilink',
  level: 'inline',
  start(src) {
    const i = src.indexOf('[[');
    if (i < 0) return undefined;
    return i > 0 && src[i - 1] === '!' ? i - 1 : i;
  },
  tokenizer(src) {
    const m = /^(!?)\[\[([^\]\n]+?)\]\]/.exec(src);
    if (!m) return undefined;
    const [target, alias] = m[2].split('|');
    return { type: 'wikilink', raw: m[0], embed: !!m[1], target: target.split('#')[0].trim(), label: (alias || target).trim() };
  },
  renderer(t) {
    if (t.embed && /\.(png|jpe?g|gif|webp|svg|bmp|heic|avif)$/i.test(t.target)) {
      return `<span class="no-image">Image not shown: ${escapeHtml(t.target)}</span>`;
    }
    return `<a href="#" class="wikilink" data-wikilink="${escapeHtml(t.target)}">${escapeHtml(t.label)}</a>`;
  },
};

// Made on first use: secretref.js is part of an import cycle, so it may not be loaded yet when this file is.
let marked;
const parser = () => (marked ||= new Marked({ gfm: true, breaks: true, extensions: [wikilink, secretRefExtension] }));

export function youtubeId(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
      if (m) id = m[1];
    }
  }
  if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
  const t = u.searchParams.get('t') || u.searchParams.get('start') || '';
  let start = 0;
  const hms = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (hms) start = (+hms[1] || 0) * 3600 + (+hms[2] || 0) * 60 + (+hms[3] || 0);
  return { id, start };
}

// Click-to-play: shows the thumbnail and only loads YouTube's player when tapped.
export function youtubePlayer(yt, title = '') {
  const wrap = document.createElement('div');
  wrap.className = 'yt';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'yt-thumb';
  btn.setAttribute('aria-label', title ? `Play video: ${title}` : 'Play video');
  const img = document.createElement('img');
  img.src = `https://i.ytimg.com/vi/${yt.id}/hqdefault.jpg`;
  img.alt = '';
  img.loading = 'lazy';
  const play = document.createElement('span');
  play.className = 'yt-play';
  play.setAttribute('aria-hidden', 'true');
  btn.append(img, play);
  btn.addEventListener('click', () => {
    const frame = document.createElement('iframe');
    const params = new URLSearchParams({ autoplay: '1', rel: '0' });
    if (yt.start) params.set('start', String(yt.start));
    frame.src = `https://www.youtube-nocookie.com/embed/${yt.id}?${params}`;
    frame.title = title || 'YouTube video';
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    btn.replaceWith(frame);
  });
  wrap.append(btn);
  return wrap;
}

export function linkCard(href, title = '', note = '') {
  const a = document.createElement('a');
  a.className = 'link-card';
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  let host = href;
  try { host = new URL(href).hostname.replace(/^www\./, ''); } catch { /* keep raw */ }
  const badge = document.createElement('span');
  badge.className = 'link-badge';
  badge.textContent = host.charAt(0).toUpperCase();
  badge.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'link-text';
  const t = document.createElement('span');
  t.className = 'link-title';
  t.textContent = title || href;
  const h = document.createElement('span');
  h.className = 'link-host';
  h.textContent = note ? `${host} · ${note}` : host;
  text.append(t, h);
  a.append(badge, text);
  return a;
}

// ---------- files in notes ----------
// In the text a file is a Markdown link to /api/files/<id>: ![name](…) shows it (picture, video, audio),
// [name](…) on its own line is a card, inside a sentence a plain link. The name shown is always the
// file's current name. Clicks on [data-file-id] are handled by the editor (attach.js: openFileFrom).

const FILE_RE = /^\/api\/files\/([A-Za-z0-9_-]{8,64})(?:[?#].*)?$/;
export const fileIdOf = (url) => FILE_RE.exec(url || '')?.[1] || null;
const fileHref = (id, dl = false) => `/api/files/${encodeURIComponent(id)}${dl ? '?dl=1' : ''}`;
const FILE_ICON = { pdf: 'pdf', audio: 'audio', video: 'video', image: 'image', other: 'file' };
const kb = (n = 0) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const viewable = (f) => f.meta?.view !== false;

// How a file opens from a note: shown in the viewer, played, opened in a tab, or downloaded.
export function fileAction(f) {
  const k = f.meta?.kind || 'other';
  if (!viewable(f)) return 'download';
  if (k === 'image' || k === 'video') return 'view';
  if (k === 'audio') return 'play';
  if (k === 'pdf') return 'open';
  return 'download';
}

// A link (or card) that opens the file the right way. The href works on its own too (new tab / download).
function fileLink(f, node) {
  const act = fileAction(f);
  node.href = fileHref(f.id, act === 'download');
  node.dataset.fileId = f.id;
  node.dataset.fileAct = act;
  if (act === 'download') node.setAttribute('download', f.title);
  else { node.target = '_blank'; node.rel = 'noopener'; }
  return node;
}

function missingFile(name) {
  const span = document.createElement('span');
  span.className = 'no-image';
  span.textContent = `File not found${name ? `: ${name}` : ''} (deleted, or not synced yet)`;
  return span;
}

function fileCard(f) {
  const k = f.meta?.kind || 'other';
  const act = fileAction(f);
  const a = fileLink(f, document.createElement('a'));
  a.className = `link-card file-card kind-${k}`;
  const badge = document.createElement('span');
  badge.className = 'link-badge';
  badge.append(icon(act === 'play' ? 'play-solid' : FILE_ICON[k] || 'file'));
  const text = document.createElement('span');
  text.className = 'link-text';
  const t = document.createElement('span');
  t.className = 'link-title';
  t.textContent = f.title;
  const h = document.createElement('span');
  h.className = 'link-host';
  h.textContent = `${kb(f.meta?.size)} · ${{ play: 'Play', view: k === 'video' ? 'Play' : 'Show', open: 'Open', download: 'Download' }[act]}`;
  text.append(t, h);
  a.append(badge, text);
  return a;
}

// ![name](/api/files/<id>): pictures and videos inline, everything else as a card.
function fileEmbed(f) {
  const k = f.meta?.kind || 'other';
  if (!viewable(f) || (k !== 'image' && k !== 'video')) return fileCard(f);
  const wrap = document.createElement('span');
  wrap.className = `note-media kind-${k}`;
  if (k === 'video') {
    const v = document.createElement('video');
    v.src = fileHref(f.id);
    v.controls = true;
    v.preload = 'metadata';
    v.poster = thumbUrl(f.id);
    v.playsInline = true;
    v.title = f.title;
    v.addEventListener('error', () => wrap.replaceWith(fileCard(f)), { once: true });
    wrap.append(v);
    return wrap;
  }
  const a = fileLink(f, document.createElement('a'));
  a.className = 'note-image';
  a.title = `${f.title} · open`;
  // The thumbnail (fast on mobile data); tapping opens the full picture in the viewer.
  a.append(thumbImage(f.id, f.title, () => wrap.replaceWith(fileCard(f))));
  wrap.append(a);
  return wrap;
}

const fileItem = (id) => (sync.get(id)?.type === 'file' ? sync.get(id) : null);

function stripFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  return m ? md.slice(m[0].length) : md;
}

export function renderMarkdown(md, container) {
  const html = DOMPurify.sanitize(parser().parse(stripFrontmatter(md || '')), {
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'iframe'],
  });
  container.innerHTML = html;

  // {{secret:…}} references: a locked chip that unlocks Secrets and shows the value in place.
  container.querySelectorAll('span.secret-ref').forEach((s) => s.replaceWith(secretChip(s.dataset.secretId, s.dataset.label)));

  // Code blocks: a Copy button that copies the code as written, with secrets filled in.
  container.querySelectorAll('pre').forEach((pre) => {
    const source = pre.textContent.replace(/\n$/, '');
    pre.classList.add('has-copy');
    pre.append(el('button', { class: 'icon-btn small code-copy', type: 'button', title: 'Copy', 'aria-label': 'Copy this code', onclick: () => copyWithSecrets(source) }, icon('copy')));
  });
  chipsInCode(container);

  // Task list checkboxes become read-only marks; any other input is dropped.
  container.querySelectorAll('input').forEach((input) => {
    if (input.type !== 'checkbox') return input.remove();
    const box = document.createElement('span');
    box.className = 'task' + (input.checked ? ' done' : '');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', input.checked ? 'Done' : 'To do');
    input.closest('li')?.classList.add('task-item');
    input.replaceWith(box);
  });

  container.querySelectorAll('img').forEach((img) => {
    const fid = fileIdOf(img.getAttribute('src'));
    if (fid) {
      const f = fileItem(fid);
      return img.replaceWith(f ? fileEmbed(f) : missingFile(img.alt));
    }
    const span = document.createElement('span');
    span.className = 'no-image';
    // A file still going up from this note (attach.js puts ![Uploading name…](uploading:…) there).
    span.textContent = /^Uploading .+…$/.test(img.alt) ? img.alt : `Image not shown${img.alt ? `: ${img.alt}` : ''}`;
    img.replaceWith(span);
  });

  // Links to files: a card when alone on a line, otherwise a plain link that opens the file.
  container.querySelectorAll('a[href]').forEach((a) => {
    const fid = fileIdOf(a.getAttribute('href'));
    if (!fid || a.closest('.note-media, .file-card')) return;
    const f = fileItem(fid);
    if (!f) return a.replaceWith(missingFile(a.textContent.trim()));
    const p = a.parentElement;
    const alone = p?.tagName === 'P' && [...p.childNodes].every((n) => n === a || n.nodeName === 'BR' || (n.nodeType === 3 && !n.textContent.trim()));
    if (alone) p.replaceWith(fileCard(f));
    else fileLink(f, a);
  });

  container.querySelectorAll('a[href]').forEach((a) => {
    if (a.classList.contains('wikilink') || a.dataset.fileId) return;
    const href = a.getAttribute('href');
    if (!/^https?:/i.test(href)) return;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  });

  // A paragraph holding only one link becomes a YouTube player or a link card.
  container.querySelectorAll('p').forEach((p) => {
    const nodes = [...p.childNodes].filter((n) => !(n.nodeType === 3 && !n.textContent.trim()) && n.nodeName !== 'BR');
    if (nodes.length !== 1 || nodes[0].nodeName !== 'A' || nodes[0].dataset.fileId) return;
    const a = nodes[0];
    const href = a.getAttribute('href') || '';
    if (!/^https?:/i.test(href)) return;
    const label = a.textContent.trim();
    const isBare = label === href || label === href.replace(/^https?:\/\//, '');
    const yt = youtubeId(href);
    if (yt) p.replaceWith(youtubePlayer(yt, isBare ? '' : label));
    else p.replaceWith(linkCard(href, isBare ? '' : label));
  });
}
