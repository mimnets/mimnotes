// Service worker: keeps the app itself available offline. Notes are stored by the app in IndexedDB.
const CACHE = 'mimnotes-shell-v7';
const SHELL = [
  '/',
  '/index.html',
  '/app.css',
  '/js/app.js',
  '/js/sync.js',
  '/js/store.js',
  '/js/render.js',
  '/js/vault.js',
  '/js/import.js',
  '/js/tags.js',
  '/js/remind.js',
  '/js/bangla.js',
  '/vendor/avro-phonetic.js',
  '/vendor/marked.esm.js',
  '/vendor/purify.es.mjs',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Pages: try the network first so updates show up, fall back to the cached app offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  // Files: fresh from the server when it is reachable (so updates apply at once), cached copy when offline.
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      try {
        const res = await fetch(req, { cache: 'no-cache' });
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        const cached = await cache.match(req, { ignoreSearch: true });
        if (cached) return cached;
        throw new Error('Offline and not cached');
      }
    }),
  );
});

// Tapping a reminder alert opens (or focuses) the app on the Journal.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) { w.navigate?.('/#/journal'); return w.focus(); }
    }
    return self.clients.openWindow('/#/journal');
  })());
});
