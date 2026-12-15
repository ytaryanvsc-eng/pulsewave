const CACHE = 'pulsewave-v7';
const SHELL = ['/', '/styles.css', '/app.js', '/social.js', '/studio.js', '/manifest.webmanifest', '/icons/icon.svg', '/fonts/inter.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return; // never cache the API, YouTube images or the player

  // The app itself (pages, scripts, styles): always try the server first so an update shows up right away,
  // and fall back to the saved copy when offline.
  const isShell = req.mode === 'navigate' || /\.(js|css|html|webmanifest)$/.test(url.pathname);
  if (isShell) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/')))
    );
    return;
  }

  // fonts and icons never change: serve from the cache
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
      return res;
    }))
  );
});
