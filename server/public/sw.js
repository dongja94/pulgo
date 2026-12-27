// 앱 화면 파일을 저장해 두어 빨리 열리게 한다 (API 는 항상 서버로)
const CACHE = 'pulgo-v1';
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/mcp') || u.pathname.startsWith('/oauth')) return;
  // 먼저 서버에서 받고, 안 되면 저장한 것
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok && (u.pathname.startsWith('/vendor/') || u.pathname.startsWith('/js/') || u.pathname.startsWith('/assets/') || /\.(css|png|html|webmanifest)$/.test(u.pathname) || u.pathname === '/')) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return res;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/'))));
});
