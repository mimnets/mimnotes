// Link previews: page title, description, image and site name (Open Graph / Twitter cards / oEmbed),
// plus GitHub repo details. Every fetch refuses private, loopback and cloud-metadata addresses,
// re-checks each redirect, and stops after a size and time limit.
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';

const UA = 'Mozilla/5.0 (compatible; mimnotes-link-preview/1.0)';
const TIMEOUT = 7000;

// ---------- address checks ----------

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local, includes cloud metadata 169.254.169.254
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return /^(fc|fd|fe[89ab]|ff)/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('2001:db8:');
}

// Used as the socket's DNS lookup, so the address that is checked is the one that is connected to.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, family: options?.family || 0 }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
      return callback(Object.assign(new Error('That address is not allowed'), { code: 'EBLOCKED' }));
    }
    if (options?.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

export function checkUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('Bad URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http and https links are supported');
  if (u.username || u.password) throw new Error('Links with passwords are not supported');
  if (u.port && !['80', '443', '8080', '8443'].includes(u.port)) throw new Error('That port is not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateIp(host)) throw new Error('That address is not allowed');
  if (/^(localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i.test(host)) throw new Error('That address is not allowed');
  return u;
}

// ---------- fetching ----------

function request(url, { accept, maxBytes }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, {
      lookup: safeLookup,
      timeout: TIMEOUT,
      headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en,*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br' },
    }, (res) => {
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      let size = 0;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        req.destroy();
      };
      stream.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          chunks.push(c.subarray(0, c.length - (size - maxBytes)));
          return finish(); // enough to read the page head
        }
        chunks.push(c);
      });
      stream.on('end', finish);
      stream.on('error', (e) => (done ? null : reject(e)));
    });
    req.on('timeout', () => req.destroy(new Error('The site took too long to answer')));
    req.on('error', reject);
  });
}

export async function safeFetch(raw, { accept = '*/*', maxBytes = 1_000_000, redirects = 4 } = {}) {
  let url = checkUrl(raw);
  for (let i = 0; i <= redirects; i++) {
    const res = await request(url, { accept, maxBytes });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      url = checkUrl(new URL(res.headers.location, url).href);
      continue;
    }
    return { ...res, url };
  }
  throw new Error('Too many redirects');
}

async function fetchJson(raw) {
  const res = await safeFetch(raw, { accept: 'application/json', maxBytes: 300_000 });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return JSON.parse(res.body.toString('utf8'));
}

// ---------- parsing ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™' };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const clean = (s, max) => (s ? decodeEntities(String(s)).replace(/\s+/g, ' ').trim().slice(0, max) : '');

function decodeBody(res) {
  const type = String(res.headers['content-type'] || '');
  let charset = (type.match(/charset=([\w-]+)/i) || [])[1];
  if (!charset) charset = (res.body.subarray(0, 2048).toString('latin1').match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1];
  try {
    return new TextDecoder(charset || 'utf-8').decode(res.body);
  } catch {
    return res.body.toString('utf8');
  }
}

function parseHtml(html, pageUrl) {
  const head = html.slice(0, 600_000);
  const meta = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const attr = (name) => {
      const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
      return m ? m[2] ?? m[3] ?? m[4] : null;
    };
    const key = (attr('property') || attr('name') || attr('itemprop') || '').toLowerCase();
    const content = attr('content');
    if (key && content != null && !(key in meta)) meta[key] = content;
  }
  const titleTag = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  let image = meta['og:image:secure_url'] || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || meta['twitter:image:src'] || meta.image || '';
  if (image) {
    try { image = new URL(decodeEntities(image), pageUrl).href; } catch { image = ''; }
  }
  return {
    title: clean(meta['og:title'] || meta['twitter:title'] || titleTag || meta.title, 300),
    description: clean(meta['og:description'] || meta['twitter:description'] || meta.description, 500),
    image: /^https?:/i.test(image) ? image.slice(0, 2048) : '',
    site: clean(meta['og:site_name'] || meta['application-name'], 100),
  };
}

const compact = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
const hostOf = (u) => u.hostname.replace(/^www\./, '');

// ---------- special cases ----------

async function github(u) {
  const m = u.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/.*)?$/);
  if (!m || ['orgs', 'settings', 'marketplace', 'topics', 'features', 'sponsors'].includes(m[1])) return null;
  const repo = await fetchJson(`https://api.github.com/repos/${m[1]}/${m[2]}`);
  const bits = ['GitHub'];
  if (typeof repo.stargazers_count === 'number') bits.push(`★ ${compact(repo.stargazers_count)}`);
  if (repo.language) bits.push(repo.language);
  if (repo.archived) bits.push('archived');
  return {
    title: clean(repo.full_name, 300),
    description: clean(repo.description, 500),
    image: `https://opengraph.githubassets.com/1/${repo.full_name}`,
    site: bits.join(' · '),
  };
}

const OEMBED = [
  { hosts: ['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'], endpoint: 'https://www.youtube.com/oembed?format=json&url=', site: 'YouTube' },
  { hosts: ['x.com', 'twitter.com', 'mobile.twitter.com'], endpoint: 'https://publish.twitter.com/oembed?omit_script=1&dnt=true&url=', site: 'X' },
  { hosts: ['tiktok.com', 'vm.tiktok.com'], endpoint: 'https://www.tiktok.com/oembed?url=', site: 'TikTok' },
  { hosts: ['vimeo.com', 'player.vimeo.com'], endpoint: 'https://vimeo.com/api/oembed.json?url=', site: 'Vimeo' },
  { hosts: ['open.spotify.com'], endpoint: 'https://open.spotify.com/oembed?url=', site: 'Spotify' },
];

async function oembed(u) {
  const host = hostOf(u);
  const provider = OEMBED.find((p) => p.hosts.includes(host));
  if (!provider) return null;
  const data = await fetchJson(provider.endpoint + encodeURIComponent(u.href));
  let description = '';
  let title = data.title || '';
  if (provider.site === 'X') {
    // The post text is inside the embed HTML.
    description = clean((data.html || '').replace(/<a[^>]*>(pic\.twitter\.com[^<]*)<\/a>/gi, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/—\s*[^—]*$/, ''), 500);
    const user = u.pathname.split('/')[1];
    title = data.author_name ? `${data.author_name} on X` : user ? `@${user} on X` : 'X';
  }
  return {
    title: clean(title, 300),
    description,
    image: /^https?:/.test(data.thumbnail_url || '') ? data.thumbnail_url : '',
    site: clean([provider.site, data.author_name && provider.site !== 'X' ? data.author_name : ''].filter(Boolean).join(' · '), 100),
  };
}

// ---------- public ----------

const cache = new Map();
const CACHE_MS = 6 * 3600 * 1000;

export async function getPreview(raw) {
  const u = checkUrl(raw);
  const key = u.href;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;

  let data = null;
  try {
    if (hostOf(u) === 'github.com') data = await github(u);
    else data = await oembed(u);
  } catch {
    data = null; // fall back to the page itself
  }
  if (!data || !data.title) {
    const res = await safeFetch(u.href, { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', maxBytes: 800_000 });
    const type = String(res.headers['content-type'] || '');
    if (res.status >= 400) throw new Error(`The site answered with error ${res.status}`);
    const page = /html|xml/i.test(type) ? parseHtml(decodeBody(res), res.url) : { title: '', description: '', image: '', site: '' };
    data = {
      title: data?.title || page.title,
      description: data?.description || page.description,
      image: data?.image || page.image,
      site: data?.site || page.site,
    };
  }
  data.site = data.site || hostOf(u);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), data });
  return data;
}

const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|avif)$/i;

// Preview images are loaded through the server so the linked sites never see your devices.
export async function getImage(raw) {
  const res = await safeFetch(raw, { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8', maxBytes: 3_000_000 });
  const type = String(res.headers['content-type'] || '').split(';')[0].trim();
  if (res.status !== 200 || !IMAGE_TYPES.test(type)) throw new Error('Not an image');
  return { type, body: res.body };
}
