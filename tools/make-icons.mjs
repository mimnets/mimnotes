// Draws the PNG app icons (same design as public/icons/icon.svg). Run: node tools/make-icons.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const GREEN = hex('#2f6f5e'), PAPER = hex('#fffdf9'), FOLD = hex('#cfe3db');

function inRoundRect(x, y, w, h, r) {
  const cx = Math.min(Math.max(x, r), w - r), cy = Math.min(Math.max(y, r), h - r);
  return x >= 0 && y >= 0 && x <= w && y <= h && (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
const inPage = (x, y) => x >= 20 && x <= 46 && y >= 14 && y <= 50 && !(x > 38 && y < 22 && x - 38 > y - 14);
const inFold = (x, y) => x >= 38 && y <= 22 && x - 38 <= y - 14 && x <= 46 && y >= 14;
function inLine(x, y) {
  const seg = (x1, x2, yy) => {
    const cx = Math.min(Math.max(x, x1), x2);
    return (x - cx) ** 2 + (y - yy) ** 2 <= 1.5 ** 2;
  };
  return seg(26, 40, 30) || seg(26, 40, 37) || seg(26, 35, 44);
}

// Colour at a point in the 64x64 design space (null = transparent).
function sample(x, y, maskable) {
  if (maskable) {
    // Full-bleed background; artwork shrunk into the 80% safe zone.
    const s = 0.8, ux = (x - 32) / s + 32, uy = (y - 32) / s + 32;
    if (inLine(ux, uy) && inPage(ux, uy)) return GREEN;
    if (inFold(ux, uy)) return FOLD;
    if (inPage(ux, uy)) return PAPER;
    return GREEN;
  }
  if (!inRoundRect(x, y, 64, 64, 14)) return null;
  if (inLine(x, y) && inPage(x, y)) return GREEN;
  if (inFold(x, y)) return FOLD;
  if (inPage(x, y)) return PAPER;
  return GREEN;
}

function render(size, maskable) {
  const ss = 4, buf = Buffer.alloc(size * (size * 4 + 1));
  for (let py = 0; py < size; py++) {
    buf[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const c = sample(((px + (sx + 0.5) / ss) / size) * 64, ((py + (sy + 0.5) / ss) / size) * 64, maskable);
        if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
      }
      const o = py * (size * 4 + 1) + 1 + px * 4;
      buf[o] = a ? r / a : 0; buf[o + 1] = a ? g / a : 0; buf[o + 2] = a ? b / a : 0; buf[o + 3] = (a / (ss * ss)) * 255;
    }
  }
  return png(size, buf);
}

function crc32(data) {
  let c, crc = 0xffffffff;
  for (const byte of data) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/icons/', import.meta.url);
fs.writeFileSync(new URL('icon-192.png', out), render(192, false));
fs.writeFileSync(new URL('icon-512.png', out), render(512, false));
fs.writeFileSync(new URL('icon-maskable-512.png', out), render(512, true));
console.log('icons written');
