// Service worker for the Tamal pages: they open offline once visited.
// Pages and the converter: network first, so updates show up; the cache is the offline fallback.
// OCR engine and Malayalam model under ocr/ (about 10 MB): cached on first use and served from the
// cache after that. `make site` puts the tesseract.js version in OCR_CACHE, so a new engine is fetched fresh.
const SHELL_CACHE = 'tamal-shell-v1';
const OCR_CACHE = 'tamal-ocr-__OCR_VERSION__';
const SHELL = ['./', 'index.html', 'read.html', 'tamal.js', 'manifest.webmanifest', 'icon.png', 'apple-touch-icon.png',
  'icon-192.png', 'icon-512.png', 'ocr/tesseract.min.js', 'ocr/worker.min.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tamal-') && k !== SHELL_CACHE && k !== OCR_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  if (/\/ocr\/[^/]+\.(wasm\.js|traineddata)$/.test(url.pathname)) {
    event.respondWith(caches.open(OCR_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }));
    return;
  }

  event.respondWith(fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.put(req, copy)));
    }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true })));
});
