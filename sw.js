// sw.js: makes the game installable and quick to reopen. Game files and libraries are kept after the first visit,
// so a returning player starts at once and offline play (bots, training, free play) works without a connection.
// The page itself is checked online first, so an update shows on the next visit; accounts and play are never cached.
const VERSION = 'car-soccer-v11';
const CORE = ['./', 'index.html', 'carFactory.js', 'sim.js', 'match.js', 'bots.js', 'brain.js', 'loadout.js', 'fx.js', 'audio.js', 'net.js', 'netclient.js', 'perf.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname === '/ws') return; // live data: always the network
  const sameSite = url.origin === location.origin, cdn = url.hostname === 'cdn.jsdelivr.net';
  if (!sameSite && !cdn) return;
  if (sameSite && (url.pathname === '/' || url.pathname.endsWith('.html'))) {
    // the page: network first so updates arrive, the saved copy when offline
    e.respondWith(fetch(req).then(r => { if (r.ok) caches.open(VERSION).then(c => c.put(req, r.clone())); return r; }).catch(() => caches.match(req).then(r => r || caches.match('index.html'))));
    return;
  }
  // everything else (scripts, the map, libraries): the saved copy, fetched and saved on first use
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok && (r.type === 'basic' || r.type === 'cors')) caches.open(VERSION).then(c => c.put(req, r.clone())); return r; })));
});

// the page lists what it already loaded before this worker was in charge (libraries, the map): keep those too
self.addEventListener('message', e => {
  if (!e.data || e.data.t !== 'keep' || !Array.isArray(e.data.urls)) return;
  const ok = u => { try { const x = new URL(u); return (x.origin === location.origin && !x.pathname.startsWith('/api/') && x.pathname !== '/ws') || x.hostname === 'cdn.jsdelivr.net'; } catch (err) { return false; } };
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(e.data.urls.slice(0, 200).filter(ok).map(u => c.match(u).then(hit => hit || c.add(u).catch(() => { }))))));
});
