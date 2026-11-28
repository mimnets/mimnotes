// Markdown to safe HTML, with [[wiki links]], YouTube players and link cards. Images are not shown.
import { Marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';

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

const marked = new Marked({ gfm: true, breaks: true, extensions: [wikilink] });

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

function stripFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  return m ? md.slice(m[0].length) : md;
}

export function renderMarkdown(md, container) {
  const html = DOMPurify.sanitize(marked.parse(stripFrontmatter(md || '')), {
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'iframe'],
  });
  container.innerHTML = html;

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
    const span = document.createElement('span');
    span.className = 'no-image';
    span.textContent = `Image not shown${img.alt ? `: ${img.alt}` : ''}`;
    img.replaceWith(span);
  });

  container.querySelectorAll('a[href]').forEach((a) => {
    if (a.classList.contains('wikilink')) return;
    const href = a.getAttribute('href');
    if (!/^https?:/i.test(href)) return;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  });

  // A paragraph holding only one link becomes a YouTube player or a link card.
  container.querySelectorAll('p').forEach((p) => {
    const nodes = [...p.childNodes].filter((n) => !(n.nodeType === 3 && !n.textContent.trim()) && n.nodeName !== 'BR');
    if (nodes.length !== 1 || nodes[0].nodeName !== 'A') return;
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
