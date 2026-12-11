// Offline support: always try the network first, so people see the latest bills.
// If there's no connection, show the last copy we saved, or a friendly offline page. Never a blank screen.
const CACHE = 'ourcivics-v2';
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

// Alerts when your lawmakers vote. The alert itself carries no text; we ask the site what to show,
// so nothing personal ever passes through the phone maker's alert service.
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    const sub = await self.registration.pushManager.getSubscription();
    let msg = { title: 'Your lawmakers voted', body: 'Tap to see how, and whether they voted your way.', url: '/#week' };
    try {
      const r = await fetch('/api/push/latest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub?.endpoint }) });
      if (r.ok) msg = await r.json();
    } catch { /* show the general message */ }
    await self.registration.showNotification(msg.title, { body: msg.body, icon: '/icons/icon-192.png', badge: '/icons/icon.svg', data: { url: msg.url }, tag: 'ourcivics-vote' });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/#week', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) if (w.url.startsWith(self.location.origin) && 'focus' in w) { await w.navigate(url).catch(() => {}); return w.focus(); }
    return clients.openWindow(url);
  })());
});
