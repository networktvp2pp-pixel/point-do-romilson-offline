/* Point do Romilson — Comanda offline: guarda o app no aparelho */
const CACHE = 'pdr-offline-v2';
const ASSETS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'js/seed.js',
  'js/local-api.js',
  'js/app.js',
  'js/sync.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'img/categories/bebidas-alcoolicas.webp',
  'img/categories/caipirinhas.webp',
  'img/categories/churrasco-prato.webp',
  'img/categories/coco-verde.webp',
  'img/categories/refrigerantes.webp',
  'img/categories/sucos-batidos.webp',
  "uploads/products/s1/01074c4ad5c7d8c84dd3291092080afe.webp",
  "uploads/products/s1/014ad9a80cdaed24db60291755dcfc68.webp",
  "uploads/products/s1/097fa5dbff5b5ed170044978bc11a9f0.webp",
  "uploads/products/s1/11484b13dd518aae9789655d0e3cb115.webp",
  "uploads/products/s1/14e191329030eec093a32497ef91e702.webp",
  "uploads/products/s1/1e0aa13a6d31df70ab0c71f7bf0a434c.webp",
  "uploads/products/s1/221317337b49a6139af04c641c238676.webp",
  "uploads/products/s1/2584863898695fa5fbc01f3cdc17f097.webp",
  "uploads/products/s1/2705a95e3be4bf9764f3005690bea824.webp",
  "uploads/products/s1/36a796bb3058fffdc6271e363b6a4b6f.webp",
  "uploads/products/s1/48e3aa4d1e78ea6a0a2941a6c44366a7.webp",
  "uploads/products/s1/49c7e327278eda73293869bd9a97c72d.webp",
  "uploads/products/s1/64b202fa83280c53bd4db852f8bd73b4.webp",
  "uploads/products/s1/69bcdc879eece3348c4776af72215a89.webp",
  "uploads/products/s1/6cc33db39fa6f774a6cf643a4bf9f6be.webp",
  "uploads/products/s1/6e85b38fce228f1eb6f9c9b8f172bfdb.webp",
  "uploads/products/s1/70e660ea7bd5bbeac727da3f9b2f514c.webp",
  "uploads/products/s1/70f1d157b7575efbebb77443b82ed215.webp",
  "uploads/products/s1/7387515bc5034b9413f176d1b606ccbd.webp",
  "uploads/products/s1/749dc08adfd7721af04347b0f4702838.webp",
  "uploads/products/s1/959c99d92f20980dd86d9fb112e3437a.webp",
  "uploads/products/s1/99daa5a3c29b2b8f76e6da7d33bb42ee.webp",
  "uploads/products/s1/9f14bea6f65e7bab73b0fd39561d04d3.webp",
  "uploads/products/s1/a1d4b486e329c16d0a737c67e2c891a3.webp",
  "uploads/products/s1/a406fc262b22338a1b6f143ccc015d82.webp",
  "uploads/products/s1/ae97d4f76a3fcb7cbb56e7042d7a0d71.webp",
  "uploads/products/s1/b33003447320c22c3c29b962173ba562.webp",
  "uploads/products/s1/c0b465343dc16f080527532d60240fae.webp",
  "uploads/products/s1/cbc284282111b8387ea90a5d782c99cd.webp",
  "uploads/products/s1/d1aeb0ce7ab21bd3236e61596433d6ea.webp",
  "uploads/products/s1/d2178d31412613a69b44002d816abceb.webp",
  "uploads/products/s1/e396550308a598fc3d2d063d7afca341.webp",
  "uploads/products/s1/e4b126c9fe0f8cd92fb0bd8181369009.webp",
  "uploads/products/s1/e82283fd4ed5939893f4f2bcc54643ad.webp",
  "uploads/products/s1/ed181027025148cc05712411234658e6.webp",
  "uploads/products/s1/f4f6225abae3d67695464409e8941fca.webp",
  "uploads/products/s1/fc2159eb133326041d666808d009058a.webp",
  "uploads/products/s1/fd0a13be97b73fa0cd523eba4e3efa77.webp",
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('pdr-offline-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('index.html', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('index.html', { ignoreSearch: true }).then((r) => r || caches.match('./')))
    );
    return;
  }
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
