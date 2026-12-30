// login, sincronização, perfis e mercado. Usa as variáveis do index.html.
let fs = null, user = null, profile = null, cad = null, unsub = [], market = [], mq = '', mcond = '', phone = '', authReady = false, loaded = false; // o telefone fica fora do perfil público

// níveis: admin (dono do site) > moderador > colaborador > usuário. As regras do Firestore conferem tudo no servidor.
const ADMIN = '93f83e823f452aac1ffb625648a53f817c313796c3f76246d527bfae179096e7'; // SHA-256 do e-mail do administrador, para não expor o endereço no repositório
const ROLES = { admin: 'Administrador', moderador: 'Moderador', colaborador: 'Colaborador', '': 'Usuário' };
let role = '';
const can = { photo: () => !!role, moderate: () => role === 'admin' || role === 'moderador' };
const closeX = '<button class="x" data-act="close" aria-label="Fechar">×</button>';
async function myRole(u) {
  if (!u.email || !u.emailVerified) return '';
  const email = u.email.toLowerCase();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email)))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (hash === ADMIN) return 'admin';
  try { const r = (await fs.collection('roles').doc(email).get()).data()?.role; return Object.hasOwn(ROLES, r) && r !== 'admin' ? r : ''; }
  catch (e) { console.error(e); return ''; }
}

// o nome de usuário vira o endereço do perfil (as regras do Firestore repetem estas duas checagens)
const NAME = /^[a-z0-9][a-z0-9_-]{1,18}[a-z0-9]$/;
const RESERVED = ['carrinho', 'garagem', 'escanear', 'mercado', 'vendidos', 'editar-perfil', 'catalogo', 'cadastro', 'admin', 'perfil', 'login', 'sair', 'index', 'config', 'social', 'manifest', 'ajuda'];
const needsName = () => !!user && loaded && !profile?.username;
// bandeiras dos estados (domínio público), do pacote flags-brasil
const flag = city => { const uf = / - ([A-Z]{2})$/.exec(city || '')?.[1]; return uf ? `<img class="flag" src="https://cdn.jsdelivr.net/npm/flags-brasil@0.3.0/flags/uf/${uf.toLowerCase()}.svg" alt="" onerror="this.remove()">` : ''; };
const avatar = url => `<img class="av" src="${esc(/^(https:\/\/|data:image\/jpeg;base64,)/.test(url) ? url : 'icon-192.png')}" alt="" referrerpolicy="no-referrer">`;

// estado do carrinho, do melhor para o pior
const CONDS = ['Novo lacrado', 'Cartela com marcas', 'Blister danificado', 'Loose', 'Loose com detalhes', 'Customizado'];
const condOptions = () => CONDS.map(c => `<option>${c}</option>`).join('');
// venda no histórico público: só carro, preço, estado e data. Mesmo id da venda particular, sem quem vendeu.
const publish = (b, v) => b.set(fs.collection('history').doc(v.id), { key: v.key, price: v.price, cond: v.cond, at: v.date });

const mine = () => fs.collection('users').doc(user.uid);
const listings = () => fs.collection('listings');
// cada foto fica num documento à parte, porque o Firestore limita o tamanho de cada um
const MAXPICS = 6;
const photosOf = id => listings().doc(id).collection('photos');
function dropListing(b, id) { b.delete(listings().doc(id)); for (let i = 0; i < MAXPICS; i++) b.delete(photosOf(id).doc(String(i))); }
let picks = []; // fotos escolhidas para o anúncio: { full, thumb }
async function readPics(files) {
  const out = [];
  for (const file of [...files].slice(0, MAXPICS)) {
    let full = await shrink(file, 1100);
    if (full.length > 290000) full = await shrink(file, 700);
    if (full.length <= 290000) out.push({ full, thumb: await shrink(file, 360) });
  }
  return out;
}
const drawPicks = () => { if ($('#picks')) $('#picks').innerHTML = picks.map((x, i) => `<span><img src="${esc(x.thumb)}" alt="Foto ${i + 1}"><button type="button" data-s="unpick" data-i="${i}" aria-label="Tirar foto ${i + 1}">×</button></span>`).join(''); };
const picCount = l => l.pics || (l.img ? 1 : 0);
async function openPhotos(id) {
  try {
    const d = await listings().doc(id).get();
    if (!d.exists) return say('Este anúncio não existe mais.');
    const l = d.data();
    let list = (await photosOf(id).get()).docs.sort((a, b) => a.id.localeCompare(b.id)).map(x => x.data().img).slice(0, l.pics || 0);
    if (!list.length && l.img) list = [l.img];
    list = list.filter(x => String(x).startsWith('data:image/'));
    if (!list.length) return say('Este anúncio não tem fotos do vendedor.');
    dialog(`<h2>${esc(l.name)}</h2><img class="gallery" id="shown" src="${esc(list[0])}" alt="Foto 1 de ${list.length}">
      ${list.length > 1 ? `<div class="thumbs">${list.map((x, i) => `<button data-s="shot" data-i="${i}" aria-label="Ver foto ${i + 1}" aria-pressed="${!i}"><img src="${esc(x)}" alt=""></button>`).join('')}</div>` : ''}`);
  } catch (e) { console.error(e); say('Não consegui carregar as fotos.'); }
}
document.addEventListener('keydown', e => { // setas trocam a foto na galeria
  const all = [...document.querySelectorAll('#dlg[open] [data-s=shot]')], step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (all.length && step) all[(all.findIndex(x => x.getAttribute('aria-pressed') === 'true') + step + all.length) % all.length].click();
});
document.addEventListener('change', async e => {
  const t = e.target; if (t.id !== 'adpics' && t.id !== 'repics') return;
  if (!t.files.length) return;
  const button = t.closest('form')?.querySelector('button.pri'); if (button) button.disabled = true;
  try {
    if (t.files.length > MAXPICS) say(`Entraram só as ${MAXPICS} primeiras fotos.`);
    const list = await readPics(t.files);
    if (t.id === 'adpics') { picks = list; drawPicks(); }
    else if (list.length) { // troca as fotos de um anúncio já publicado
      const id = t.dataset.id, b = fs.batch();
      for (let i = 0; i < MAXPICS; i++) list[i] ? b.set(photosOf(id).doc(String(i)), { img: list[i].full }) : b.delete(photosOf(id).doc(String(i)));
      b.update(listings().doc(id), { img: list[0].thumb, pics: list.length });
      await b.commit(); $('#dlg').close(); render(); say('Fotos atualizadas.');
    }
  } catch (err) { console.error(err); say('Não consegui usar essas imagens.'); }
  if (button) button.disabled = false;
});

/* ---- carrinho de compras (fica neste aparelho) ---- */
let cartIds = [], cep = '', cartData = []; const shipping = new Map();
try { const v = JSON.parse(localStorage.getItem('cart')); if (Array.isArray(v)) cartIds = v.filter(x => typeof x === 'string'); } catch {}
function saveCart() { try { localStorage.setItem('cart', JSON.stringify(cartIds)); } catch {} showCart(); }
function showCart() { const c = $('#cartcount'); c.textContent = cartIds.length; c.hidden = !cartIds.length; }
const inCart = id => cartIds.includes(id);
const cartButton = (id, cls = '') => `<button class="${cls}" data-s="cart" data-id="${esc(id)}" aria-pressed="${inCart(id)}" aria-label="${inCart(id) ? 'Tirar do carrinho' : 'Colocar no carrinho'}">${icon('cart')}${cls ? (inCart(id) ? 'No carrinho' : 'Comprar') : ''}</button>`;
function toggleCart(id) {
  inCart(id) ? cartIds = cartIds.filter(x => x !== id) : cartIds.push(id);
  saveCart(); inCart(id) ? say('Foi para o carrinho.', ['carrinho', 'Ver carrinho']) : say('Saiu do carrinho.');
  document.querySelectorAll(`[data-s=cart][data-id="${id}"]`).forEach(x => x.outerHTML = cartButton(id, x.className));
}
// frete fictício, até integrar uma cotação de verdade
function freight(zip, count) {
  const z = +zip[0], pac = 18 + z * 2 + (count - 1) * 2.5;
  return { pac: ['PAC', pac, 5 + z], sedex: ['SEDEX', pac * 1.7, 2 + Math.ceil(z / 3)], maos: ['Retirar em mãos', 0, 0] };
}
function totals() {
  let items = 0, ship = 0, pending = false;
  for (const g of cartData) {
    items += g.items.reduce((a, l) => a + l.price, 0);
    const way = shipping.get(g.seller) || 'pac';
    if (way !== 'maos') cep.length === 8 ? ship += freight(cep, g.items.length)[way][1] : pending = true;
  }
  return { items, ship, pending };
}
async function cartView() {
  const view = $('#view');
  if (!fs) { view.innerHTML = '<p>O carrinho precisa da configuração do Firebase (veja o LEIAME).</p>'; return; }
  view.innerHTML = '<p>Carregando o carrinho…</p>';
  try {
    const found_ = await Promise.all(cartIds.map(async id => ({ id, d: await listings().doc(id).get() })));
    const gone = found_.filter(x => !x.d.exists && !x.d.metadata?.fromCache).map(x => x.id);
    if (gone.length) { cartIds = cartIds.filter(x => !gone.includes(x)); saveCart(); say(`${gone.length} anúncio(s) saíram do ar e foram tirados do carrinho.`); }
    const items = found_.filter(x => x.d.exists).map(x => ({ ...x.d.data(), id: x.id, price: Number(x.d.data().price) }));
    const sellers = [...new Set(items.map(l => l.seller))];
    cartData = await Promise.all(sellers.map(async seller => ({ seller, p: (await fs.collection('profiles').doc(seller).get()).data() || {}, items: items.filter(l => l.seller === seller) })));
    if (tab === 'cart') drawCart();
  } catch (e) { console.error(e); if (tab === 'cart') view.innerHTML = '<p>Não consegui carregar o carrinho. Confira a internet.</p>'; }
}
function drawCart() {
  if (!cartData.length) { $('#view').innerHTML = empty('Seu carrinho está vazio', 'Toque em Comprar em um anúncio. Dá para juntar vendedores diferentes.', '<a class="btn pri" data-link href="mercado">Ver o mercado</a>'); return; }
  const t = totals(), n = cartData.reduce((a, g) => a + g.items.length, 0);
  $('#view').innerHTML = `<h2>Carrinho de compras</h2><div class="cart"><div class="cepbox"><form id="cepform"><label for="cepin">Seu CEP, para calcular o frete</label><div class="cepline"><input id="cepin" name="cep" inputmode="numeric" autocomplete="postal-code" maxlength="9" placeholder="90000-000" value="${esc(cep)}"><button>Calcular</button></div></form><p class="mut">Frete simulado: os valores ainda não vêm de uma transportadora.</p></div><div class="stores">${cartData.map(g => {
    const way = shipping.get(g.seller) || 'pac', quote = cep.length === 8 ? freight(cep, g.items.length) : null;
    return `<section class="store"><div class="seller">${avatar(g.p.photo)}<div><b>${NAME.test(g.p.username) ? `<a data-link href="${esc(g.p.username)}">${esc(g.p.name || g.p.username)}</a>` : esc(g.p.name || 'Vendedor')}</b><small>${flag(g.p.city)}${esc(g.p.city)}</small></div><span class="price">${brl(g.items.reduce((a, l) => a + l.price, 0))}</span></div>
    ${g.items.map(l => `<div class="line citem">${thumbBox(byId.get(l.key) || [], thumb(l))}<div><b>${byId.has(l.key) ? `<a data-link href="${esc(l.key)}">${esc(l.name)}</a>` : esc(l.name)}</b><span class="tag">${esc(l.cond)}</span><span class="price">${brl(l.price)}</span>${picCount(l) ? `<button class="quiet" data-s="photos" data-id="${esc(l.id)}">${icon('image')}Ver fotos</button>` : ''}</div><button class="quiet" data-s="uncart" data-id="${esc(l.id)}" aria-label="Tirar ${esc(l.name)} do carrinho" title="Tirar do carrinho">${icon('trash')}</button></div>`).join('')}
    <div class="ship" role="radiogroup" aria-label="Frete deste vendedor">${['pac', 'sedex', 'maos'].map(id => { const q = quote?.[id] || [{ pac: 'PAC', sedex: 'SEDEX', maos: 'Retirar em mãos' }[id], id === 'maos' ? 0 : null, 0]; return `<label><input type="radio" name="ship-${esc(g.seller)}" value="${id}" data-seller="${esc(g.seller)}" ${way === id ? 'checked' : ''}>${q[0]}${q[1] == null ? '' : ': ' + (q[1] ? brl(q[1]) + `, ${q[2]} dias úteis` : 'grátis')}</label>`; }).join('')}</div></section>`;
  }).join('')}</div>
  <aside class="summary">
    <dl><dt>${n} ${n > 1 ? 'itens' : 'item'}</dt><dd>${brl(t.items)}</dd><dt>Frete (${cartData.length} ${cartData.length > 1 ? 'vendedores' : 'vendedor'})</dt><dd>${t.pending ? 'informe o CEP' : brl(t.ship)}</dd><dt><b>Total</b></dt><dd><b>${brl(t.items + t.ship)}</b></dd></dl>
    <button class="pri" data-s="checkout">Fechar compra</button></aside></div>`;
}
// sem pagamento no site ainda: o pedido segue pelo WhatsApp de cada vendedor
async function checkout() {
  if (!need()) return;
  if (totals().pending) return say('Informe o CEP e calcule o frete antes de fechar.');
  if (!cadOk()) return askCad('Preencha seus dados de cadastro antes de fechar a compra.');
  if (cartData.some(g => shipping.get(g.seller) !== 'maos') && cep !== cad.cep) return say('O CEP do frete é diferente do seu endereço. Ajuste o CEP ou o cadastro.');
  try {
    const rows = await Promise.all(cartData.map(async g => {
      const phone_ = (await fs.collection('contacts').doc(g.seller).get()).data()?.whatsapp, way = shipping.get(g.seller) || 'pac';
      const q = freight(cep.length === 8 ? cep : '00000000', g.items.length)[way];
      const sum = g.items.reduce((a, l) => a + l.price, 0) + q[1];
      const text = `Olá! Quero comprar na G164:\n${g.items.map(l => `- ${l.name} (${l.cond}): ${brl(l.price)}`).join('\n')}\n${q[0]}${q[1] ? `, frete estimado ${brl(q[1])}, CEP ${cep}` : ''}\nTotal estimado: ${brl(sum)}${way === 'maos' ? '' : `\n\nEntregar para:\n${address(cad)}`}`;
      return `<div class="line"><div><b>${esc(g.p.name || 'Vendedor')}</b><small>${g.items.length} ${g.items.length > 1 ? 'itens' : 'item'}, ${brl(sum)}</small></div>${phone_ ? `<a class="btn pri" target="_blank" rel="noopener" href="https://wa.me/${esc(phone_.replace(/\D/g, ''))}?text=${encodeURIComponent(text)}">${icon('chat')}Enviar pedido</a>` : '<span class="mut">Sem WhatsApp cadastrado</span>'}</div>`;
    }));
    dialog(`<h2>Fechar compra</h2><p>O pagamento dentro do site ainda não existe. Envie o pedido a cada vendedor para combinar pagamento e envio.</p><p class="mut">Quando há envio, a mensagem leva seu nome e endereço. Confira antes de enviar.</p>${rows.join('')}`);
  } catch (e) { console.error(e); say('Não consegui montar o pedido. Confira a internet.'); }
}
document.addEventListener('change', e => { if (e.target.dataset?.seller) { shipping.set(e.target.dataset.seller, e.target.value); drawCart(); } });
document.addEventListener('submit', e => {
  if (e.target.id !== 'cepform') return; e.preventDefault();
  const v = e.target.cep.value.replace(/\D/g, '');
  if (v.length !== 8) return say('Digite um CEP com 8 números.');
  cep = v; drawCart();
});
const now = () => Date.now();

function need() {
  if (user) return true;
  if ($('#dlg').open) $('#dlg').close();
  go('editar-perfil'); say('Entre com o Google para continuar.');
  return false;
}
const failed = e => { console.error(e); say('Não foi possível salvar na nuvem. Confira a internet e tente de novo.'); };

// um documento por carrinho: unidades (com valor pago), foto e desejo
function putCar(b, k) {
  const u = units(k), ref = mine().collection('cars').doc(k);
  if (!u.length && !wish.has(k)) { photos.delete(k); b.delete(ref); return; }
  b.set(ref, { units: u, wish: wish.has(k), photo: photos.get(k) || null, row: byId.get(k)?.slice(0, 11) || own.get(k)?.row || null });
}
// a vitrine pública leva só modelo e quantidade, nunca o valor pago
const shelf = () => [...own].map(([k, o]) => ({ k, q: o.units.length }));
function change(k, mutate, extra) {
  if (!need()) return false;
  mutate();
  const b = fs.batch(); putCar(b, k); extra?.(b);
  if (profile) b.set(fs.collection('profiles').doc(user.uid), { shelf: shelf() }, { merge: true });
  b.commit().catch(failed); // sem internet, fica na fila e envia depois
  return true;
}
function chunks(ops) {
  for (let i = 0; i < ops.length; i += 100) { const b = fs.batch(); ops.slice(i, i + 100).forEach(f => f(b)); b.commit().catch(failed); }
}
function saveAll() {
  chunks([...new Set([...own.keys(), ...wish])].map(k => b => putCar(b, k)).concat(sales.map(s => b => b.set(mine().collection('sales').doc(s.id), s))));
  if (profile) fs.collection('profiles').doc(user.uid).set({ shelf: shelf() }, { merge: true }).catch(failed);
}
// junta uma cópia (arquivo ou versão antiga do app) sem apagar o que já está na conta
function restore(d) {
  for (const [k, o] of d.own) if (!own.has(k)) own.set(k, { units: o.units.map(u => ({ p: typeof u.p === 'number' ? u.p : null, d: Number(u.d) || now() })), row: o.row || null });
  for (const [k, v] of d.photos) if (!photos.has(k) && String(v).startsWith('data:image/')) photos.set(k, v);
  d.wish.forEach(k => wish.add(k));
  const have = new Set(sales.map(s => s.id));
  sales = sales.concat(d.sales.filter(s => !have.has(s.id)).map(s => ({ id: String(s.id), key: String(s.key), name: String(s.name), paid: typeof s.paid === 'number' ? s.paid : null, price: Number(s.price) || 0, date: Number(s.date) || now() })));
  saveAll();
}
// dados guardados no aparelho pela versão anterior, sem login
function importOld() {
  try { if (localStorage.getItem('migrado')) return; } catch { return; }
  const q = indexedDB.open('garagem', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('kv');
  q.onsuccess = () => {
    const g = q.result.transaction('kv').objectStore('kv').get('state');
    g.onsuccess = () => {
      if (g.result && confirm('Há uma coleção salva neste aparelho. Enviar para a sua conta?')) { restore(g.result); render(); }
      localStorage.setItem('migrado', '1');
    };
  };
}

function startCloud() {
  if (!window.firebase || !window.FIREBASE_CONFIG?.apiKey) return;
  firebase.initializeApp(FIREBASE_CONFIG);
  fs = firebase.firestore();
  fs.enablePersistence({ synchronizeTabs: true }).catch(() => {});
  firebase.auth().onAuthStateChanged(async u => {
    unsub.forEach(f => f()); unsub = [];
    user = u; role = ''; profile = null; cad = null; cep = ''; phone = ''; own = new Map(); wish = new Set(); photos = new Map(); sales = [];
    loaded = false; showMe();
    if (!u) { authReady = true; if ($('#dlg').open) $('#dlg').close(); return render(); }
    role = await myRole(u);
    const redraw = () => { if (!$('#dlg').open && !$('#sell')?.firstChild && !['home', 'scan', 'edit', 'user'].includes(tab) && !document.activeElement?.matches('input,textarea,select')) render(); };
    try {
      profile = (await fs.collection('profiles').doc(u.uid).get()).data() || null;
      phone = (await fs.collection('contacts').doc(u.uid).get()).data()?.whatsapp || '';
      cad = (await mine().collection('private').doc('cadastro').get()).data() || null;
      cep ||= cad?.cep || '';
      loaded = true;
    } catch (e) { console.error(e); }
    let first = true;
    unsub.push(mine().collection('cars').onSnapshot(q => {
      own = new Map(); wish = new Set(); photos = new Map();
      q.docs.forEach(d => { const c = d.data(); if (c.units.length) own.set(d.id, { units: c.units, row: c.row }); if (c.wish) wish.add(d.id); if (c.photo) photos.set(d.id, c.photo); });
      setCatalog([...own].filter(([k, o]) => !byId.has(k) && o.row).map(([, o]) => [...o.row]));
      // coleção é sempre pública: acerta a vitrine de quem a mantinha escondida (só com dados do servidor)
      if (profile && !q.metadata?.fromCache && JSON.stringify(profile.shelf || []) !== JSON.stringify(shelf())) {
        profile.shelf = shelf();
        fs.collection('profiles').doc(u.uid).set({ shelf: profile.shelf }, { merge: true }).catch(e => console.error(e));
      }
      redraw(); if (first) { first = false; importOld(); }
    }, failed));
    unsub.push(mine().collection('sales').onSnapshot(q => { sales = q.docs.map(d => d.data()); redraw(); }, failed));
    authReady = true; showMe();
    needsName() ? go('editar-perfil', true) : render();
  });
}
function showMe() {
  const m = $('#me');
  m.innerHTML = user ? avatar(profile?.photo || user.photoURL) : 'Entrar';
  m.setAttribute('href', profile?.username || 'editar-perfil');
  $('#gear').hidden = !can.moderate();
}

/* ---------- mercado ---------- */
const carOf = l => byId.get(l.key) || [l.key, l.name];
const thumb = l => l.img?.startsWith('data:image/') ? `<img src="${esc(l.img)}" alt="">` : pic(carOf(l), 320);
const adCard = l => `<div class="item"><button class="open" data-s="ad" data-id="${esc(l.id)}">${thumbBox(byId.get(l.key) || [], thumb(l))}<span class="txt"><b>${esc(l.name)}</b><span class="meta">${[l.cond, byId.get(l.key)?.[F.year]].filter(Boolean).map(v => `<span>${esc(v)}</span>`).join('')}</span><span class="price">${brl(Number(l.price))}</span></span></button><div class="acts">${l.seller === user?.uid ? '' : cartButton(l.id)}${byId.has(l.key) ? quickButtons(l.key) : ''}</div></div>`;
const adKeys = { year: a => byId.get(a.key)?.[F.year], name: a => a.name, price: a => a.price };
const ads = async q => (await q.get()).docs.map(d => ({ ...d.data(), id: d.id }));

async function marketView() {
  $('#view').innerHTML = fs ? `<h2>Mercado</h2><input id="mq" type="search" placeholder="Buscar anúncios" aria-label="Buscar anúncios" value="${esc(mq)}" style="width:100%">
    <div class="bar"><select id="mc" aria-label="Estado">${opts(CONDS.map(c => [c, c]), mcond, 'Qualquer estado')}</select>${viewToggle()}</div><div id="ads" class="cards"><p>Carregando anúncios…</p></div><div id="pager" class="pager" role="navigation" aria-label="Páginas"></div>`
    : '<p>O mercado precisa da configuração do Firebase (veja o LEIAME).</p>';
  if (!fs) return;
  // shortcut: busca nos 200 anúncios mais novos; paginar quando passar disso
  try { market = await ads(listings().orderBy('at', 'desc').limit(200)); drawAds(); }
  catch (e) { console.error(e); if ($('#ads')) $('#ads').innerHTML = '<p>Não consegui carregar os anúncios. Confira a internet.</p>'; }
}
function drawAds() {
  if (!$('#ads')) return;
  const w = norm(mq).split(/\s+/).filter(Boolean);
  const l = market.filter(a => (!mcond || a.cond === mcond) && w.every(x => norm(a.name + ' ' + (byId.get(a.key)?.s || '')).includes(x)));
  $('#ads').innerHTML = l.length ? paginate(sorted(l.map(a => ({ ...a, price: Number(a.price) })), adKeys)).map(adCard).join('') : (paginate([]), market.length ? empty('Nenhum anúncio encontrado', 'Mude a busca ou o estado da miniatura.') : empty('Ainda não há anúncios', 'Seja o primeiro: abra uma miniatura da sua garagem e toque em Anunciar.', '<a class="btn pri" data-link href="garagem">Ir para a garagem</a>'));
}
// quem está vendendo este carrinho
let offerData = { list: [], who: new Map(), cond: '', sort: 'low' };
async function offers(key) {
  const here = () => tab === 'car' && handle === key && $('#offers');
  if (!fs) return;
  try {
    const l = await ads(listings().where('key', '==', key).limit(60));
    const who = new Map(await Promise.all([...new Set(l.map(a => a.seller))].map(async id => [id, (await fs.collection('profiles').doc(id).get()).data() || {}])));
    if (!here()) return;
    offerData = { list: l.map(a => ({ ...a, price: Number(a.price) })), who, cond: '', sort: 'low' };
    if (!l.length) { $('#offers').innerHTML = '<p class="mut">Nenhum anúncio desta miniatura. Coloque na lista de desejos para achar depois.</p>'; return; }
    const v = offerData.list.map(a => a.price);
    $('#buyjump').innerHTML = `<span><small>A partir de</small><b>${brl(Math.min(...v))}</b></span><em>Ver ${plural(v.length, 'anúncio', 'anúncios')}</em>`;
    $('#buyjump').hidden = false;
    $('#offers').innerHTML = `<div class="stats"><p><b>${brl(Math.min(...v))}</b>menor preço</p><p><b>${brl(v.reduce((a, b) => a + b, 0) / v.length)}</b>preço médio</p><p><b>${brl(Math.max(...v))}</b>maior preço</p></div>
      <div class="row"><select id="ofcond" aria-label="Estado">${opts(CONDS.map(c => [c, c]), '', 'Qualquer estado')}</select><select id="ofsort" aria-label="Ordem"><option value="low">Menor preço</option><option value="high">Maior preço</option><option value="new">Mais recentes</option></select></div><div id="ofrows"></div>`;
    drawOffers();
  } catch (e) { console.error(e); if (here()) $('#offers').innerHTML = '<p class="mut">Não consegui carregar os vendedores.</p>'; }
}
function drawOffers() {
  const { list, who, cond, sort } = offerData;
  const by = { low: (a, b) => a.price - b.price, high: (a, b) => b.price - a.price, new: (a, b) => b.at - a.at }[sort];
  $('#ofrows').innerHTML = list.filter(a => !cond || a.cond === cond).sort(by).map(a => { const p = who.get(a.seller); return `<div class="seller offer">${avatar(p.photo)}<div class="sname"><b>${NAME.test(p.username) ? `<a data-link href="${esc(p.username)}">${esc(p.name || p.username)}</a>` : esc(p.name || 'Vendedor')}</b><small>${flag(p.city)}${esc(p.city)}</small></div><span class="price">${brl(a.price)}</span>
    <div class="cnd"><span class="tag">${esc(a.cond)}</span>${a.note ? `<small>${esc(a.note)}</small>` : ''}</div>
    <div class="obtns">${picCount(a) ? `<button data-s="photos" data-id="${esc(a.id)}">${icon('image')}Ver fotos (${picCount(a)})</button>` : '<small class="mut">Sem fotos</small>'}<button data-s="ad" data-id="${esc(a.id)}">${a.seller === user?.uid ? 'Gerenciar' : 'Detalhes'}</button>${a.seller === user?.uid ? '' : cartButton(a.id, 'pri')}</div></div>`; }).join('') || '<p class="mut">Nenhum anúncio nesse estado.</p>';
}
document.addEventListener('change', e => {
  if (e.target.id === 'ofcond') { offerData.cond = e.target.value; drawOffers(); }
  if (e.target.id === 'ofsort') { offerData.sort = e.target.value; drawOffers(); }
});
async function priceHistory(key) {
  const here = () => tab === 'car' && handle === key && $('#hist');
  if (!fs) return;
  // shortcut: até 500 vendas por carrinho; agregar no servidor quando passar disso
  try { const l = await ads(fs.collection('history').where('key', '==', key).limit(500)); if (here()) $('#hist').innerHTML = historyHtml(l); }
  catch (e) { console.error(e); if (here()) $('#hist').innerHTML = '<p class="mut">Não consegui carregar o histórico.</p>'; }
}

function dialog(html, cls = '') { const d = $('#dlg'); d.className = cls ? 'wide' : ''; d.innerHTML = closeX + `<div class="box ${cls}">${html}</div>`; if (!d.open) d.showModal(); }
// anúncio que sumiu (removido pela moderação): solta a unidade que apontava para ele
function unlink(id) {
  for (const [k, o] of own) if (o.units.some(u => u.l === id)) {
    change(k, () => setUnits(k, o.units.map(u => { if (u.l !== id) return u; const { l, ...rest } = u; return rest; })));
    if (tab === 'car' && handle === k) render();
  }
}

function sellForm(k, i) {
  if (!need()) return;
  const u = units(k)[i];
  if (u.l) return openAd(u.l);
  if (!profile?.username || !phone) { go('editar-perfil'); return say('Complete seu perfil com WhatsApp antes de anunciar.'); }
  if (!cadOk()) return askCad('Preencha seus dados de cadastro antes de anunciar.');
  $('#sell').innerHTML = `<form id="adform" class="stack" data-k="${esc(k)}" data-i="${i}"><label>Preço (R$)<input name="price" inputmode="decimal" required></label>
    <label>Estado da miniatura<select name="cond">${condOptions()}</select></label><label>Observações<textarea name="note" maxlength="500"></textarea></label>
    <label class="btn">${icon('camera')}Suas fotos (até ${MAXPICS})<input type="file" accept="image/*" multiple id="adpics" hidden></label><div id="picks" class="picks"></div>
    <p class="mut">Fotos do item real vendem mais. Sem elas, o anúncio mostra a imagem da wiki.</p><button class="pri">Publicar anúncio</button></form>`;
  picks = [];
  $('#sell').scrollIntoView();
}

async function openAd(id) {
  try {
    const d = await listings().doc(id).get();
    if (!d.exists) { if (!d.metadata.fromCache) unlink(id); return say('Este anúncio não existe mais.'); }
    const l = d.data();
    const p = (await fs.collection('profiles').doc(l.seller).get()).data() || {};
    const own_ = user?.uid === l.seller;
    dialog(`<div class="shot">${l.img?.startsWith('data:image/') ? `<img class="big" src="${esc(l.img)}" alt="">` : pic(carOf(l), 800, 'big')}</div><div><h2>${esc(l.name)}</h2>
      <p class="price">${brl(Number(l.price))}</p><p><span class="tag">${esc(l.cond)}</span> ${esc(l.note)}</p>${own_ ? '' : `<div class="row">${cartButton(id, 'pri')}</div>`}${picCount(l) ? `<div class="row"><button data-s="photos" data-id="${esc(id)}">${icon('image')}Ver fotos (${picCount(l)})</button></div>` : ''}${byId.has(l.key) ? `<p><a data-link href="${esc(l.key)}">Ver ficha e outros anúncios desta miniatura</a></p>` : ''}<div class="seller">${avatar(p.photo)}<div><b>${esc(p.name || 'Vendedor')}</b><small>${flag(p.city)}${esc(p.city)}</small></div></div>` +
      (own_ ? `<form id="priceform" class="row" data-id="${esc(id)}"><input name="price" inputmode="decimal" aria-label="Novo preço" value="${esc(String(l.price).replace('.', ','))}"><button>Mudar preço</button></form>
        <form id="soldform" class="row" data-id="${esc(id)}" data-k="${esc(l.key)}" data-cond="${esc(l.cond)}"><input name="price" inputmode="decimal" aria-label="Valor da venda" value="${esc(String(l.price).replace('.', ','))}"><button class="pri">Marcar como vendida</button></form><label><input type="checkbox" id="pubad" checked style="min-height:0"> Contar no histórico público de preços (sem seu nome)</label>
        <div class="row"><label class="btn">${icon('camera')}Trocar fotos<input type="file" accept="image/*" multiple id="repics" data-id="${esc(id)}" hidden></label><button data-s="unlist" data-id="${esc(id)}" data-k="${esc(l.key)}">Remover anúncio</button></div>`
      : `<div class="row"><button data-s="contact" data-u="${esc(l.seller)}" data-n="${esc(l.name)}">${icon('chat')}Falar no WhatsApp</button>${NAME.test(p.username) ? `<a class="btn" data-link href="${esc(p.username)}">Ver perfil</a>` : ''}</div><div id="contact"></div><button class="quiet" data-s="report" data-id="${esc(id)}">${icon('flag')}Denunciar anúncio</button>${can.moderate() ? `<div class="row"><button data-s="modremove" data-id="${esc(id)}">Remover anúncio (moderação)</button></div>` : ''}`) + '</div>', 'ad');
  } catch (e) { console.error(e); say('Não consegui abrir o anúncio.'); }
}
/* ---------- página pública: /nome-do-usuario ---------- */
let profileData = null;
function drawProfile() {
  if (!$('#sale') || !profileData) return;
  const { l, cars, own_ } = profileData, byPrice = sort.startsWith('price'), sale = sorted(l, adKeys);
  const shelfAll = sorted(cars, { year: x => x[0][F.year], name: x => x[0][F.name], price: x => ask(x[0]) });
  // só a aba aberta é paginada e desenhada
  const onShelf = !$('#shelf').hidden, shown = paginate(onShelf ? shelfAll : sale), shelfList = onShelf ? shown : [];
  $('#sale').innerHTML = onShelf ? '' : shown.map(adCard).join('') || `<p class="mut">${own_ ? 'Você não tem anúncios. <a data-link href="garagem">Abra uma miniatura da garagem</a> e toque em Anunciar.' : 'Nada à venda no momento.'}</p>`;
  $('#shelf').innerHTML = shelfList.map(([r, q]) => { const k = docId(r[0]); return `<div class="item"><a class="open" data-link href="${esc(k)}">${thumbBox(r)}<span class="txt"><b>${esc(r[F.name])}</b>${meta(r)}${byPrice ? `<span class="price"><small>a partir de</small>${brl(ask(r))}</span>` : ''}</span></a>${quick(k)}<span class="qty">${q}×</span></div>`; }).join('') || `<p class="mut">${byPrice && cars.length ? 'Nenhuma destas miniaturas está à venda.' : own_ ? 'Sua garagem está vazia.' : 'Nenhuma miniatura na coleção ainda.'}</p>`;
}
async function userView(name) {
  const here = () => tab === 'user' && handle === name;
  const view = $('#view');
  if (!fs) { view.innerHTML = '<p>Perfis precisam da configuração do Firebase (veja o LEIAME).</p>'; return; }
  view.innerHTML = '<p>Carregando perfil…</p>';
  try {
    const n = NAME.test(name) ? await fs.collection('usernames').doc(name).get() : null;
    if (!here()) return;
    if (!n?.exists) { view.innerHTML = '<h2>Página não encontrada</h2><p>Não existe usuário com esse endereço. <a href="catalogo" data-link>Ir para o catálogo</a>.</p>'; return; }
    const uid = n.data().uid;
    const p = (await fs.collection('profiles').doc(uid).get()).data() || {};
    const l = await ads(listings().where('seller', '==', uid).limit(100));
    // shortcut: conta até 1000 seguidores lendo os documentos; usar contagem do servidor quando passar disso
    const follows = fs.collection('follows');
    const [fans, ing] = await Promise.all(['to', 'by'].map(f => follows.where(f, '==', uid).limit(1000).get().then(q => q.docs, () => []))); // perfil abre mesmo se isto falhar
    if (!here()) return;
    const iFollow = !!user && fans.some(d => d.data().by === user.uid);
    const cars = (p.shelf || []).map(x => [byId.get(x.k), Number(x.q) || 0]).filter(x => x[0]);
    const own_ = user?.uid === uid;
    view.innerHTML = `<div class="hero">${avatar(p.photo)}<div class="who"><h2>${esc(p.name || name)}</h2>
      <div class="pstats"><p><b>${l.length}</b> à venda</p><p><b>${cars.reduce((a, x) => a + x[1], 0)}</b> coleção</p><p><b id="fans">${fans.length}</b> seguidores</p><p><b>${ing.length}</b> seguindo</p></div></div>
      <div class="bio"><p class="mut">@${esc(name)}</p>${p.city ? `<p>${flag(p.city)}${esc(p.city)}</p>` : ''}<p>${esc(p.bio)}</p></div>
      <div class="heroacts">${own_ ? `<div class="row"><a class="btn" data-link href="editar-perfil">${icon('pencil')}Editar perfil</a><button data-act="share">${icon('share')}Compartilhar</button></div>` : `<div class="row"><button data-s="follow" data-u="${esc(uid)}" aria-pressed="${iFollow}">${iFollow ? 'Seguindo' : 'Seguir'}</button><button class="pri" data-s="contact" data-u="${esc(uid)}">${icon('chat')}Falar no WhatsApp</button></div><div id="contact"></div>`}</div></div>
      <div class="tabs" role="tablist">${[['sale', 'tag', 'Anúncios'], ['shelf', 'car', 'Coleção']].map(([id, ic, t], i) => `<button role="tab" data-s="ptab" data-id="${id}" aria-selected="${!i}" aria-controls="${id}">${icon(ic)}${t}</button>`).join('')}</div>
      <div class="bar"><p></p>${viewToggle()}</div>
      <div id="sale" class="cards" role="tabpanel"></div><div id="shelf" class="cards" role="tabpanel" hidden></div><div id="pager" class="pager" role="navigation" aria-label="Páginas"></div>`;
    profileData = { l: l.map(a => ({ ...a, price: Number(a.price) })), cars, own_ };
    if (sort.startsWith('price')) await loadAsks();
    if (here()) drawProfile();
  } catch (e) { console.error(e); if (here()) view.innerHTML = '<p>Não consegui abrir o perfil. Confira a internet.</p>'; }
}

/* ---------- perfil ---------- */
// municípios do IBGE: a cidade só vale se escolhida da lista, e o estado vem junto
let towns = null;
const loadTowns = () => towns ||= fetch('https://servicodados.ibge.gov.br/api/v1/localidades/municipios')
  .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then(l => l.map(m => ({ n: m.nome, uf: m.microrregiao?.mesorregiao?.UF?.sigla || m['regiao-imediata']?.['regiao-intermediaria']?.UF?.sigla })))
  .catch(e => { towns = null; throw e; });
const cityLabel = t => `${t.n} - ${t.uf}`;
async function suggest(input) {
  const f = input.form, box = f.querySelector('#towns'), q = norm(input.value).trim();
  delete input.dataset.ok; f.uf.value = ''; f.querySelector('#ufflag').innerHTML = '';
  if (q.length < 2) { box.innerHTML = ''; return; }
  try {
    const all = await loadTowns();
    if (norm(input.value).trim() !== q) return;
    const hit = all.filter(t => norm(t.n).startsWith(q)).concat(all.filter(t => !norm(t.n).startsWith(q) && norm(t.n).includes(q))).slice(0, 8);
    box.innerHTML = hit.length ? hit.map(t => `<button type="button" data-s="town" data-v="${esc(cityLabel(t))}">${flag(cityLabel(t))}${esc(cityLabel(t))}</button>`).join('') : '<p class="mut">Nenhuma cidade com esse nome.</p>';
  } catch (e) { console.error(e); box.innerHTML = '<p class="mut">Não consegui carregar as cidades. Confira a internet.</p>'; }
}

/* ---------- cadastro privado: users/{uid}/private/cadastro, que só o dono lê ---------- */
const UFS = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
// CPF ou CNPJ (o CNPJ pode ter letras desde 2026), conferidos pelos dígitos verificadores
function docType(v) {
  const d = String(v).toUpperCase().replace(/[.\/\s-]/g, ''), cpf = /^\d{11}$/.test(d);
  if (!(cpf || /^[0-9A-Z]{12}\d{2}$/.test(d)) || /^(.)\1+$/.test(d)) return '';
  for (let n = d.length - 2; n < d.length; n++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += (d.charCodeAt(i) - 48) * (cpf ? n + 1 - i : (n - 1 - i) % 8 + 2);
    if ((sum % 11 < 2 ? 0 : 11 - sum % 11) !== +d[n]) return '';
  }
  return cpf ? 'cpf' : 'cnpj';
}
console.assert(docType('529.982.247-25') === 'cpf' && docType('11.222.333/0001-81') === 'cnpj' && docType('12.ABC.345/01DE-35') === 'cnpj' && !docType('111.111.111-11') && !docType('529.982.247-24'), 'docType');
const adult = birth => { const d = new Date(birth + 'T00:00'); d.setFullYear(d.getFullYear() + 18); return d <= new Date(); };
const cadOk = () => !!(cad && docType(cad.doc) && cad.name && cad.cep && cad.street && cad.number && cad.district && cad.city && UFS.includes(cad.uf));
const address = c => `${c.name}\n${c.street}, ${c.number}${c.complement ? ' - ' + c.complement : ''}\n${c.district} - ${c.city}/${c.uf}\nCEP ${c.cep.slice(0, 5)}-${c.cep.slice(5)}`;
function askCad(msg) { if ($('#dlg').open) $('#dlg').close(); go('editar-perfil'); say(msg); $('#cad')?.scrollIntoView(); }
function cadForm() {
  const c = cad || {}, field = (label, name, attrs = '') => `<label>${label}<input name="${name}" value="${esc(c[name])}" ${attrs}></label>`;
  return `<h3>Dados para comprar e vender</h3><p class="mut">Privados: só você vê. Seu nome e endereço vão ao vendedor quando você envia um pedido.</p><form id="cad" class="stack">
    ${field('Nome completo ou razão social', 'name', 'required maxlength="100" autocomplete="name"')}
    ${field('CPF ou CNPJ', 'doc', 'required maxlength="18" autocapitalize="characters" autocomplete="off"')}
    ${field('Data de nascimento (para CPF)', 'birth', 'type="date" autocomplete="bday"')}
    ${field('CEP', 'cep', 'required inputmode="numeric" maxlength="9" autocomplete="postal-code" placeholder="90000-000"')}
    ${field('Rua', 'street', 'required maxlength="100" autocomplete="address-line1"')}
    <div class="phone">${field('Número', 'number', 'required maxlength="10"')}${field('Complemento', 'complement', 'maxlength="60" autocomplete="address-line2"')}</div>
    ${field('Bairro', 'district', 'required maxlength="60"')}
    ${field('Cidade do endereço', 'city', 'required maxlength="60" autocomplete="address-level2"')}
    ${field('UF', 'uf', 'required maxlength="2" autocapitalize="characters" autocomplete="address-level1"')}
    <label class="check"><input type="checkbox" name="ok" required ${c.ok ? 'checked' : ''}>Autorizo o uso destes dados nas minhas compras e vendas na G164.</label>
    <button class="pri">Salvar dados</button></form>`;
}
// o CEP preenche o endereço (ViaCEP); se falhar, a pessoa digita
document.addEventListener('input', async e => {
  const f = e.target.form, zip = e.target.value.replace(/\D/g, '');
  if (f?.id !== 'cad' || e.target.name !== 'cep' || zip.length !== 8) return;
  try {
    const a = await (await fetch(`https://viacep.com.br/ws/${zip}/json/`)).json();
    if (f.elements.cep.value.replace(/\D/g, '') !== zip) return;
    if (a.erro) return say('CEP não encontrado. Confira o número.');
    for (const [k, v] of [['street', a.logradouro], ['district', a.bairro], ['city', a.localidade], ['uf', a.uf]]) if (v) f.elements[k].value = v;
  } catch (err) { console.error(err); say('Não consegui buscar o CEP. Preencha o endereço à mão.'); }
});
document.addEventListener('submit', e => {
  const f = e.target; if (f.id !== 'cad') return;
  e.preventDefault(); if (!need()) return;
  const v = Object.fromEntries(['name', 'doc', 'birth', 'cep', 'street', 'number', 'complement', 'district', 'city', 'uf'].map(k => [k, f.elements[k].value.trim()]));
  v.doc = v.doc.toUpperCase().replace(/[^0-9A-Z]/g, ''); v.cep = v.cep.replace(/\D/g, ''); v.uf = v.uf.toUpperCase();
  const type = docType(v.doc);
  if (!type) return say('Confira o CPF ou CNPJ: os números não batem.');
  if (type === 'cpf' && !(v.birth && adult(v.birth))) return say('Informe a data de nascimento. É preciso ter 18 anos para comprar e vender.');
  if (type === 'cnpj') v.birth = '';
  if (v.cep.length !== 8) return say('Digite um CEP com 8 números.');
  if (!UFS.includes(v.uf)) return say('Confira a UF. Exemplo: RS.');
  if (['name', 'street', 'number', 'district', 'city'].some(k => !v[k])) return say('Preencha todos os campos do endereço.');
  cad = { ...v, ok: now() }; cep = v.cep;
  mine().collection('private').doc('cadastro').set(cad).catch(failed);
  say('Dados salvos.');
});

/* ---------- página inicial: slides (Firestore) e vistos recentemente (neste aparelho) ---------- */
const SLOTS = ['1', '2', '3', '4', '5'], MAXSLIDE = 700000; // o mesmo limite das regras
let slides = null; // [{n, img, alt, link}]
// endereço digitado -> https completo ('' = sem link, null = não aceito); "mercado" vira a página do site
function slideLink(v) {
  v = String(v ?? '').trim();
  if (!v) return '';
  try { const u = new URL(v, document.baseURI); return u.protocol === 'https:' && u.href.length <= 500 ? u.href : null; } catch { return null; }
}
console.assert(slideLink('javascript:alert(1)') === null && slideLink('http://a.com') === null && slideLink(' ') === '' && slideLink('https://a.com/x') === 'https://a.com/x');
function slideTag(x, i) {
  const img = `<img src="${esc(x.img)}" alt="${esc(x.alt || `Destaque ${i + 1}`)}">`, to = slideLink(x.link);
  if (!to) return img;
  return `<a href="${esc(to)}" ${to.startsWith(document.baseURI) ? 'data-link' : 'target="_blank" rel="noopener"'}>${img}</a>`;
}
async function loadSlides() {
  if (!fs) return [];
  if (!slides) slides = (await fs.collection('slides').get()).docs.map(d => ({ ...d.data(), n: d.id }))
    .filter(x => SLOTS.includes(x.n) && String(x.img).startsWith('data:image/jpeg;base64,')).sort((a, b) => a.n - b.n);
  return slides;
}
const goSlide = i => { const t = $('#track'); t.scrollTo({ left: i * t.clientWidth, behavior: 'smooth' }); };
async function drawSlides() {
  let l = [];
  try { l = await loadSlides(); } catch (e) { console.error(e); }
  const el = $('#slider');
  if (tab !== 'home' || !el || !l.length) return;
  el.innerHTML = `<div id="track" tabindex="0" aria-label="Destaques">${l.map(slideTag).join('')}</div>${l.length > 1 ? `<div class="dots">${l.map((x, i) => `<button data-s="slide" data-i="${i}" aria-label="Slide ${i + 1}" aria-current="${!i}"></button>`).join('')}</div>` : ''}`;
  $('#track').addEventListener('scroll', e => { const i = Math.round(e.target.scrollLeft / e.target.clientWidth); el.querySelectorAll('.dots button').forEach((b, n) => b.setAttribute('aria-current', n === i)); }, { passive: true });
}
function homeView() {
  const seen = recent().filter(k => byId.has(k)).slice(0, 6);
  $('#view').innerHTML = `<h2 class="sr">Início</h2><div id="slider"><div class="banner"><p>Identifique, guarde e venda suas miniaturas</p><a class="btn" data-link href="escanear">${icon('camera')}Escanear cartela</a></div></div>
    <div class="shead"><div><h2>Vistos recentemente</h2><p class="mut">As últimas miniaturas que você abriu</p></div><a data-link href="catalogo">Ver catálogo ›</a></div>
    ${seen.length ? `<div class="seen">${seen.map(k => { const r = byId.get(k); return `<a data-link href="${esc(k)}"><span class="th">${pic(r, 800)}</span><b>${esc(r[F.name])}</b></a>`; }).join('')}</div>` : '<p class="mut">Abra uma miniatura no catálogo e ela aparece aqui.</p>'}`;
  drawSlides();
}
async function slideAdmin() {
  let l;
  try { slides = null; l = await loadSlides(); }
  catch (e) { console.error(e); if ($('#slides')) $('#slides').innerHTML = '<p>Não consegui ler os slides. Publique as regras novas no Firebase e abra de novo.</p>'; return; }
  if (!$('#slides')) return;
  $('#slides').innerHTML = SLOTS.map(n => { const x = l.find(s => s.n === n);
    return `<div class="slot"><b>Slide ${n}</b>${x ? `<img src="${esc(x.img)}" alt="">` : '<p class="mut">Vazio</p>'}<input data-alt="${n}" maxlength="120" placeholder="Descrição da imagem" aria-label="Descrição da imagem do slide ${n}" value="${esc(x?.alt || '')}"><input data-url="${n}" type="url" maxlength="500" placeholder="Link ao clicar (opcional)" aria-label="Link do slide ${n}" value="${esc(x?.link || '')}">
      <div class="row"><label class="btn">${icon('image')}${x ? 'Trocar imagem' : 'Escolher imagem'}<input type="file" accept="image/*" data-slide="${n}" hidden></label>${x ? `<button data-s="unslide" data-n="${n}">Remover</button>` : ''}</div></div>`; }).join('');
}
document.addEventListener('change', async e => {
  const t = e.target, n = t.dataset?.slide || t.dataset?.alt || t.dataset?.url;
  if (!n || !SLOTS.includes(n)) return;
  const doc = fs.collection('slides').doc(n), alt = $(`[data-alt="${n}"]`).value.trim();
  const link = slideLink($(`[data-url="${n}"]`).value);
  if (link === null) return say('Link não aceito. Use um endereço que comece com https:// ou uma página do site, como mercado.');
  if (!t.dataset.slide) {
    const part = t.dataset.alt ? { alt } : { link };
    if (slides?.some(x => x.n === n)) doc.set(part, { merge: true }).then(() => { Object.assign(slides.find(x => x.n === n) || {}, part); if (t.dataset.url) t.value = link; say('Salvo.'); }, failed);
    return;
  }
  const file = t.files[0];
  if (!file) return;
  let img;
  try { img = await shrink(file, 1600); if (img.length > MAXSLIDE) img = await shrink(file, 1000); }
  catch { return say('Não consegui abrir essa imagem. Tente uma foto JPG ou PNG.'); }
  if (img.length > MAXSLIDE) return say('Essa imagem é pesada demais. Tente outra.');
  doc.set(link ? { img, alt, link } : { img, alt }).then(() => { say(`Slide ${n} salvo.`); slideAdmin(); }, failed);
});

/* tudo que é de administração fica aqui; as regras do Firestore é que protegem os dados */
function adminView() {
  const view = $('#view');
  if (fs && !authReady) { view.innerHTML = '<p role="status">Carregando…</p>'; return; }
  if (!can.moderate()) { view.innerHTML = empty('Área restrita', 'Só moderadores e o administrador entram aqui.', '<a class="btn pri" data-link href="catalogo">Ver catálogo</a>'); return; }
  view.innerHTML = `<h2>Administração</h2><h3>Catálogo</h3><p class="mut">Versão ${esc(version)}. O site atualiza sozinho toda semana. O botão busca neste aparelho a versão mais recente já publicada.</p><div class="row"><button data-act="update">Atualizar catálogo</button></div>
    ${role === 'admin' ? '<h3>Slides da página inicial</h3><p class="mut">Até 5 imagens deitadas, de preferência 1600 × 600. Aparecem para todos.</p><div id="slides"><p class="mut">Carregando…</p></div>' : ''}<h3>Denúncias</h3><div id="reports"></div>${role === 'admin' ? `<h3>Equipe</h3><p class="mut">Colaborador usa foto própria. Moderador também remove anúncios e vê as denúncias.</p>
    <form id="roleform" class="stack"><label>E-mail do Google da pessoa<input name="email" type="email" required></label><label>Nível<select name="level"><option value="colaborador">Colaborador</option><option value="moderador">Moderador</option></select></label><button class="pri">Dar função</button></form><div id="team"></div>` : ''}`;
  if (role === 'admin') { slideAdmin(); teamList(); }
  reportList();
}

function editView() {
  const view = $('#view');
  if (!fs) { view.innerHTML = '<p>O login precisa da configuração do Firebase (veja o LEIAME).</p>'; return; }
  if (!authReady) { view.innerHTML = '<p>Carregando…</p>'; return; }
  if (!user) { view.innerHTML = '<h2>Entrar</h2><p>Entre para salvar sua coleção, anunciar e falar com vendedores. O login é feito pelo Google; o site não recebe nem guarda sua senha.</p><button class="pri" data-s="login">Entrar com o Google</button>'; return; }
  if (!loaded) { view.innerHTML = '<p>Não consegui carregar seu perfil. Confira a internet e recarregue a página.</p><button data-s="logout">Sair</button>'; return; }
  const p = profile || { name: user.displayName || '' };
  const town = / - [A-Z]{2}$/.test(p.city || '') ? p.city : ''; // cidade digitada antes precisa ser escolhida de novo
  newPhoto = null;
  view.innerHTML = `<h2>${p.username ? 'Editar perfil' : 'Crie seu perfil'}</h2>${role ? `<p class="mut">Nível: ${ROLES[role]}</p>` : ''}<form id="pf" class="stack">
    <div class="row photorow"><span id="myphoto">${avatar(p.photo || user.photoURL)}</span><label class="btn">${icon('camera')}Trocar foto de perfil<input type="file" accept="image/*" id="avatarfile" hidden></label><button type="button" data-s="gphoto">Usar foto do Google</button></div>
    <label>Nome de usuário<span class="handle"><span>${esc(location.host + BASE)}</span><input name="username" required maxlength="20" autocapitalize="none" autocomplete="off" spellcheck="false" value="${esc(p.username)}" ${p.username ? 'disabled' : ''}></span></label>
    <p class="mut">${p.username ? 'O nome de usuário não pode ser mudado.' : '3 a 20 letras minúsculas, números, - ou _. Não dá para mudar depois.'}</p>
    <label>Nome público<input name="name" required maxlength="60" value="${esc(p.name)}"></label>
    <label>Sobre você<textarea name="bio" maxlength="300">${esc(p.bio)}</textarea></label>
    <label>Cidade<input name="city" autocomplete="off" placeholder="Digite e escolha na lista" value="${esc(town)}" ${town ? 'data-ok="1"' : ''}></label><div id="towns" class="stack"></div>
    <label>Estado<span class="uf"><span id="ufflag">${flag(town)}</span><input name="uf" disabled value="${esc(town.slice(-2))}"></span></label>
    <div class="phone"><label>DDD<input name="ddd" inputmode="numeric" maxlength="2" placeholder="51" value="${esc(phone.slice(2, 4))}"></label><label>Celular<input name="cel" inputmode="numeric" maxlength="10" placeholder="99999-9999" value="${esc(phone.slice(4))}"></label></div>
    <p class="mut">Só quem entrou com o Google consegue ver seu número, ao pedir contato.</p>
    <p class="mut">Sua coleção aparece no perfil para todos, sem os valores pagos.</p>
    <button class="pri">${p.username ? 'Salvar perfil' : 'Criar perfil'}</button></form>
    ${p.username ? cadForm() : ''}${aiBox()}<h3>Conta</h3><div class="row"><button data-s="logout">${icon('out')}Sair</button><button data-s="erase">${icon('trash')}Excluir minha conta</button></div>`;
}

let newPhoto = null; // foto escolhida e ainda não salva
function pickPhoto(url) { newPhoto = url; $('#myphoto').innerHTML = avatar(url); say('Toque em Salvar para usar esta foto.'); }
document.addEventListener('change', async e => {
  if (e.target.id !== 'avatarfile' || !e.target.files[0]) return;
  try { // recorte quadrado de 256 px
    const img = await createImageBitmap(e.target.files[0]), side = Math.min(img.width, img.height), c = document.createElement('canvas');
    c.width = c.height = 256;
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    pickPhoto(c.toDataURL('image/jpeg', .85));
  } catch { say('Não consegui abrir essa imagem. Tente uma foto em JPG ou PNG.'); }
});

async function saveProfile(f) {
  const isNew = !profile?.username, username = isNew ? f.username.value.trim().toLowerCase() : profile.username;
  const ddd = f.ddd.value.replace(/\D/g, ''), cel = f.cel.value.replace(/\D/g, '');
  if (isNew && (!NAME.test(username) || RESERVED.includes(username) || byId.has(username))) return say('Use de 3 a 20 caracteres: letras minúsculas, números, - ou _.');
  if ((ddd || cel) && !(/^[1-9][1-9]$/.test(ddd) && /^9\d{8}$/.test(cel))) return say('Confira o DDD (2 dígitos) e o celular (9 dígitos, começando com 9).');
  if (f.city.value.trim() && !f.city.dataset.ok) return say('Escolha a cidade na lista de sugestões.');
  const next = { username, name: f.name.value.trim(), city: f.city.value.trim(), bio: f.bio.value.trim(), photo: newPhoto ?? (profile?.photo || user.photoURL || '') };
  next.shelf = shelf();
  const wa = ddd ? '55' + ddd + cel : '';
  const ref = fs.collection('usernames').doc(username), c = fs.collection('contacts').doc(user.uid);
  const button = f.querySelector('button.pri'); button.disabled = true;
  try {
    const b = fs.batch();
    if (isNew) {
      const taken = await ref.get();
      if (taken.exists && taken.data().uid !== user.uid) { button.disabled = false; return say('Esse nome já está em uso. Escolha outro.'); }
      if (!taken.exists) b.set(ref, { uid: user.uid });
    }
    b.set(fs.collection('profiles').doc(user.uid), next);
    wa ? b.set(c, { whatsapp: wa }) : b.delete(c);
    const sent = b.commit();
    // nome novo só vale quando o servidor confirma; o resto fica na fila se faltar internet
    isNew ? await sent : sent.catch(failed);
  } catch (e) { console.error(e); button.disabled = false; return say('Não consegui salvar. O nome pode já estar em uso, ou faltou internet.'); }
  profile = next; phone = wa; showMe(); go(username); say('Perfil salvo.');
}

async function teamList() {
  try {
    const l = (await fs.collection('roles').get()).docs;
    if ($('#team')) $('#team').innerHTML = l.map(d => `<div class="bar"><p>${esc(d.id)}<br><small>${esc(ROLES[d.data().role] || '')}</small></p><button data-s="unrole" data-e="${esc(d.id)}">Retirar função</button></div>`).join('') || '<p class="mut">Ninguém além de você.</p>';
  } catch (e) { console.error(e); if ($('#team')) $('#team').innerHTML = '<p>Não consegui carregar a equipe. Confira se as regras novas foram publicadas no Firebase.</p>'; }
}
async function reportList() {
  try {
    const l = (await fs.collection('reports').limit(50).get()).docs;
    if ($('#reports')) $('#reports').innerHTML = l.map(d => `<div class="row"><button data-s="ad" data-id="${esc(d.data().ad)}">Ver anúncio</button><button data-s="dismiss" data-id="${esc(d.id)}">Dispensar</button></div>`).join('') || '<p class="mut">Nenhuma denúncia.</p>';
  } catch (e) { console.error(e); if ($('#reports')) $('#reports').innerHTML = '<p>Não consegui carregar as denúncias.</p>'; }
}

async function erase() {
  await user.reauthenticateWithPopup(new firebase.auth.GoogleAuthProvider());
  const refs = [];
  for (const q of [listings().where('seller', '==', user.uid), mine().collection('cars'), mine().collection('sales'), fs.collection('follows').where('by', '==', user.uid), fs.collection('follows').where('to', '==', user.uid)]) (await q.get()).docs.forEach(d => refs.push(d.ref));
  refs.push(fs.collection('contacts').doc(user.uid), mine().collection('private').doc('cadastro'));
  (await listings().where('seller', '==', user.uid).get()).docs.forEach(d => { for (let i = 0; i < MAXPICS; i++) refs.push(photosOf(d.id).doc(String(i))); });
  unsub.forEach(f => f()); unsub = [];
  for (let i = 0; i < refs.length; i += 400) { const b = fs.batch(); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit(); }
  // perfil e nome saem juntos, senão as regras recusam
  const last = fs.batch(); last.delete(fs.collection('profiles').doc(user.uid));
  if (profile?.username) last.delete(fs.collection('usernames').doc(profile.username));
  await last.commit();
  await user.delete();
  say('Conta excluída.');
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-s]'); if (!t) return;
  const { s, id, u, k, i } = t.dataset;
  if (s === 'login') firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(err => { console.error(err); say('Não foi possível entrar. Permita a janela do Google e tente de novo.'); });
  else if (s === 'gphoto') pickPhoto(user.photoURL || '');
  else if (s === 'logout') firebase.auth().signOut();
  else if (s === 'sell') sellForm(handle, +i);
  else if (s === 'ad') openAd(id);
  else if (s === 'photos') openPhotos(id);
  else if (s === 'shot') {
    const all = [...document.querySelectorAll('[data-s=shot]')];
    all.forEach(x => x.setAttribute('aria-pressed', x === t));
    $('#shown').src = t.querySelector('img').src; $('#shown').alt = `Foto ${+i + 1} de ${all.length}`;
  }
  else if (s === 'unpick') { picks.splice(+i, 1); drawPicks(); }
  else if (s === 'cart') toggleCart(id);
  else if (s === 'uncart') { toggleCart(id); cartData = cartData.map(g => ({ ...g, items: g.items.filter(l => l.id !== id) })).filter(g => g.items.length); drawCart(); }
  else if (s === 'checkout') checkout();
  else if (s === 'follow') {
    if (!need()) return;
    const on = t.getAttribute('aria-pressed') !== 'true', ref = fs.collection('follows').doc(user.uid + '_' + u);
    t.disabled = true;
    try {
      await (on ? ref.set({ by: user.uid, to: u, at: now() }) : ref.delete());
      t.setAttribute('aria-pressed', on); t.textContent = on ? 'Seguindo' : 'Seguir';
      $('#fans').textContent = +$('#fans').textContent + (on ? 1 : -1);
    } catch (err) { failed(err); }
    t.disabled = false;
  }
  else if (s === 'ptab') {
    document.querySelectorAll('[data-s=ptab]').forEach(x => x.setAttribute('aria-selected', x === t));
    ['sale', 'shelf'].forEach(x => $('#' + x).hidden = x !== id);
    page = 1; drawProfile();
  }
  else if (s === 'town') { const f = t.closest('form'); f.city.value = t.dataset.v; f.city.dataset.ok = '1'; f.uf.value = t.dataset.v.slice(-2); f.querySelector('#ufflag').innerHTML = flag(t.dataset.v); f.querySelector('#towns').innerHTML = ''; }
  else if (s === 'contact') {
    if (!need()) return;
    try {
      const n = (await fs.collection('contacts').doc(u).get()).data()?.whatsapp;
      if (!n) return say('O vendedor não informou WhatsApp.');
      t.closest('dialog, .hero').querySelector('#contact').innerHTML = `<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${esc(n.replace(/\D/g, ''))}?text=${encodeURIComponent(t.dataset.n ? 'Olá! Vi seu anúncio na G164: ' + t.dataset.n : 'Olá! Vi seu perfil na G164.')}">Abrir conversa com ${esc(n)}</a>`;
    } catch (err) { failed(err); }
  }
  else if (s === 'report') { if (need()) fs.collection('reports').add({ ad: id, by: user.uid, at: now() }).then(() => say('Denúncia enviada.'), failed); }
  else if (s === 'unlist') {
    const list = units(k).map(x => { if (x.l !== id) return x; const { l, ...rest } = x; return rest; });
    if (change(k, () => setUnits(k, list), b => dropListing(b, id))) { $('#dlg').close(); render(); }
  }
  else if (s === 'slide') goSlide(+t.dataset.i);
  else if (s === 'unslide' && confirm(`Remover o slide ${t.dataset.n}?`)) fs.collection('slides').doc(t.dataset.n).delete().then(slideAdmin, failed);
  else if (s === 'unrole') fs.collection('roles').doc(t.dataset.e).delete().then(teamList, failed);
  else if (s === 'dismiss') fs.collection('reports').doc(id).delete().then(reportList, failed);
  else if (s === 'modremove' && confirm('Remover este anúncio de outra pessoa?')) (() => { const b = fs.batch(); dropListing(b, id); return b.commit(); })().then(() => { $('#dlg').close(); render(); say('Anúncio removido.'); }, failed);
  else if (s === 'erase' && confirm('Apagar coleção, vendas, anúncios e perfil? Não dá para desfazer.')) erase().catch(failed);
});

document.addEventListener('submit', async e => {
  const f = e.target; if (!['pf', 'adform', 'priceform', 'soldform', 'roleform'].includes(f.id)) return;
  e.preventDefault(); if (!need()) return;
  if (f.id === 'roleform') {
    const email = f.email.value.trim().toLowerCase(), level = f.level.value;
    if (!/^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(email)) return say('Confira o e-mail. Exemplo: nome@gmail.com.');
    fs.collection('roles').doc(email).set({ role: level }).then(() => { f.reset(); teamList(); say('Função salva. Vale quando a pessoa abrir o site de novo.'); }, failed);
    return;
  }
  if (f.id === 'pf') return saveProfile(f);
  const price = money(f.price.value);
  if (!price) return say('Digite um preço maior que zero.');
  if (f.id === 'adform') {
    const { k, i } = f.dataset, ref = listings().doc(), list = units(k).map(x => ({ ...x }));
    list[+i].l = ref.id;
    const ad = { seller: user.uid, key: k, name: byId.get(k)[F.name], price, cond: f.cond.value, note: f.note.value.trim(), img: picks[0]?.thumb || (can.photo() && photos.get(k)) || '', pics: picks.length, at: now() };
    if (change(k, () => setUnits(k, list), b => { b.set(ref, ad); picks.forEach((x, n) => b.set(photosOf(ref.id).doc(String(n)), { img: x.full })); })) { picks = []; $('#dlg').close(); render(); say('Anúncio publicado.'); }
  } else if (f.id === 'priceform') {
    listings().doc(f.dataset.id).update({ price }).then(() => { $('#dlg').close(); render(); say('Preço alterado.'); }, failed);
  } else {
    const { id, k } = f.dataset, list = units(k).map(x => ({ ...x })), n = list.findIndex(x => x.l === id);
    if (n < 0) return say('Esta miniatura não está mais na sua garagem. Remova o anúncio.');
    const [gone] = list.splice(n, 1);
    const sale = { id: fs.collection('history').doc().id, key: k, name: byId.get(k)?.[F.name] || k, paid: gone.p, price, date: now(), cond: f.dataset.cond, h: $('#pubad').checked && price < 1000000 };
    if (change(k, () => { setUnits(k, list); sales = [...sales, sale]; }, b => { b.set(mine().collection('sales').doc(sale.id), sale); if (sale.h) publish(b, sale); dropListing(b, id); })) { $('#dlg').close(); render(); say('Venda registrada.'); }
  }
});
document.addEventListener('input', e => { if (e.target.name === 'city') suggest(e.target); });
document.addEventListener('input', e => { if (e.target.id === 'mq') { mq = e.target.value; page = 1; drawAds(); } });
document.addEventListener('change', e => { if (e.target.id === 'mc') { mcond = e.target.value; page = 1; drawAds(); } });
