const CACHE = '5c-v13';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'menu.json', 'manifest.json'];

self.addEventListener('install', (e) => {
  // cache:'reload' bypasses the HTTP cache while filling ours. Without it, install
  // can faithfully copy a stale browser-cached app.js into the fresh cache and the
  // version bump buys nothing.
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const req = e.request;

  // Menu data goes stale daily, so it is always worth the round trip first.
  if (req.url.includes('menu.json')) {
    e.respondWith(
      fetch(req)
        .then((r) => { caches.open(CACHE).then((c) => c.put(req, r.clone())); return r; })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Shell: answer from cache for speed, but ALWAYS refetch in the background so the
  // next load has the new build. This was cache-first with no revalidation, which
  // froze the app at whatever build a client first cached -- shipped changes stayed
  // invisible until the worker itself happened to be replaced.
  const revalidate = caches.open(CACHE).then((c) =>
    fetch(req).then((r) => { if (r && r.ok) c.put(req, r.clone()); return r; }));
  e.waitUntil(revalidate.catch(() => {}));
  e.respondWith(caches.match(req).then((cached) => cached || revalidate));
});
