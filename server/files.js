// Files (PDF, audio, video, images, anything): the bytes live in DATA_DIR/files/<id>, outside the database,
// so the database and its nightly snapshots stay small. Each file is also an item (type 'file') that syncs
// like a link: title = file name, parent = folder, meta = { size, ext, kind, view } (set here, never by the
// browser; view = the browser may show it, otherwise it is only offered as a download).
// Only safe types are shown in the browser (PDF, audio, video, images); everything else always downloads,
// so an uploaded HTML or SVG file can never run inside the app.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { ValidationError } from './db.js';

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DAY = 24 * 3600 * 1000;
const KEEP_DELETED_DAYS = 30;
const MAX_THUMB = 400 * 1024;
// Big files come in parts of at most this size: Cloudflare (free plan) refuses requests over 100 MB.
const MAX_PART = 64 * 1048576;
const mbText = (n) => `${(n / 1048576).toFixed(1)} MB`;
const closedText = 'the connection closed (cancelled in the browser, network dropped, or a proxy timeout)';

// Thumbnails (small pictures for the Media grid and for pictures in notes) are made by the browser,
// which can decode every picture and video it shows (the server has no image library), and stored in
// DATA_DIR/files/thumbs/<id>.webp or .jpg. They are not in the Drive backup: they can be made again.
const THUMB_TYPES = { webp: 'image/webp', jpg: 'image/jpeg' };
function thumbType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

// Shown in the browser. Anything not listed is sent as a download.
const INLINE = {
  pdf: 'application/pdf',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
};
const KIND = { pdf: 'pdf', mkv: 'video', avi: 'video', '3gp': 'video', wmv: 'video', amr: 'audio', wma: 'audio', heic: 'image', heif: 'image', bmp: 'image', svg: 'image', tif: 'image', tiff: 'image' };

export function kindOf(ext) {
  const mime = INLINE[ext];
  if (mime) return mime === 'application/pdf' ? 'pdf' : mime.split('/')[0];
  return KIND[ext] || 'other';
}

export function cleanName(name) {
  const n = String(name || '').normalize('NFC').replace(/[\u0000-\u001f\u007f/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return n || 'file';
}

const extOf = (name) => {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return m ? m[1].toLowerCase() : '';
};

export class Files {
  constructor({ dataDir, store, maxBytes, log = console.log }) {
    this.dir = path.join(dataDir, 'files');
    this.tmp = path.join(this.dir, '.tmp');
    this.thumbs = path.join(this.dir, 'thumbs');
    this.store = store;
    this.maxBytes = maxBytes;
    this.log = log;
    fs.mkdirSync(this.tmp, { recursive: true });
    fs.mkdirSync(this.thumbs, { recursive: true });
  }

  thumbFile(id) {
    for (const ext of Object.keys(THUMB_TYPES)) {
      const p = path.join(this.thumbs, `${id}.${ext}`);
      if (fs.existsSync(p)) return { p, ext };
    }
    return null;
  }

  // PUT /api/files/<id>/thumb: a JPEG or WebP (checked by its first bytes) of at most 400 KB, for a
  // live picture or video. Replaces an older one.
  async receiveThumb(req, id) {
    const item = ID_RE.test(id) ? this.store.get(id) : null;
    if (!item || item.deleted || item.type !== 'file') throw Object.assign(new Error('File not found'), { status: 404 });
    if (!['image', 'video'].includes(item.meta?.kind)) throw new ValidationError('Only pictures and videos have thumbnails');
    if (Number(req.headers['content-length']) > MAX_THUMB) throw Object.assign(new Error('Thumbnail too large'), { status: 413 });
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_THUMB) throw Object.assign(new Error('Thumbnail too large'), { status: 413 });
      chunks.push(c);
    }
    const buf = Buffer.concat(chunks);
    const ext = thumbType(buf);
    if (!ext) throw new ValidationError('A thumbnail must be a JPEG or WebP picture');
    const old = this.thumbFile(id);
    const tmp = path.join(this.tmp, `${id}-thumb-${Date.now()}`);
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    if (old) fs.rmSync(old.p, { force: true });
    fs.renameSync(tmp, path.join(this.thumbs, `${id}.${ext}`));
    return { ok: true, size };
  }

  // GET /api/files/<id>/thumb. 404 when there is none yet (the app then shows the full picture and
  // makes one).
  serveThumb(req, res, id, securityHeaders) {
    const item = ID_RE.test(id) ? this.store.get(id) : null;
    const t = item && !item.deleted && item.type === 'file' ? this.thumbFile(id) : null;
    if (!t) {
      res.writeHead(404, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('No thumbnail');
    }
    const stat = fs.statSync(t.p);
    const headers = {
      ...securityHeaders,
      'Content-Type': THUMB_TYPES[t.ext],
      'Cache-Control': 'private, no-cache', // as for files: a deleted file's picture must not stay in the cache
      ETag: `"t-${id}-${stat.size}-${Math.round(stat.mtimeMs)}"`,
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'Content-Length': stat.size,
    };
    if (req.headers['if-none-match'] === headers.ETag) {
      delete headers['Content-Length'];
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(t.p).on('error', () => res.destroy()).pipe(res);
  }

  file(id) {
    return path.join(this.dir, id);
  }

  // PUT /api/files/<id>?name=…&parent=… with the raw file as the body. Creates the item when the bytes are safe on disk.
  async receive(req, id, { name, parent }) {
    if (!ID_RE.test(id)) throw new ValidationError('Bad id');
    if (this.store.get(id)) throw new ValidationError('This file already exists');
    const declared = Number(req.headers['content-length']);
    if (declared > this.maxBytes) throw Object.assign(new Error(`The file is larger than ${Math.round(this.maxBytes / 1048576)} MB`), { status: 413 });
    const fileName = cleanName(name);
    const tmp = path.join(this.tmp, `${id}-${Date.now()}`);
    let size = 0;
    const limit = this.maxBytes;
    const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
    const started = Date.now();
    // Big uploads are logged as they arrive (start, every 25 %), so a stuck one shows how far it got.
    const big = declared >= 20 * 1048576;
    let nextMark = 0.25;
    if (big) this.log(`[info] Upload started: ${fileName} (${mb(declared)})`);
    const log = this.log;
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > limit) return cb(Object.assign(new Error(`The file is larger than ${Math.round(limit / 1048576)} MB`), { status: 413 }));
        if (big && size >= declared * nextMark && nextMark < 1) {
          log(`[info] Upload of ${fileName}: ${Math.round(nextMark * 100)} % (${mb(size)}) after ${Math.round((Date.now() - started) / 1000)} s`);
          nextMark += 0.25;
        }
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, counter, fs.createWriteStream(tmp, { mode: 0o600 }));
      if (declared && size !== declared) throw Object.assign(new Error('The upload was cut off. Try again.'), { status: 400 });
      if (!size) throw new ValidationError('The file is empty');
      fs.renameSync(tmp, this.file(id));
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      const why = err.code === 'ENOSPC' ? 'the server disk is full'
        : err.status ? err.message
          : /premature|aborted|ECONNRESET|EPIPE/i.test(`${err.code} ${err.message}`) ? 'the connection closed (cancelled in the browser, network dropped, or a proxy timeout)'
            : err.message;
      this.log(`[error] Upload of ${fileName} failed after ${mb(size)}${declared ? ` of ${mb(declared)}` : ''} and ${Math.round((Date.now() - started) / 1000)} s: ${why}`);
      if (err.code === 'ENOSPC') throw Object.assign(new Error('The server disk is full'), { status: 507 });
      throw err;
    }
    const ext = extOf(fileName);
    try {
      const result = this.store.put(id, { type: 'file', title: fileName, parent: parent || '' }, 0, { size, ext, kind: kindOf(ext), view: !!INLINE[ext] });
      this.log(`[info] File uploaded: ${fileName} (${size >= 1048576 ? mb(size) : `${Math.round(size / 1024)} KB`}${big ? `, ${Math.round((Date.now() - started) / 1000)} s` : ''})`);
      return result;
    } catch (err) {
      fs.rmSync(this.file(id), { force: true });
      throw err;
    }
  }

  // ---------- uploads in parts ----------
  // Big files go up in parts, because Cloudflare (free plan) refuses any request over 100 MB:
  // PUT /api/files/<id>/part?n=0&of=5&size=<all bytes>&name=…&parent=… with one part (≤ 64 MB) as the body.
  // Parts come in order. Sending a part again (after a dropped connection) replaces what arrived of it;
  // a part already received is simply confirmed. After the last part the total size is checked and the
  // file is saved like a normal upload. GET /api/files/<id>/part says which part to send next, so a
  // device can carry on. Unfinished uploads are removed by purge() after a day without a new part.
  partPaths(id) {
    return { data: path.join(this.tmp, `${id}.parts`), state: path.join(this.tmp, `${id}.parts.json`) };
  }

  partState(id) {
    try { return JSON.parse(fs.readFileSync(this.partPaths(id).state, 'utf8')); } catch { return null; }
  }

  dropParts(id) {
    const p = this.partPaths(id);
    fs.rmSync(p.data, { force: true });
    fs.rmSync(p.state, { force: true });
  }

  partStatus(id) {
    if (!ID_RE.test(id)) throw new ValidationError('Bad id');
    const item = this.store.get(id);
    if (item && !item.deleted) return { done: true, item };
    const st = this.partState(id);
    return { next: st ? st.parts : 0, bytes: st ? st.bytes : 0 };
  }

  async receivePart(req, id, q) {
    if (!ID_RE.test(id)) throw new ValidationError('Bad id');
    if (this.store.get(id)) throw new ValidationError('This file already exists');
    const n = Number(q.get('n'));
    const of = Number(q.get('of'));
    const total = Number(q.get('size'));
    const declared = Number(req.headers['content-length']);
    if (!Number.isInteger(n) || !Number.isInteger(of) || n < 0 || n >= of || of > 10000) throw new ValidationError('Bad part number');
    if (!Number.isFinite(total) || total <= 0) throw new ValidationError('Bad size');
    if (total > this.maxBytes) throw Object.assign(new Error(`The file is larger than ${Math.round(this.maxBytes / 1048576)} MB`), { status: 413 });
    if (!(declared > 0)) throw new ValidationError('A part needs its size (Content-Length)');
    if (declared > MAX_PART) throw Object.assign(new Error(`A part may be at most ${MAX_PART / 1048576} MB`), { status: 413 });
    const p = this.partPaths(id);
    let st = this.partState(id);
    if (st && (st.size !== total || st.of !== of)) {
      if (n !== 0) { this.dropParts(id); throw Object.assign(new Error('This upload changed: start it again'), { status: 409 }); }
      st = null; // the same id started again from the beginning
    }
    if (!st && n !== 0) throw Object.assign(new Error('This upload is not known here (it may have expired): start it again'), { status: 409 });
    if (st && n < st.parts) { // already here (the answer was lost): confirm
      req.resume();
      return { next: st.parts, bytes: st.bytes };
    }
    if (st && n > st.parts) throw Object.assign(new Error(`Part ${st.parts + 1} is missing`), { status: 409 });
    if (!st) {
      st = { name: cleanName(q.get('name')), parent: q.get('parent') || '', size: total, of, parts: 0, bytes: 0, started: Date.now() };
      this.log(`[info] Upload started: ${st.name} (${mbText(total)}, in ${of} parts)`);
    }
    if (!fs.existsSync(p.data) || n === 0) fs.writeFileSync(p.data, '', { mode: 0o600 });
    fs.truncateSync(p.data, st.bytes); // drop what arrived of this part before (a dropped connection)
    let size = 0;
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > declared || st.bytes + size > total) return cb(Object.assign(new Error('More data than announced'), { status: 400 }));
        cb(null, chunk);
      },
    });
    const secsSince = () => Math.round((Date.now() - st.started) / 1000);
    try {
      await pipeline(req, counter, fs.createWriteStream(p.data, { flags: 'r+', start: st.bytes }));
      if (size !== declared) throw Object.assign(new Error('The part was cut off. Try again.'), { status: 400 });
    } catch (err) {
      fs.writeFileSync(p.state, JSON.stringify(st), { mode: 0o600 }); // what was complete before this part
      const why = err.code === 'ENOSPC' ? 'the server disk is full' : err.status ? err.message : /premature|aborted|ECONNRESET|EPIPE/i.test(`${err.code} ${err.message}`) ? closedText : err.message;
      this.log(`[warn] Upload of ${st.name}: part ${n + 1} of ${of} broke off after ${mbText(st.bytes + size)} of ${mbText(total)} (${why}); unless it was cancelled, the app sends that part again`);
      if (err.code === 'ENOSPC') throw Object.assign(new Error('The server disk is full'), { status: 507 });
      throw err;
    }
    const before = st.bytes / total;
    st.parts = n + 1;
    st.bytes += size;
    const after = st.bytes / total;
    for (const mark of [0.25, 0.5, 0.75]) {
      if (before < mark && after >= mark && st.parts < of) this.log(`[info] Upload of ${st.name}: ${Math.round(after * 100)} % (${mbText(st.bytes)}, part ${st.parts} of ${of}) after ${secsSince()} s`);
    }
    if (st.parts < of) {
      fs.writeFileSync(p.state, JSON.stringify(st), { mode: 0o600 });
      return { next: st.parts, bytes: st.bytes };
    }
    // The last part: the whole file must be there.
    if (st.bytes !== total) {
      this.dropParts(id);
      this.log(`[error] Upload of ${st.name} failed: ${mbText(st.bytes)} arrived instead of ${mbText(total)}`);
      throw Object.assign(new Error('The file did not arrive whole. Upload it again.'), { status: 400 });
    }
    fs.renameSync(p.data, this.file(id));
    fs.rmSync(p.state, { force: true });
    const ext = extOf(st.name);
    try {
      const result = this.store.put(id, { type: 'file', title: st.name, parent: st.parent }, 0, { size: total, ext, kind: kindOf(ext), view: !!INLINE[ext] });
      this.log(`[info] File uploaded: ${st.name} (${mbText(total)} in ${of} parts, ${secsSince()} s)`);
      return result;
    } catch (err) {
      fs.rmSync(this.file(id), { force: true });
      throw err;
    }
  }

  // GET /api/files/<id>[?dl=1]. Supports Range, so audio and video can seek.
  serve(req, res, id, { download, securityHeaders }) {
    const item = ID_RE.test(id) ? this.store.get(id) : null;
    const notFound = (msg) => {
      res.writeHead(404, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(msg);
    };
    if (!item || item.deleted || item.type !== 'file') return notFound('File not found');
    let stat;
    try {
      stat = fs.statSync(this.file(id));
    } catch {
      return notFound('This file is not on this server (videos are not in the Google Drive backup).');
    }
    const ext = item.meta?.ext || extOf(item.title);
    const mime = !download && INLINE[ext];
    const encoded = encodeURIComponent(item.title).replace(/['()]/g, escape);
    const headers = {
      ...securityHeaders,
      'Content-Type': mime || 'application/octet-stream',
      'Content-Disposition': `${mime ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`,
      // Ask the server each time (a cheap 304 when unchanged): a deleted file, or one seen before signing
      // out, must not keep opening from the browser's cache.
      'Cache-Control': 'private, no-cache',
      'Accept-Ranges': 'bytes',
      ETag: `"${id}-${stat.size}"`,
      // Nothing may run in a file shown in the browser. PDFs need the browser's own viewer, which a
      // 'sandbox' or object-src rule would block, so they only get frame-ancestors.
      'Content-Security-Policy': mime === 'application/pdf'
        ? "frame-ancestors 'none'"
        : "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
    };
    if (req.headers['if-none-match'] === headers.ETag) {
      res.writeHead(304, headers);
      return res.end();
    }
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), stat.size - 1);
      } else {
        start = Math.max(0, stat.size - Number(range[2])); // last N bytes
      }
      if (start > end || start >= stat.size) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(this.file(id), { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  // Ids of live files that go to Google Drive (everything except video, which stays on the server).
  driveList() {
    return this.store.liveItems()
      .filter((i) => i.type === 'file' && i.meta?.kind !== 'video' && fs.existsSync(this.file(i.id)))
      .map((i) => i.id);
  }

  // "Delete forever" in the trash: the bytes and thumbnail go now instead of after 30 days.
  removeNow(id) {
    if (!ID_RE.test(id)) return;
    fs.rmSync(this.file(id), { force: true });
    const t = this.thumbFile(id);
    if (t) fs.rmSync(t.p, { force: true });
  }

  hasBytes(id) {
    return ID_RE.test(id) && fs.existsSync(this.file(id));
  }

  // Ids of files deleted in the app over 30 days ago: removed from Google Drive as well (the same rule as
  // purge() here). Files Drive has that the database doesn't know are never removed (after restoring an
  // older database they are the newer uploads).
  driveRemovedList() {
    return this.store.deletedIds('file', Date.now() - KEEP_DELETED_DAYS * DAY);
  }

  // Bytes of files deleted over 30 days ago, and stale partial uploads. Files with no item at all are kept:
  // after restoring an older database they are the files uploaded since, and the item may come back.
  purge() {
    const now = Date.now();
    let removed = 0;
    for (const name of fs.readdirSync(this.dir)) {
      if (name === '.tmp') continue;
      const p = this.file(name);
      let stat;
      try { stat = fs.statSync(p); } catch { continue; }
      if (!stat.isFile()) continue;
      const item = ID_RE.test(name) ? this.store.get(name) : null;
      if (item?.deleted && now - item.updatedAt > KEEP_DELETED_DAYS * DAY) {
        fs.rmSync(p, { force: true });
        removed++;
      }
    }
    // Thumbnails of files deleted over 30 days ago (or whose bytes are gone).
    for (const name of fs.readdirSync(this.thumbs)) {
      const id = name.replace(/\.(webp|jpg)$/, '');
      const item = ID_RE.test(id) ? this.store.get(id) : null;
      if ((item?.deleted && now - item.updatedAt > KEEP_DELETED_DAYS * DAY) || (item && !fs.existsSync(this.file(id)))) {
        fs.rmSync(path.join(this.thumbs, name), { force: true });
      }
    }
    for (const name of fs.readdirSync(this.tmp)) {
      const p = path.join(this.tmp, name);
      try { if (now - fs.statSync(p).mtimeMs > DAY) fs.rmSync(p, { force: true }); } catch { /* gone */ }
    }
    if (removed) this.log(`Removed ${removed} deleted file(s) older than ${KEEP_DELETED_DAYS} days`);
    // The trash keeps deleted notes, links… as long as files keep their bytes.
    const pruned = this.store.pruneTrash(now - KEEP_DELETED_DAYS * DAY);
    if (pruned) this.log(`Emptied ${pruned} item(s) from the trash (deleted over ${KEEP_DELETED_DAYS} days ago)`);
  }

  start() {
    const run = () => { try { this.purge(); } catch (err) { this.log(`File cleanup failed: ${err.message}`); } };
    run();
    this.timer = setInterval(run, 6 * 3600 * 1000);
    this.timer.unref?.();
  }
}
