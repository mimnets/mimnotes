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
    this.store = store;
    this.maxBytes = maxBytes;
    this.log = log;
    fs.mkdirSync(this.tmp, { recursive: true });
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
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > limit) return cb(Object.assign(new Error(`The file is larger than ${Math.round(limit / 1048576)} MB`), { status: 413 }));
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
      if (err.code === 'ENOSPC') throw Object.assign(new Error('The server disk is full'), { status: 507 });
      throw err;
    }
    const ext = extOf(fileName);
    try {
      const result = this.store.put(id, { type: 'file', title: fileName, parent: parent || '' }, 0, { size, ext, kind: kindOf(ext), view: !!INLINE[ext] });
      this.log(`File uploaded: ${fileName} (${Math.round(size / 1024)} KB)`);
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
    for (const name of fs.readdirSync(this.tmp)) {
      const p = path.join(this.tmp, name);
      try { if (now - fs.statSync(p).mtimeMs > DAY) fs.rmSync(p, { force: true }); } catch { /* gone */ }
    }
    if (removed) this.log(`Removed ${removed} deleted file(s) older than ${KEEP_DELETED_DAYS} days`);
  }

  start() {
    const run = () => { try { this.purge(); } catch (err) { this.log(`File cleanup failed: ${err.message}`); } };
    run();
    this.timer = setInterval(run, 6 * 3600 * 1000);
    this.timer.unref?.();
  }
}
