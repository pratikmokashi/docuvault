/* Offline app shell. Bump VERSION when you change any file. */
const VERSION = 'docuvault-v3';
const FILES = ['./', 'index.html', 'app.js', 'imgproc.js', 'vault.js', 'pdf.js', 'worker.js', 'ocr.js', 'ocrparse.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'ocr/tesseract.min.js', 'ocr/worker.min.js', 'ocr/core/tesseract-core-simd-lstm.wasm.js', 'ocr/core/tesseract-core-lstm.wasm.js', 'ocr/lang/eng.traineddata.gz', 'ocr/lang/hin.traineddata.gz', 'ocr/lang/mar.traineddata.gz'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
