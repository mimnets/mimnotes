// Import notes from other apps. Everything is read in the browser; nothing is uploaded until you confirm.
// Supports: Markdown/text files and folders (Obsidian, Logseq, Bear, Joplin, Typora, iA Writer, …),
// .zip exports (Notion, Obsidian, Bear, Google Takeout, …), Evernote .enex,
// Google Keep (Takeout .json), Simplenote (notes.json) and .html pages.

const SKIP_DIRS = /(^|\/)(\.obsidian|\.trash|\.git|\.github|node_modules|__MACOSX|logseq\/bak|logseq\/\.recycle|\.foam|\.vscode)(\/|$)/i;
const SKIP_FILES = /(^|\/)\.[^/]*$|(^|\/)(desktop\.ini|thumbs\.db)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|heic|avif|tiff?|ico|pdf|mp4|mov|mp3|m4a|wav|webm)$/i;
const MAX_BODY = 1_900_000;

const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function validDay(y, m, d) {
  const dt = new Date(Number(y), Number(m) - 1, Number(d), 12);
  return dt.getFullYear() === Number(y) && dt.getMonth() === Number(m) - 1 ? isoDay(dt) : null;
}

// 2026-11-28, 2026_11_28 (Logseq), 2026.11.28, 20261128
function dayFromName(name) {
  const m = name.match(/^(\d{4})[-_. ]?(\d{2})[-_. ]?(\d{2})$/);
  return m ? validDay(m[1], m[2], m[3]) : null;
}

function baseName(path) {
  const file = path.split('/').pop();
  return file.replace(/\.[^.]+$/, '');
}

function cleanTitle(name) {
  let t = name;
  try { t = decodeURIComponent(t); } catch { /* keep as is */ }
  return t
    .replace(/\s[0-9a-f]{32}$/i, '') // Notion page id
    .replace(/___/g, '/') // Logseq namespace separator
    .replace(/%2F/gi, '/')
    .trim()
    .slice(0, 300) || 'Untitled';
}

const clip = (s) => (s.length > MAX_BODY ? `${s.slice(0, MAX_BODY)}\n\n…(cut: note was too long)` : s);

// ---------- zip reader (stored + deflate) ----------

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZip(buffer) {
  const data = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid zip file');
  const count = view.getUint16(eocd + 10, true);
  let ptr = view.getUint32(eocd + 16, true);
  const utf8 = new TextDecoder();
  const files = [];
  for (let n = 0; n < count; n++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = utf8.decode(data.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/\\/g, '/'); // Windows zips use backslashes
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    files.push({
      path: name,
      read: async () => {
        const lnName = view.getUint16(localOffset + 26, true);
        const lnExtra = view.getUint16(localOffset + 28, true);
        const start = localOffset + 30 + lnName + lnExtra;
        const raw = data.subarray(start, start + compSize);
        if (method === 0) return raw;
        if (method === 8) return inflateRaw(raw);
        throw new Error(`Unsupported zip compression in ${name}`);
      },
    });
  }
  return files;
}

// ---------- HTML to Markdown (Evernote, Keep, Notion HTML, saved pages) ----------

function htmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: scripts never run
  doc.querySelectorAll('script, style, head, noscript, iframe, object, svg').forEach((n) => n.remove());
  return walk(doc.body || doc.documentElement).replace(/\n{3,}/g, '\n\n').trim();
}

function walk(node, ctx = { list: [] }) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out += child.textContent.replace(/\s+/g, ' ');
      continue;
    }
    if (child.nodeType !== 1) continue;
    const tag = child.tagName.toLowerCase();
    const inner = () => walk(child, ctx);
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
        out += `\n\n${'#'.repeat(Number(tag[1]))} ${inner().trim()}\n\n`; break;
      case 'p': case 'div': case 'section': case 'article': case 'header': case 'footer':
        out += `\n${inner().trim()}\n`; break;
      case 'br': out += '\n'; break;
      case 'hr': out += '\n\n---\n\n'; break;
      case 'strong': case 'b': { const t = inner().trim(); out += t ? `**${t}**` : ''; break; }
      case 'em': case 'i': { const t = inner().trim(); out += t ? `_${t}_` : ''; break; }
      case 's': case 'del': case 'strike': { const t = inner().trim(); out += t ? `~~${t}~~` : ''; break; }
      case 'code': out += child.closest('pre') ? child.textContent : `\`${child.textContent}\``; break;
      case 'pre': out += `\n\n\`\`\`\n${child.textContent.replace(/\n$/, '')}\n\`\`\`\n\n`; break;
      case 'blockquote': out += `\n\n${inner().trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`; break;
      case 'a': {
        const href = child.getAttribute('href') || '';
        const text = inner().trim();
        out += /^https?:/i.test(href) ? (text && text !== href ? `[${text}](${href})` : href) : text;
        break;
      }
      case 'ul': case 'ol': {
        ctx.list.push({ ordered: tag === 'ol', n: 0 });
        out += `\n${inner()}\n`;
        ctx.list.pop();
        break;
      }
      case 'li': {
        const l = ctx.list[ctx.list.length - 1] || { ordered: false, n: 0 };
        l.n++;
        const indent = '  '.repeat(Math.max(0, ctx.list.length - 1));
        const box = child.querySelector(':scope > en-todo, :scope > input[type=checkbox]');
        const checked = box && (box.getAttribute('checked') === 'true' || box.hasAttribute('checked'));
        const marker = l.ordered ? `${l.n}.` : '-';
        out += `\n${indent}${marker} ${box ? (checked ? '[x] ' : '[ ] ') : ''}${inner().trim()}`;
        break;
      }
      case 'en-todo': {
        if (!child.closest('li')) out += child.getAttribute('checked') === 'true' ? '[x] ' : '[ ] ';
        break;
      }
      case 'table': {
        const rows = [...child.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => walk(c, ctx).trim().replace(/\|/g, '\\|').replace(/\n/g, ' ')));
        if (rows.length) {
          const width = Math.max(...rows.map((r) => r.length));
          const line = (r) => `| ${Array.from({ length: width }, (_, i) => r[i] || '').join(' | ')} |`;
          out += `\n\n${line(rows[0])}\n| ${Array(width).fill('---').join(' | ')} |\n${rows.slice(1).map(line).join('\n')}\n\n`;
        }
        break;
      }
      case 'img': case 'en-media': case 'picture': case 'video': case 'audio':
        break; // photos and media are not imported
      default:
        out += inner();
    }
  }
  return out;
}

// ---------- per-format parsers ----------

function fromMarkdown(path, text, opts) {
  const name = baseName(path);
  let body = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const day = opts.journal ? dayFromName(name) : null;
  if (day) return [{ type: 'journal', day, body }];
  let title = cleanTitle(name);
  const h1Title = title;
  // Keep the folders (the top folder of a picked vault is left out). The app turns a folder into sub-notes
  // when a note with the same name sits next to it (Notion sub-pages, Obsidian folder notes).
  let folders = [];
  if (opts.folders) {
    folders = folderNames(path, opts);
    // Logseq namespaces: "Projects___Web.md" is the page "Projects/Web", a sub-page of "Projects".
    const parts = title.split('/').map((t) => t.trim()).filter(Boolean);
    if (parts.length > 1) {
      title = parts.pop();
      folders = folders.concat(parts);
    }
  }
  // Notion and Bear put the title as the first heading: keep it out of the body.
  const h1 = body.match(/^# (.+)\n+/);
  if (h1 && cleanTitle(h1[1]) === h1Title) body = body.slice(h1[0].length);
  return [{ type: 'note', title, body, folders }];
}

// Folder names from a file's path. Logseq keeps every page in pages/, so that folder is left out.
function folderNames(path, opts) {
  return path.split('/').slice(0, -1)
    .slice(opts.rootDepth || 0)
    .filter((d) => d && !/\.zip$/i.test(d) && !/^(pages|journals)$/i.test(d))
    .map((d) => cleanTitle(d));
}

function fromHtml(path, text, opts) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const title = doc.querySelector('title')?.textContent.trim() || doc.querySelector('h1')?.textContent.trim();
  doc.querySelector('.title')?.remove(); // Google Keep HTML
  let body = htmlToMarkdown(doc.documentElement.outerHTML);
  const h1 = body.match(/^# (.+)\n+/);
  if (title && h1 && h1[1].trim() === title) body = body.slice(h1[0].length); // title is shown above the note already
  return fromMarkdown(path, body, opts).map((n) => (n.type === 'note' && title ? { ...n, title: cleanTitle(title) } : n));
}

function fromEnex(path, text, opts) {
  // An .enex file is one Evernote notebook: it becomes a folder.
  const notebook = opts.folders ? [...folderNames(path, opts), cleanTitle(baseName(path))] : [];
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Could not read the Evernote file');
  return [...doc.getElementsByTagName('note')].map((note) => {
    const get = (t) => note.getElementsByTagName(t)[0]?.textContent || '';
    const created = get('created').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    return {
      type: 'note',
      title: cleanTitle(get('title') || 'Untitled'),
      // <en-todo/> is self-closing in Evernote's XML but not in HTML, where it would swallow the item's text.
      body: htmlToMarkdown(get('content').replace(/<en-todo\b([^>]*?)\/>/gi, '<en-todo$1></en-todo>')),
      createdAt: created ? Date.UTC(created[1], created[2] - 1, created[3], created[4], created[5], created[6]) : undefined,
      folders: notebook,
    };
  });
}

function fromJson(path, text) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  // Google Keep (Takeout): one JSON file per note.
  if (data && typeof data === 'object' && ('textContent' in data || 'listContent' in data) && 'isTrashed' in data) {
    if (data.isTrashed) return [];
    let body = data.textContent || '';
    if (Array.isArray(data.listContent)) body += data.listContent.map((l) => `- [${l.isChecked ? 'x' : ' '}] ${l.text}`).join('\n');
    if (Array.isArray(data.annotations)) {
      const links = data.annotations.filter((a) => a.url).map((a) => a.url);
      if (links.length) body += `\n\n${links.join('\n\n')}`;
    }
    if (Array.isArray(data.labels) && data.labels.length) body += `\n\n${data.labels.map((l) => `#${String(l.name).replace(/\s+/g, '-')}`).join(' ')}`;
    const firstLine = body.split('\n')[0].slice(0, 80);
    return [{
      type: 'note',
      title: cleanTitle(data.title || firstLine || baseName(path)),
      body: body.trim(),
      createdAt: data.createdTimestampUsec ? Math.floor(data.createdTimestampUsec / 1000) : undefined,
    }];
  }
  // Simplenote: notes.json with activeNotes.
  if (data && Array.isArray(data.activeNotes)) {
    return data.activeNotes.map((n) => {
      const content = String(n.content || '').replace(/\r\n/g, '\n');
      const [first, ...rest] = content.split('\n');
      return {
        type: 'note',
        title: cleanTitle(first.replace(/^#+\s*/, '') || 'Untitled'),
        body: rest.join('\n').trim(),
        createdAt: n.creationDate ? Date.parse(n.creationDate) || undefined : undefined,
      };
    });
  }
  return null;
}

// ---------- entry point ----------

const td = new TextDecoder();

async function parseEntry(path, readBytes, opts, report, depth = 0) {
  if (SKIP_DIRS.test(path) || SKIP_FILES.test(path)) return [];
  const lower = path.toLowerCase();
  if (IMAGE.test(lower)) { report.media++; return []; }
  try {
    if (lower.endsWith('.zip')) {
      if (depth > 1) return [];
      const bytes = await readBytes();
      const entries = await readZip(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const out = [];
      for (const e of entries) out.push(...(await parseEntry(e.path, e.read, opts, report, depth + 1)));
      return out;
    }
    if (/\.(md|markdown|mdown|mkd|txt|text)$/.test(lower)) return fromMarkdown(path, td.decode(await readBytes()), opts);
    if (/\.html?$/.test(lower)) return fromHtml(path, td.decode(await readBytes()), opts);
    if (lower.endsWith('.enex')) return fromEnex(path, td.decode(await readBytes()), opts);
    if (lower.endsWith('.json')) {
      const parsed = fromJson(path, td.decode(await readBytes()));
      // Keep and Simplenote have no folders of their own; a picked folder's subfolders are kept.
      if (parsed) return parsed.map((n) => ({ ...n, folders: opts.folders ? folderNames(path, opts).filter((d) => !/^(keep|takeout)$/i.test(d)) : [] }));
    }
  } catch (err) {
    report.errors.push(`${path}: ${err.message}`);
    return [];
  }
  report.other++;
  return [];
}

// files: File objects (from a file picker or a folder picker).
export async function parseFiles(files, opts = { journal: true, folders: false }) {
  // A picked folder's own name is the first part of every path: leave it out of titles.
  opts = { ...opts, rootDepth: files.some((f) => f.webkitRelativePath) ? 1 : 0 };
  const report = { media: 0, other: 0, errors: [] };
  const items = [];
  for (const file of files) {
    const path = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    items.push(...(await parseEntry(path, async () => new Uint8Array(await file.arrayBuffer()), opts, report)));
  }
  for (const it of items) {
    it.body = clip(it.body || '');
    if (it.type === 'note' && !it.body.trim() && it.title === 'Untitled') it.skip = true;
  }
  return { items: items.filter((i) => !i.skip), report };
}
