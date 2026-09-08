const CACHE = '5c-v12';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'menu.json', 'manifest.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network-first for menu data (it goes stale daily), cache-first for the shell.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const fresh = e.request.url.includes('menu.json');
  e.respondWith(
    fresh
      ? fetch(e.request).then((r) => {
          caches.open(CACHE).then((c) => c.put(e.request, r.clone()));
          return r;
        }).catch(() => caches.match(e.request))
      : caches.match(e.request).then((r) => r ?? fetch(e.request))
  );
});
