// Service worker: keeps the app itself available offline. Notes are stored by the app in IndexedDB.
const CACHE = 'mimnotes-shell-v39';
const SHELL = [
  '/',
  '/index.html',
  '/app.css',
  '/js/app.js',
  '/js/core.js',
  '/js/ui.js',
  '/js/tree.js',
  '/js/folders.js',
  '/js/notes.js',
  '/js/journal.js',
  '/js/editor.js',
  '/js/reminders.js',
  '/js/links.js',
  '/js/secrets.js',
  '/js/secretref.js',
  '/js/appearance.js',
  '/js/restore.js',
  '/js/login.js',
  '/js/menu.js',
  '/js/drive.js',
  '/js/notifications.js',
  '/js/layout.js',
  '/js/importer.js',
  '/js/sync.js',
  '/js/store.js',
  '/js/render.js',
  '/js/vault.js',
  '/js/quickunlock.js',
  '/js/reorder.js',
  '/js/files.js',
  '/js/spaces.js',
  '/js/attach.js',
  '/js/sealed.js',
  '/js/thumbs.js',
  '/js/trash.js',
  '/js/views.js',
  '/js/devlog.js',
  '/js/logview.js',
  '/js/player.js',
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

// A reminder sent by the server while the app is closed (Web Push). Same tag as the in-app alert,
// so one replaces the other instead of showing twice.
self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = { body: event.data?.text() || '' }; }
  event.waitUntil(self.registration.showNotification(m.title || 'mimnotes', {
    body: m.body || '',
    tag: m.tag || undefined,
    renotify: !!m.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: typeof m.url === 'string' && m.url.startsWith('/') ? m.url : '/#/journal' },
  }));
});

// The browser renewed the subscription: tell the server the new one.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    let sub = event.newSubscription;
    if (!sub) {
      let key = event.oldSubscription?.options?.applicationServerKey;
      if (!key) {
        const res = await fetch('/api/push', { credentials: 'same-origin', headers: { 'X-Notes-App': '1' } });
        if (!res.ok) return;
        key = (await res.json()).publicKey;
      }
      sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    await fetch('/api/push/subscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Notes-App': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON(), replaces: event.oldSubscription?.endpoint }),
    });
  })().catch(() => {}));
});

// Tapping a reminder alert opens (or focuses) the app on the Journal.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/#/journal';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) { w.navigate?.(url); return w.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});
