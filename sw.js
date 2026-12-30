// Change VERSION whenever any file changes, so phones pick up the update.
const VERSION = 'page-words-1';
const SHELL = ['./', 'style.css', 'words.js', 'app.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png',
  'vendor/tesseract.min.js', 'vendor/worker.min.js'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('page-words-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(e.request);
    // The OCR core, letter shapes and dictionary are stored the first time they load.
    if (res.status === 200 && /\/(data|vendor)\//.test(url.pathname)) await cache.put(e.request, res.clone());
    return res;
  })());
});
