// rede primeiro; sem internet (na loja), usa a cópia guardada
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || (url.origin !== location.origin && !url.href.startsWith('https://www.gstatic.com/firebasejs/'))) return;
  e.respondWith(caches.open('garagem-v3').then(async c => {
    try {
      const res = await fetch(e.request);
      if (res.ok) await c.put(e.request, res.clone());
      return res;
    } catch (err) {
      return (await c.match(e.request)) || Promise.reject(err);
    }
  }));
});
