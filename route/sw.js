/* Morning Run service worker.
 * Goal: the app opens with no signal (the map tiles and live drive times still need it).
 * - Our own files: network first, cache fallback. Network first because GitHub Pages caches
 *   HTML/JS for 10 minutes and a stale planner.js against a new index.html is a bad morning.
 * - Leaflet from unpkg: cache first (versioned URLs never change).
 * - Everything else (tiles, OSRM, Nominatim, the reader Worker): untouched, straight to network.
 * Bump VERSION to drop old caches. */
const VERSION = 'route-v25';
const OWN = ['./', 'index.html', 'planner.js', 'scanmatch.js', 'accounts.json', 'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/logo-header.png'];
const LEAFLET = ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.allSettled([...OWN.map(u => c.add(u)), ...LEAFLET.map(u => c.add(u))])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    e.respondWith(fetch(req, { cache: 'reload' }).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
  } else if (LEAFLET.includes(req.url)) {
    e.respondWith(caches.match(req).then(r => r || fetch(req)));
  }
});
