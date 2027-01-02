// rede primeiro; sem internet (na loja), usa a cópia guardada
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || (url.origin !== location.origin && !url.href.startsWith('https://www.gstatic.com/firebasejs/'))) return;
  e.respondWith(caches.open('garagem-v47').then(async c => {
    const net = async () => {
      // sempre confere no servidor: sem isso o navegador segura arquivos antigos por 10 minutos
      const res = await fetch(e.request, { cache: e.request.cache === 'reload' ? 'reload' : 'no-cache' });
      if (res.ok) await c.put(e.request, res.clone());
      return res;
    };
    // o catálogo é grande: abre a cópia guardada na hora e atualiza por trás (o botão "Atualizar" pede 'reload')
    if (/\/(catalog|details|recent)\.json$/.test(url.pathname) && e.request.cache !== 'reload') {
      const old = await c.match(e.request);
      if (old) { e.waitUntil(net().catch(() => {})); return old; }
    }
    try {
      return await net();
    } catch (err) {
      // sem internet, /garagem/qualquer-coisa abre o app guardado
      return (await c.match(e.request)) || (e.request.mode === 'navigate' && await c.match('./')) || Promise.reject(err);
    }
  }));
});
