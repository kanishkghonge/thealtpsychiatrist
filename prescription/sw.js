/* Service worker: makes the prescription pad open and work without internet.
   - App files: network first (so updates show up straight away when online), cached copy when offline.
   - Data files (medicines, complaints…): cached after first use; all medicine files are
     downloaded once in the background so search works offline for every letter.
   Bump VERSION whenever files in data/ are regenerated, so phones fetch the new data. */
const VERSION = 'rxpad-v1';
const CORE = [
  './', 'index.html', 'rx.css', 'rx.js', 'psych-data.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png',
  'data/complaints.json', 'data/investigations.json', 'data/advice.json', 'data/psych-brands.json'
];
const EXTERNAL = [ // PDF tools, loaded only when a PDF is made
  'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'
];
const SHARDS = '0abcdefghijklmnopqrstuvwxyz'.split('').map(c => `data/meds/${c}.json`);

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(CORE);
    await Promise.all(EXTERNAL.map(u => c.add(u).catch(() => {}))); // best effort
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Page asks for every medicine file to be stored for offline search (one time, ~2 MB).
self.addEventListener('message', e => {
  if (e.data !== 'warm-meds') return;
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    for (const u of SHARDS) {
      if (await c.match(u)) continue;
      try { const r = await fetch(u); if (r.ok) await c.put(u, r); } catch { return; } // offline – try again next time
    }
    const clients = await self.clients.matchAll();
    clients.forEach(cl => cl.postMessage('meds-warm-done'));
  })());
});

async function networkFirst(req, fallbackKey) {
  const c = await caches.open(VERSION);
  try {
    const r = await Promise.race([fetch(req), new Promise((_, j) => setTimeout(() => j(new Error('slow')), 4000))]);
    if (r.ok) c.put(fallbackKey || req, r.clone());
    return r;
  } catch {
    return (await c.match(fallbackKey || req)) || (await c.match('index.html')) || Response.error();
  }
}
async function cacheFirst(req) {
  const c = await caches.open(VERSION);
  const hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok || r.type === 'opaque') c.put(req, r.clone());
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const scope = new URL(self.registration.scope);
  if (url.origin === scope.origin && url.pathname.startsWith(scope.pathname)) {
    if (req.mode === 'navigate') return e.respondWith(networkFirst(req, './'));
    if (url.pathname.includes('/data/')) return e.respondWith(cacheFirst(req));
    return e.respondWith(networkFirst(req));
  }
  if (/^(fonts\.googleapis\.com|fonts\.gstatic\.com|cdnjs\.cloudflare\.com)$/.test(url.hostname)) {
    return e.respondWith(cacheFirst(req));
  }
  // everything else (e.g. WhatsApp links) goes straight to the network
});
