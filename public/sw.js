// Lets the game open without a connection. The network always wins when it answers, so updates show at once.
const CACHE = 'crowd-thief-1';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(['/', '/icon-192.png', '/manifest.webmanifest']))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), font = /^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (e.request.method !== 'GET' || !(font || u.origin === location.origin) || u.pathname === '/health') return;
  const key = e.request.mode === 'navigate' ? '/' : e.request; // every room link opens the same page
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    if (font) { const hit = await c.match(key); if (hit) return hit; }
    try { const r = await fetch(e.request); if (r.ok) e.waitUntil(c.put(key, r.clone())); return r; }
    catch (err) { const hit = await c.match(key); if (hit) return hit; throw err; }
  })());
});
