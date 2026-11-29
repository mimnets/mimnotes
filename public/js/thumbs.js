// Thumbnails for pictures and videos: at most 960 px, WebP (JPEG where the browser can't make WebP),
// stored on the server at /api/files/<id>/thumb. The browser makes them (the server has no image library):
// - right after an upload, from the file on this device (nothing is downloaded);
// - for older files, the first time the full picture (or video frame) is shown anywhere: the Media grid or
//   a note shows the thumbnail, falls back to the full file when there is none, and then makes one.
// Imports nothing from the app, so render.js can use it.

const MAX = 960;
const MAX_BYTES = 400 * 1024;
const made = new Set(); // ids this page already made (or tried to make) a thumbnail for

export const thumbUrl = (id) => `/api/files/${encodeURIComponent(id)}/thumb`;
const fullUrl = (id) => `/api/files/${encodeURIComponent(id)}`;

async function encode(source, w, h) {
  const scale = Math.min(1, MAX / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  let blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.8));
  if (!blob || blob.type !== 'image/webp') blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82)); // Safari
  return blob;
}

async function send(id, blob) {
  if (!blob || blob.size > MAX_BYTES || !navigator.onLine) return;
  await fetch(thumbUrl(id), { method: 'PUT', credentials: 'same-origin', headers: { 'X-Notes-App': '1', 'Content-Type': blob.type }, body: blob });
}

const once = (el, ok, ms = 10000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('timeout')), ms);
  el.addEventListener(ok, () => { clearTimeout(t); resolve(); }, { once: true });
  el.addEventListener('error', () => { clearTimeout(t); reject(new Error('error')); }, { once: true });
});

// After an upload: from the File itself.
export async function thumbFromFile(id, file, kind) {
  if (made.has(id)) return;
  made.add(id);
  try {
    if (kind === 'image') {
      const bmp = await createImageBitmap(file);
      const blob = await encode(bmp, bmp.width, bmp.height);
      bmp.close();
      await send(id, blob);
    } else if (kind === 'video') {
      const url = URL.createObjectURL(file);
      try {
        const v = Object.assign(document.createElement('video'), { muted: true, preload: 'auto', playsInline: true, src: url });
        await once(v, 'loadeddata');
        // A frame a little in (the very first is often black). Some recordings (phone screen recorders,
        // MediaRecorder) report an endless duration and never finish seeking: then the first frame.
        const at = Number.isFinite(v.duration) ? Math.min(1, v.duration / 10) : 0;
        if (at > 0) {
          v.currentTime = at;
          await once(v, 'seeked', 3000).catch(() => {});
        }
        await send(id, await encode(v, v.videoWidth, v.videoHeight));
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } catch {
    made.delete(id); // can't here (e.g. HEIC, MKV): the Media grid tries again from the full file
  }
}

// From a picture or video frame already shown in full.
function thumbFromElement(id, el) {
  if (made.has(id)) return;
  const w = el.naturalWidth || el.videoWidth;
  const h = el.naturalHeight || el.videoHeight;
  if (!w || !h) return;
  made.add(id);
  encode(el, w, h).then((b) => send(id, b)).catch(() => {});
}

// <img> showing the thumbnail of picture `id`; without one it shows the full picture and makes a thumbnail.
// onFail(img) runs when the full picture can't be shown either.
export function thumbImage(id, alt = '', onFail = null) {
  const img = document.createElement('img');
  img.alt = alt;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.addEventListener('error', () => {
    if (img.dataset.full) return onFail?.(img);
    img.dataset.full = '1';
    img.addEventListener('load', () => thumbFromElement(id, img), { once: true });
    img.src = fullUrl(id);
  });
  img.src = thumbUrl(id);
  return img;
}

// Thumbnail of video `id`; without one, the video's first second (loads only a little of the file) and a
// thumbnail is made from that frame. onFail(node) runs when neither can be shown.
export function thumbVideo(id, onFail = null) {
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.addEventListener('error', () => {
    const v = Object.assign(document.createElement('video'), { src: `${fullUrl(id)}#t=0.5`, preload: 'metadata', muted: true, playsInline: true, tabIndex: -1 });
    v.addEventListener('loadeddata', () => setTimeout(() => thumbFromElement(id, v), 400), { once: true });
    v.addEventListener('error', () => onFail?.(v), { once: true });
    img.replaceWith(v);
  }, { once: true });
  img.src = thumbUrl(id);
  return img;
}
