const version = 'd5f03c05f3233716';
const assets = ["assets/import-worker-BGUh34h4.js","assets/index-D-fKz_Zx.css","assets/index-D9kaEGk2.js","fonts/SourceSerif4-OFL.txt","fonts/Vazirmatn-OFL.txt","fonts/source-serif-4.woff2","fonts/vazirmatn.woff2","index.html"];
const scope = new URL(self.registration.scope);
const cachePrefix = `technical-reading-room:${scope.href}:`;
const cacheName = cachePrefix + version;
const assetUrls = new Set(assets.map((path) => new URL(path, scope).href));
const shell = new URL('index.html', scope);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assetUrls].map((url) => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const navigatesToShell = request.mode === 'navigate' && url.origin === scope.origin
    && (url.pathname === scope.pathname || url.pathname === shell.pathname);
  if (!navigatesToShell && !assetUrls.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    // The immutable build files have the same bytes for every request origin.
    return (await cache.match(navigatesToShell ? shell.href : url.href, { ignoreVary: true })) ?? fetch(request);
  })());
});
