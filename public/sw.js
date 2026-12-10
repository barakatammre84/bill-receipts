// Offline support: always try the network first, so people see the latest bills.
// If there's no connection, show the last copy we saved, or a friendly offline page. Never a blank screen.
const CACHE = 'ourcivics-v1';
// Page addresses without ".html": the site redirects .html to the short address.
const CORE = ['/', '/offline', '/style.css', '/icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    } catch {
      const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' })
        || (req.mode === 'navigate' ? await caches.match('/offline') : null);
      if (!hit) return Response.error();
      // A saved copy that came through a redirect can't answer a page visit directly, so rebuild it.
      return hit.redirected ? new Response(await hit.blob(), { status: 200, headers: hit.headers }) : hit;
    }
  })());
});
