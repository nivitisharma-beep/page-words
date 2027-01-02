// Change VERSION whenever any file changes, so phones pick up the update.
const VERSION = 'page-words-5';
// Dictionary and reader files: large, so kept across versions. Raise this only if they change.
const LARGE = 'page-words-large-1';
const WORDS = 'data/words-2.json'; // give the file a new name whenever it changes
const PDF = ['pdf.min.mjs', 'pdf.worker.min.mjs',
  'fonts/FoxitDingbats.pfb', 'fonts/FoxitFixed.pfb', 'fonts/FoxitFixedBold.pfb', 'fonts/FoxitFixedBoldItalic.pfb', 
  'fonts/FoxitFixedItalic.pfb', 'fonts/FoxitSerif.pfb', 'fonts/FoxitSerifBold.pfb', 'fonts/FoxitSerifBoldItalic.pfb', 
  'fonts/FoxitSerifItalic.pfb', 'fonts/FoxitSymbol.pfb', 'fonts/LiberationSans-Bold.ttf', 'fonts/LiberationSans-BoldItalic.ttf', 
  'fonts/LiberationSans-Italic.ttf', 'fonts/LiberationSans-Regular.ttf'].map(f => 'vendor/pdf/' + f);
const isLarge = path => /\/(data|vendor\/core|vendor\/pdf)\//.test(path);
const SHELL = ['./', 'style.css', 'words.js', 'book.js', 'app.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png',
  'vendor/tesseract.min.js', 'vendor/worker.min.js'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => caches.open(LARGE)).then(c => Promise.all([WORDS, ...PDF].map(async u => await c.match(u) || c.add(u)))) // arrive with the update, unless already here
    .then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  (async () => {
    const large = await caches.open(LARGE);
    for (const name of await caches.keys()) {
      if (!name.startsWith('page-words-') || name === VERSION || name === LARGE) continue;
      if (!name.startsWith('page-words-large-')) { // carry over what the phone already downloaded
        const old = await caches.open(name);
        for (const req of await old.keys())
          if (isLarge(new URL(req.url).pathname) && !await large.match(req)) await large.put(req, await old.match(req));
      }
      await caches.delete(name);
    }
    await large.delete('data/dictionary.json'); // replaced by WORDS
    await self.clients.claim();
  })()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(isLarge(url.pathname) ? LARGE : VERSION);
    const hit = await cache.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(e.request);
    // The OCR core, letter shapes and dictionary are stored the first time they load.
    if (res.status === 200 && isLarge(url.pathname)) await cache.put(e.request, res.clone());
    return res;
  })());
});
