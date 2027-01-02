// login, sincronização, perfis e mercado. Usa as variáveis do index.html.
let fs = null, user = null, profile = null, cad = null, unsub = [], market = [], mq = '', mcond = '', authReady = false, loaded = false, orders = [];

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
const RESERVED = ['carrinho', 'garagem', 'escanear', 'mercado', 'vendidos', 'editar-perfil', 'catalogo', 'cadastro', 'admin', 'pedidos', 'perfil', 'login', 'sair', 'index', 'config', 'social', 'manifest', 'ajuda'];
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
// chave da leitura por IA: fica na conta, só o dono lê. Vai direto ao servidor (REST) porque o
// Firestore do site guarda no navegador tudo o que lê (modo offline).
// se a verificação falhar (bloqueador de anúncios, chave não registrada), segue sem ela; quem barra é o Firebase
async function appToken() {
  if (!window.APPCHECK_KEY) return {};
  try { return { 'X-Firebase-AppCheck': (await firebase.appCheck().getToken()).token }; } catch (e) { console.warn(e); return {}; }
}
// sair: o Firebase guarda no navegador uma cópia dos dados da conta; ela é apagada na recarga
const markWipe = () => { try { localStorage.setItem('wipe', '1'); } catch {} };
async function logOut() {
  const sent = await Promise.race([fs.waitForPendingWrites().then(() => true, () => false), new Promise(r => setTimeout(r, 4000, false))]);
  if (!sent && !confirm('Há alterações que ainda não foram enviadas (sem internet?). Se sair agora, elas se perdem. Sair mesmo assim?')) return;
  markWipe();
  await firebase.auth().signOut();
  location.reload();
}
async function aiRest(init = {}) {
  const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents/users/${user.uid}/settings/ia`;
  const res = await fetch(url, { ...init, cache: 'no-store', headers: { authorization: 'Bearer ' + await user.getIdToken(), ...await appToken() } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('chave de IA: ' + res.status);
  const f = (await res.json()).fields || {};
  return { key: f.key?.stringValue || '', model: f.model?.stringValue || '' };
}
const saveAi = ({ key, model }) => aiRest({ method: 'PATCH', body: JSON.stringify({ fields: { key: { stringValue: key }, model: { stringValue: model } } }) });
// versões antigas guardavam a chave no navegador: sobe para a conta (se ela não tiver) e apaga
const dropAi = () => { try { localStorage.removeItem('key'); localStorage.removeItem('model'); } catch {} };
async function loadApp() {
  const uid = user.uid, ref = mine().collection('settings').doc('app');
  const saved = (await ref.get()).data() || {};
  if (user?.uid !== uid) return;
  // o que ficou no navegador (antes do login) entra na conta; o carrinho soma, o resto a conta vence
  const local = Object.fromEntries(KEPT.map(k => [k, pref(k)]).filter(x => x[1]));
  const list = v => { try { return JSON.parse(v || '[]'); } catch { return []; } };
  const cart = [...new Set([...list(saved.cart), ...list(local.cart)])], next = { ...local, ...saved };
  if (cart.length) next.cart = JSON.stringify(cart);
  if (Object.keys(local).length) await ref.set(next, { merge: true });
  mem = next; acct = (k, v) => ref.set({ [k]: v }, { merge: true }).catch(e => console.error(e));
  try { KEPT.forEach(k => localStorage.removeItem(k)); } catch {}
  applyKept();
}
// ao sair, o que é da conta sai da tela
function leaveAccount() { if (!acct) return; acct = null; mem = {}; applyKept(); }
async function loadAi() {
  const uid = user.uid;
  let d = await aiRest();
  if (!d && pref('key')) d = await saveAi({ key: pref('key'), model: pref('model') });
  dropAi();
  if (user?.uid === uid) ai = { key: d?.key || '', model: d?.model || '' };
}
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

/* ---- carrinho de compras (na conta; sem login, no navegador) ---- */
let cartIds = [], cep = '', cartData = []; const shipping = new Map();
try { const v = JSON.parse(localStorage.getItem('cart')); if (Array.isArray(v)) cartIds = v.filter(x => typeof x === 'string'); } catch {}
function saveCart() { keep('cart', JSON.stringify(cartIds)); showCart(); }
function setCart(v) { cartIds = v.filter(x => typeof x === 'string'); showCart(); }
function showCart() { const c = $('#cartcount'); c.textContent = cartIds.length; c.hidden = !cartIds.length; }
const inCart = id => cartIds.includes(id);
const cartButton = (id, cls = '') => `<button class="${cls}" data-s="cart" data-id="${esc(id)}" aria-pressed="${inCart(id)}" aria-label="${inCart(id) ? 'Tirar do carrinho' : 'Colocar no carrinho'}">${icon('cart')}${cls ? (inCart(id) ? 'No carrinho' : 'Comprar') : ''}</button>`;
function toggleCart(id) {
  inCart(id) ? cartIds = cartIds.filter(x => x !== id) : cartIds.push(id);
  saveCart(); inCart(id) ? say('Foi para o carrinho.', ['carrinho', 'Ver carrinho']) : say('Saiu do carrinho.');
  document.querySelectorAll(`[data-s=cart][data-id="${id}"]`).forEach(x => x.outerHTML = cartButton(id, x.className));
}
// frete: cotado na SuperFrete pelo servidor (FRETE_URL); sem ele, valores simulados
function simulated(zip, count) {
  const z = +zip[0], pac = 18 + z * 2 + (count - 1) * 2.5;
  return { pac: ['PAC', pac, 5 + z], sedex: ['SEDEX', pac * 1.7, 2 + Math.ceil(z / 3)] };
}
const WAYS = { pac: 'PAC', sedex: 'SEDEX', mini: 'Mini Envios', jadlog: 'Jadlog', loggi: 'Loggi', jt: 'J&T' };
const quotes = new Map();
async function frete(route, body) {
  const headers = { 'content-type': 'application/json' };
  if (user) Object.assign(headers, { authorization: 'Bearer ' + await user.getIdToken() }, await appToken());
  const res = await fetch(`${window.FRETE_URL}/${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'O servidor de frete não respondeu.');
  return data;
}
// devolve { list } pronto, { error } ou null enquanto carrega (e redesenha o carrinho quando chega)
function quoteFor(g) {
  if (cep.length !== 8) return null;
  if (!window.FRETE_URL) return { list: simulated(cep, g.items.length) };
  const from = g.items.find(l => l.zip)?.zip, key = `${from}-${cep}-${g.items.length}`, old = quotes.get(g.seller);
  if (old?.key === key) return old.list || old.error ? old : null;
  if (!from) return { error: 'O vendedor ainda não informou o CEP de envio.' };
  const q = { key }; quotes.set(g.seller, q);
  frete('quote', { from, to: cep, count: g.items.length, seller: g.seller })
    .then(list => Object.keys(list).length ? q.list = list : q.error = 'Nenhuma transportadora atende esse CEP.')
    .catch(e => { console.error(e); q.error = 'Não consegui cotar o frete. Toque em Calcular para tentar de novo.'; })
    .finally(() => { if (tab === 'cart') drawCart(); });
  return null;
}
const wayOf = (g, list) => list[shipping.get(g.seller)] ? shipping.get(g.seller) : Object.keys(list)[0];
function totals() {
  let items = 0, ship = 0, pending = false;
  for (const g of cartData) {
    items += g.items.reduce((a, l) => a + l.price, 0);
    const q = quoteFor(g);
    q?.list ? ship += q.list[wayOf(g, q.list)][1] : pending = true;
  }
  return { items, ship, pending };
}
async function cartView() {
  const view = $('#view');
  if (!fs) { view.innerHTML = '<p>O carrinho precisa da configuração do Firebase (veja o LEIAME).</p>'; return; }
  view.innerHTML = '<p>Carregando o carrinho…</p>';
  try {
    const found_ = await Promise.all(cartIds.map(async id => ({ id, d: await listings().doc(id).get() })));
    const gone = found_.filter(x => x.d.data()?.reserved || (!x.d.exists && !x.d.metadata?.fromCache)).map(x => x.id);
    if (gone.length) { cartIds = cartIds.filter(x => !gone.includes(x)); saveCart(); say(`${gone.length} anúncio(s) não estão mais à venda e saíram do carrinho.`); }
    const items = found_.filter(x => x.d.exists && !x.d.data().reserved).map(x => ({ ...x.d.data(), id: x.id, price: Number(x.d.data().price) }));
    const sellers = [...new Set(items.map(l => l.seller))];
    cartData = await Promise.all(sellers.map(async seller => ({ seller, p: (await fs.collection('profiles').doc(seller).get()).data() || {}, items: items.filter(l => l.seller === seller) })));
    if (tab === 'cart') drawCart();
  } catch (e) { console.error(e); if (tab === 'cart') view.innerHTML = '<p>Não consegui carregar o carrinho. Confira a internet.</p>'; }
}
function drawCart() {
  if (!cartData.length) { $('#view').innerHTML = empty('Seu carrinho está vazio', 'Toque em Comprar em um anúncio. Dá para juntar vendedores diferentes.', '<a class="btn pri" data-link href="mercado">Ver o mercado</a>'); return; }
  const t = totals(), n = cartData.reduce((a, g) => a + g.items.length, 0);
  $('#view').innerHTML = `<h2>Carrinho de compras</h2><div class="cart"><div class="cepbox"><form id="cepform"><label for="cepin">Seu CEP, para calcular o frete</label><div class="cepline"><input id="cepin" name="cep" inputmode="numeric" autocomplete="postal-code" maxlength="9" placeholder="90000-000" value="${esc(cep)}"><button>Calcular</button></div></form>${window.FRETE_URL ? '' : '<p class="mut">Frete simulado: os valores ainda não vêm de uma transportadora.</p>'}</div><div class="stores">${cartData.map(g => {
    const q = quoteFor(g), way = q?.list && wayOf(g, q.list);
    return `<section class="store"><div class="seller">${avatar(g.p.photo)}<div><b>${NAME.test(g.p.username) ? `<a data-link href="${esc(g.p.username)}">${esc(g.p.name || g.p.username)}</a>` : esc(g.p.name || 'Vendedor')}</b><small>${flag(g.p.city)}${esc(g.p.city)}</small></div><span class="price">${brl(g.items.reduce((a, l) => a + l.price, 0))}</span></div>
    ${g.items.map(l => `<div class="line citem">${thumbBox(byId.get(l.key) || [], thumb(l))}<div><b>${byId.has(l.key) ? `<a data-link href="${esc(l.key)}">${esc(l.name)}</a>` : esc(l.name)}</b><span class="tag">${esc(l.cond)}</span><span class="price">${brl(l.price)}</span>${picCount(l) ? `<button class="quiet" data-s="photos" data-id="${esc(l.id)}">${icon('image')}Ver fotos</button>` : ''}</div><button class="quiet" data-s="uncart" data-id="${esc(l.id)}" aria-label="Tirar ${esc(l.name)} do carrinho" title="Tirar do carrinho">${icon('trash')}</button></div>`).join('')}
    ${q?.list ? `<div class="ship" role="radiogroup" aria-label="Frete deste vendedor">${Object.entries(q.list).map(([id, [name, price, days]]) => `<label><input type="radio" name="ship-${esc(g.seller)}" value="${esc(id)}" data-seller="${esc(g.seller)}" ${way === id ? 'checked' : ''}>${esc(name)}: ${brl(price)}, ${days} dias úteis</label>`).join('')}</div>` : `<p class="mut">${esc(q?.error || (cep.length === 8 ? 'Calculando o frete…' : 'Informe o CEP para ver o frete.'))}</p>`}</section>`;
  }).join('')}</div>
  <aside class="summary">
    <dl><dt>${n} ${n > 1 ? 'itens' : 'item'}</dt><dd>${brl(t.items)}</dd><dt>Frete (${cartData.length} ${cartData.length > 1 ? 'vendedores' : 'vendedor'})</dt><dd>${t.pending ? 'informe o CEP' : brl(t.ship)}</dd><dt><b>Total</b></dt><dd><b>${brl(t.items + t.ship)}</b></dd></dl>
    <button class="pri" data-s="checkout">Fechar compra</button></aside></div>`;
}
const shipZip = c => c.slice(0, 5) + '000'; // o anúncio é público: leva só a região do CEP
async function syncZip() {
  if (!cad?.cep) return;
  try {
    const stale = (await listings().where('seller', '==', user.uid).get()).docs.filter(d => d.data().zip !== shipZip(cad.cep));
    await Promise.all(stale.map(d => listings().doc(d.id).update({ zip: shipZip(cad.cep) })));
  } catch (e) { console.error(e); }
}
/* ---------- pedidos: orders/{id do anúncio}. Um anúncio = uma miniatura = um pedido por vez ---------- */
const orderDoc = id => fs.collection('orders').doc(id);
const STATUS = { novo: 'Aguardando o vendedor', aceito: 'Aguardando pagamento e envio', enviado: 'Enviado', recebido: 'Recebido', cancelado: 'Cancelado' };
const busyAd = id => orders.some(o => o.id === id && ['novo', 'aceito'].includes(o.status));
const busyMsg = () => say('Este anúncio tem um pedido em andamento.', ['pedidos', 'Ver pedidos']);
function checkout() {
  if (!need()) return;
  if (totals().pending) return say('Informe o CEP e calcule o frete antes de fechar.');
  if (!cadOk()) return askCad('Preencha seus dados de cadastro antes de fechar a compra.');
  if (cep !== cad.cep) return say('O CEP do frete é diferente do seu endereço. Ajuste o CEP ou o cadastro.');
  if (cartData.some(g => g.seller === user.uid)) return say('Tire do carrinho os seus próprios anúncios.');
  const t = totals();
  dialog(`<h2>Confirmar pedido</h2><p>Total: <b>${brl(t.items + t.ship)}</b></p><p class="address">${esc(address(cad))}</p><p>Cada vendedor recebe seu nome, CPF/CNPJ e endereço. Ele responde em Pedidos.</p><p class="mut">O pagamento pelo site ainda não está disponível.</p><button class="pri" data-s="order">Fazer pedido</button>`);
}
async function placeOrders(button) {
  if (!navigator.onLine) return say('Sem internet. O pedido precisa de conexão.');
  button.disabled = true;
  let done = 0, lost = 0;
  for (const g of cartData) {
    const q = quoteFor(g);
    if (!q?.list) { lost += g.items.length; continue; }
    const way = wayOf(g, q.list), group = fs.collection('orders').doc().id, { name, street, number, complement, district, city, uf } = cad;
    let ship = Math.round(q.list[way][1] * 100) / 100; // o frete do vendedor vai no primeiro pedido que der certo
    for (const l of g.items) {
      const b = fs.batch();
      b.set(orderDoc(l.id), { buyer: user.uid, seller: l.seller, key: l.key, name: l.name, price: l.price, cond: l.cond, way, ship, status: 'novo', at: now(), doc: cad.doc, address: address(cad), group,
        to: { name, street, number, complement, district, city, uf, cep: cad.cep } });
      b.update(listings().doc(l.id), { reserved: true });
      try { await b.commit(); done++; ship = 0; cartIds = cartIds.filter(x => x !== l.id); }
      catch (e) { console.error(e); lost++; } // outra pessoa pediu antes, ou o preço mudou
    }
  }
  saveCart(); $('#dlg').close();
  if (done) { go('pedidos'); say(lost ? `${done} pedido(s) feito(s). ${lost} não deu: confira o carrinho.` : 'Pedido feito. Aguarde o vendedor aceitar.'); }
  else say('Não consegui fazer o pedido. O anúncio pode ter mudado ou já ter sido pedido.');
}
function orderCard(o) {
  const selling = o.seller === user.uid, btn = (s, t, cls = '') => `<button class="${cls}" data-s="${s}" data-id="${esc(o.id)}">${t}</button>`;
  let acts = '', note = '';
  if (selling) {
    note = `<p class="address">${esc(o.address)}<br>CPF/CNPJ ${esc(o.doc)}</p>`;
    if (o.status === 'novo') acts = btn('oaccept', 'Aceitar pedido', 'pri') + btn('ocancel', 'Recusar');
    if (o.status === 'aceito') { note += '<p class="mut">O pagamento pelo site ainda não está disponível. Não envie sem ter recebido.</p>'; acts = (window.FRETE_URL && o.to ? o.label ? btn('oprint', 'Imprimir etiqueta') : !sf ? '' : sf.connected ? btn('olabel', 'Gerar etiqueta') : '<button data-s="gosf">Conectar SuperFrete para gerar etiqueta</button>' : '') + `<form class="row shipform" data-id="${esc(o.id)}"><input name="tracking" maxlength="40" value="${esc(tracked.get(o.label)?.tracking)}" placeholder="Código de rastreio" aria-label="Código de rastreio"><button class="pri">Marcar como enviado</button></form>` + btn('ocancel', 'Cancelar venda'); }
  } else {
    if (o.status === 'novo') acts = btn('ocancel', 'Cancelar pedido');
    if (o.status === 'aceito') note = `<p>Total: <b>${brl(o.price + o.ship)}</b>. O pagamento pelo site ainda não está disponível.</p>`;
    if (o.status === 'enviado') acts = btn('odone', 'Recebi a miniatura', 'pri');
  }
  return `<section class="store"><div class="line"><div><b>${byId.has(o.key) ? `<a data-link href="${esc(o.key)}">${esc(o.name)}</a>` : esc(o.name)}</b><small>${esc(o.cond)}, ${brl(o.price)}${o.ship ? ` + ${WAYS[o.way]} ${brl(o.ship)}` : ''}</small></div><span class="tag">${STATUS[o.status]}</span></div>${note}${trackLine(o)}${acts ? `<div class="row">${acts}</div>` : ''}</section>`;
}
// conta SuperFrete do vendedor: o token fica só no servidor; aqui só o estado da conexão
let sf = null, sfFor = '';
function loadSf() {
  if (!window.FRETE_URL || !user || sfFor === user.uid) return;
  const uid = sfFor = user.uid;
  frete('account', {}).then(a => { if (user?.uid !== uid) return; sf = a; sfDraw(); })
    .catch(e => { console.error(e); if (user?.uid !== uid) return; sfFor = ''; if ($('#sf')) $('#sf').innerHTML = '<h3>SuperFrete</h3><p class="mut">Não consegui consultar a conexão. Abra a página de novo.</p>'; });
}
function sfDraw() {
  if (tab === 'orders' && !document.activeElement?.matches('input')) return ordersView();
  const el = $('#sf'); if (!el || !sf) return;
  el.innerHTML = split('SuperFrete', 'As etiquetas das suas vendas são pagas pela sua carteira.', sf.connected
    ? `<p>Conectada${sf.name ? ` como <b>${esc(sf.name)}</b>` : ''}. Saldo: <b>${brl(sf.balance)}</b>. </p><div class="row"><button data-s="sfoff">Desconectar</button></div>`
    : `<p class="mut">É obrigatória para anunciar. Na SuperFrete, abra <a href="${esc(sf.panel)}" target="_blank" rel="noopener">Integrações</a>, busque por “api”, toque em Integrar, crie o token e cole aqui.</p><p class="mut">O token dá acesso à sua conta, inclusive ao saldo. A G164 o guarda no servidor para cotar, gerar e rastrear seus envios. Você pode desconectar quando quiser.</p><form id="sfform" class="stack"><label>Token da SuperFrete<input name="token" type="password" required autocomplete="off" spellcheck="false"></label><button class="pri">Conectar</button></form>`);
}
document.addEventListener('submit', async e => {
  const f = e.target; if (f.id !== 'sfform') return;
  e.preventDefault(); if (!need()) return;
  const button = f.querySelector('button'); button.disabled = true;
  try { sf = await frete('connect', { token: f.elements.token.value.trim() }); sfDraw(); say('SuperFrete conectada.'); }
  catch (err) { console.error(err); say(err.message); button.disabled = false; }
});
async function sfOff() {
  if (!confirm('Desconectar a SuperFrete? Para invalidar o token, apague também a integração no site deles.')) return;
  try { sf = await frete('disconnect', {}); sfDraw(); say('SuperFrete desconectada.'); }
  catch (e) { console.error(e); say(e.message); }
}
// situação da etiqueta: consultada ao abrir Pedidos, uma vez por visita
const tracked = new Map();
const SHIP = { pending: 'aguardando pagamento', released: 'etiqueta paga', generated: 'etiqueta gerada', posted: 'postado', delivered: 'entregue', canceled: 'cancelada' };
function trackLine(o) {
  const t = tracked.get(o.label), code = o.tracking || t?.tracking;
  return (code ? `<p>Rastreio: <b class="pix">${esc(code)}</b></p>` : '') + (t?.status ? `<p>Transporte: <b>${SHIP[t.status] || esc(t.status)}</b></p>` : '');
}
function track(o) {
  if (!window.FRETE_URL || !o.label || tracked.has(o.label)) return;
  tracked.set(o.label, {});
  frete('track', { ids: [o.id] }).then(t => { tracked.set(o.label, t); if (tab === 'orders' && !document.activeElement?.matches('input')) ordersView(); })
    .catch(e => console.error(e));
}
const pack = o => orders.filter(x => x.seller === o.seller && x.buyer === o.buyer && x.group === o.group && x.status === 'aceito').map(x => x.id);
async function labelAction(s, id, button) {
  const o = orders.find(x => x.id === id); if (!o) return;
  if (s === 'olabel' && !confirm(`Gerar a etiqueta de ${pack(o).length} item(ns)? O valor sai do saldo da sua carteira SuperFrete.`)) return;
  const tab_ = s === 'oprint' ? window.open('', '_blank') : null; // aberta já no toque, senão o celular bloqueia
  button.disabled = true;
  try {
    if (s === 'olabel') {
      const { label } = await frete('label', { ids: pack(o) });
      orders.forEach(x => { if (pack(o).includes(x.id)) x.label = label; }); tracked.delete(label); ordersView(); say('Etiqueta gerada.');
    } else {
      const { url } = await frete('print', { ids: [id] });
      if (!/^https:\/\//.test(url)) throw new Error('Endereço da etiqueta inválido.');
      tab_ ? (tab_.opener = null, tab_.location = url) : location.assign(url);
    }
  } catch (e) { tab_?.close(); console.error(e); say(e.message); }
  button.disabled = false;
}
function ordersView() {
  if (!fs || !authReady) { $('#view').innerHTML = '<p>Carregando…</p>'; return; }
  if (!user) { $('#view').innerHTML = empty('Seus pedidos ficam na sua conta', 'Entre para ver compras e vendas.', '<button class="pri" data-s="login">Entrar com o Google</button>'); return; }
  const list = (title, mine_, none) => { const l = orders.filter(o => o[mine_] === user.uid).sort((a, b) => b.at - a.at); return `<h3>${title}</h3>${l.length ? l.map(orderCard).join('') : `<p class="mut">${none}</p>`}`; };
  orders.forEach(track);
  if (orders.some(o => o.seller === user.uid && o.status === 'aceito')) loadSf();
  $('#view').innerHTML = `<div><h2>Pedidos</h2>${list('Vendas', 'seller', 'Ninguém pediu seus anúncios ainda.')}${list('Compras', 'buyer', 'Você ainda não comprou.')}</div>`;
}
function watchOrders(uid) {
  const got = {};
  for (const side of ['buyer', 'seller']) unsub.push(fs.collection('orders').where(side, '==', uid).onSnapshot(q => {
    got[side] = q.docs.map(d => ({ ...d.data(), id: d.id }));
    orders = [...(got.buyer || []), ...(got.seller || [])];
    showMe(); if (tab === 'orders' && !document.activeElement?.matches('input')) ordersView();
  }, e => console.error(e)));
}
async function orderAction(s, id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const set = (patch, b = fs.batch()) => { b.update(orderDoc(id), patch); return b; };
  const done = msg => { Object.assign(o, msg.patch); ordersView(); showMe(); say(msg.text); };
  try {
    if (s === 'oaccept') {
      const patch = { status: 'aceito' };
      await set(patch).commit(); done({ patch, text: 'Pedido aceito.' });
    } else if (s === 'odone') {
      const patch = { status: 'recebido' };
      await set(patch).commit(); done({ patch, text: 'Recebimento confirmado.' });
    } else if (s === 'ocancel' && confirm(o.label ? 'Cancelar este pedido? Cancele também a etiqueta no site da SuperFrete para receber o saldo de volta.' : 'Cancelar este pedido?')) {
      const patch = { status: 'cancelado' }, b = set(patch), ad = listings().doc(id);
      if ((await ad.get()).exists) b.update(ad, { reserved: false }); // o anúncio volta a aparecer
      await b.commit(); done({ patch, text: 'Pedido cancelado.' });
    }
  } catch (e) { failed(e); }
}
// enviar encerra a venda: sai da garagem, entra em Vendidos e no histórico de preços
function shipOrder(id, tracking) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const list = units(o.key).map(x => ({ ...x })), n = list.findIndex(x => x.l === id);
  const patch = { status: 'enviado', tracking };
  if (n < 0) return orderDoc(id).update(patch).then(() => { Object.assign(o, patch); ordersView(); }, failed);
  const [gone] = list.splice(n, 1);
  const sale = { id: fs.collection('history').doc().id, key: o.key, name: o.name, paid: gone.p, price: o.price, date: now(), cond: o.cond, h: true };
  Object.assign(o, patch);
  if (change(o.key, () => { setUnits(o.key, list); sales = [...sales, sale]; }, b => { b.update(orderDoc(id), patch); b.set(mine().collection('sales').doc(sale.id), sale); publish(b, sale); dropListing(b, id); })) { ordersView(); showMe(); say('Envio registrado. A venda está em Vendidos.'); }
}
document.addEventListener('submit', e => {
  if (!e.target.matches('.shipform')) return; e.preventDefault();
  shipOrder(e.target.dataset.id, e.target.elements.tracking.value.trim());
});
document.addEventListener('change', e => { if (e.target.dataset?.seller) { shipping.set(e.target.dataset.seller, e.target.value); drawCart(); } });
document.addEventListener('submit', e => {
  if (e.target.id !== 'cepform') return; e.preventDefault();
  const v = e.target.cep.value.replace(/\D/g, '');
  if (v.length !== 8) return say('Digite um CEP com 8 números.');
  cep = v; quotes.clear(); drawCart();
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

async function startCloud() {
  if (!window.firebase || !window.FIREBASE_CONFIG?.apiKey) return;
  firebase.initializeApp(FIREBASE_CONFIG);
  // só o seu site fala com o banco (o bloqueio é ligado no console do Firebase)
  if (window.APPCHECK_KEY) try { firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(APPCHECK_KEY), true); } catch (e) { console.warn(e); }
  const db = firebase.firestore();
  // depois de sair: apaga a cópia local antes de qualquer uso do banco (com outra aba aberta, fica para a próxima)
  if (pref('wipe')) await db.clearPersistence().then(() => localStorage.removeItem('wipe')).catch(e => console.warn(e));
  db.enablePersistence({ synchronizeTabs: true }).catch(() => {});
  fs = db;
  firebase.auth().onAuthStateChanged(async u => {
    unsub.forEach(f => f()); unsub = [];
    user = u; role = ''; profile = null; cad = null; cep = ''; orders = []; sf = null; sfFor = ''; ai = { key: '', model: '' }; own = new Map(); wish = new Set(); photos = new Map(); sales = [];
    loaded = false; showMe();
    if (!u) { leaveAccount(); dropAi(); authReady = true; if ($('#dlg').open) $('#dlg').close(); return render(); }
    role = await myRole(u);
    const redraw = () => { if (!$('#dlg').open && !$('#sell')?.firstChild && !['home', 'scan', 'edit', 'user', 'orders'].includes(tab) && !document.activeElement?.matches('input,textarea,select')) render(); };
    try {
      profile = (await fs.collection('profiles').doc(u.uid).get()).data() || null;
      cad = (await mine().collection('private').doc('cadastro').get()).data() || null;
      cep ||= cad?.cep || '';
      // celular salvo antes, na área antiga: preenche o cadastro uma vez
      if (docType(cad?.doc)) fs.collection('documentos').doc(cad.doc).set({ uid: u.uid }).catch(e => { if (role !== 'admin') console.error(e); }); // o admin pode repetir o de outra conta
      if (!cad?.phone) { const old = (await fs.collection('contacts').doc(u.uid).get()).data()?.whatsapp; if (old) cad = { ...cad, phone: old.slice(2) }; }
      loaded = true;
    } catch (e) { console.error(e); }
    await Promise.all([loadAi(), loadApp()].map(p => p.catch(e => console.error(e))));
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
    watchOrders(u.uid); syncZip();
    authReady = true; showMe();
    needsName() ? go('editar-perfil', true) : render();
  });
}
function showMe() {
  const m = $('#me');
  m.innerHTML = user ? avatar(profile?.photo || user.photoURL) : 'Entrar';
  m.setAttribute('href', profile?.username || 'editar-perfil');
  $('#gear').hidden = !can.moderate();
  const o = $('#orderslink'), n = orders.filter(x => (x.seller === user?.uid && ['novo', 'aceito'].includes(x.status)) || (x.buyer === user?.uid && ['aceito', 'enviado'].includes(x.status))).length;
  o.hidden = !user; $('#ordercount').textContent = n; $('#ordercount').hidden = !n;
}

/* ---------- mercado ---------- */
const carOf = l => byId.get(l.key) || [l.key, l.name];
const thumb = l => l.img?.startsWith('data:image/') ? `<img src="${esc(l.img)}" alt="">` : pic(carOf(l), 320);
const adCard = l => `<div class="item"><button class="open" data-s="ad" data-id="${esc(l.id)}">${thumbBox(byId.get(l.key) || [], thumb(l))}<span class="txt"><b>${esc(l.name)}</b><span class="meta">${[l.cond, byId.get(l.key)?.[F.year]].filter(Boolean).map(v => `<span>${esc(v)}</span>`).join('')}</span><span class="price">${brl(Number(l.price))}</span></span></button><div class="acts">${l.seller === user?.uid ? '' : cartButton(l.id)}${byId.has(l.key) ? quickButtons(l.key) : ''}</div></div>`;
const adKeys = { year: a => byId.get(a.key)?.[F.year], name: a => a.name, price: a => a.price };
const ads = async q => (await q.get()).docs.map(d => ({ ...d.data(), id: d.id })).filter(a => !a.reserved);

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

async function sellForm(k, i) {
  if (!need()) return;
  const u = units(k)[i];
  if (u.l) return openAd(u.l);
  if (!profile?.username) { go('editar-perfil'); return say('Crie seu perfil antes de anunciar.'); }
  if (!cadOk()) return askCad('Preencha seus dados de cadastro antes de anunciar.');
  if (window.FRETE_URL && !sf?.connected) {
    const uid = user.uid;
    $('#sell').innerHTML = '<p class="mut">Conferindo sua SuperFrete…</p>';
    try { const a = await frete('account', {}); if (user?.uid !== uid) return; sf = a; sfFor = uid; }
    catch (e) { console.error(e); if ($('#sell')) $('#sell').innerHTML = ''; return say('Não consegui conferir sua SuperFrete. Tente de novo.'); }
    if (!sf.connected) { if ($('#dlg').open) $('#dlg').close(); wanted = 'sf'; go('editar-perfil'); return say('Conecte sua SuperFrete para anunciar.'); }
    if (!$('#sell') || handle !== k) return;
  }
  adWizard(k, i);
}
const AD_STEPS = ['Estado', 'Fotos', 'Preço'];
function adWizard(k, i) {
  const nav = (n, next) => `<p class="werr" role="alert"></p><div class="wnav">${n === 1 ? '<button type="button" data-s="adclose">Cancelar</button>' : `<button type="button" data-s="adstep" data-i="${n - 1}">Voltar</button>`}<button class="pri">${next}</button></div>`;
  $('#sell').innerHTML = `<div class="adwiz"><h3>Criar anúncio</h3><ol class="steps">${AD_STEPS.map(t => `<li>${t}</li>`).join('')}</ol>
    <form id="adform" class="stack" data-k="${esc(k)}" data-i="${i}">
    <fieldset class="stack" data-step="1"><label>Estado da miniatura<select name="cond">${condOptions()}</select></label><label>Observações (opcional)<textarea name="note" maxlength="500" placeholder="Marcas na cartela, detalhes na pintura…"></textarea></label>${nav(1, 'Continuar')}</fieldset>
    <fieldset class="stack" data-step="2"><p class="mut">Fotos do item real vendem mais. Sem elas, o anúncio mostra a imagem da wiki.</p>
      <label class="btn">${icon('camera')}Escolher fotos (até ${MAXPICS})<input type="file" accept="image/*" multiple id="adpics" hidden></label><div id="picks" class="picks"></div>${nav(2, 'Continuar')}</fieldset>
    <fieldset class="stack" data-step="3"><p class="mut" id="adsum"></p><label>Preço (R$)<input name="price" inputmode="decimal" required placeholder="25,00"></label>${nav(3, 'Publicar anúncio')}</fieldset></form></div>`;
  picks = [];
  adStep(1);
}
function adStep(n) {
  const f = $('#adform'); if (!f) return;
  f.querySelectorAll('fieldset').forEach(x => x.hidden = x.disabled = +x.dataset.step !== n);
  document.querySelectorAll('.adwiz .steps li').forEach((li, i) => { li.classList.toggle('done', i + 1 < n); i + 1 === n ? li.setAttribute('aria-current', 'step') : li.removeAttribute('aria-current'); });
  f.querySelectorAll('.werr').forEach(x => x.textContent = '');
  f.dataset.at = n;
  if (n === 3) $('#adsum').textContent = `${f.elements.cond.value}. ${picks.length ? picks.length + (picks.length > 1 ? ' fotos suas.' : ' foto sua.') : 'Sem fotos suas.'}`;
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
      <p class="price">${brl(Number(l.price))}</p><p><span class="tag">${esc(l.cond)}</span> ${esc(l.note)}</p>${own_ ? '' : l.reserved ? '<p class="tag">Já foi pedido</p>' : `<div class="row">${cartButton(id, 'pri')}</div>`}${picCount(l) ? `<div class="row"><button data-s="photos" data-id="${esc(id)}">${icon('image')}Ver fotos (${picCount(l)})</button></div>` : ''}${byId.has(l.key) ? `<p><a data-link href="${esc(l.key)}">Ver ficha e outros anúncios desta miniatura</a></p>` : ''}<div class="seller">${avatar(p.photo)}<div><b>${esc(p.name || 'Vendedor')}</b><small>${flag(p.city)}${esc(p.city)}</small></div></div>` +
      (own_ && l.reserved ? `<p>Este anúncio tem um pedido. <a data-link href="pedidos">Ver pedidos</a></p>`
      : own_ ? `<form id="priceform" class="row" data-id="${esc(id)}"><input name="price" inputmode="decimal" aria-label="Novo preço" value="${esc(String(l.price).replace('.', ','))}"><button>Mudar preço</button></form>
        <form id="soldform" class="row" data-id="${esc(id)}" data-k="${esc(l.key)}" data-cond="${esc(l.cond)}"><input name="price" inputmode="decimal" aria-label="Valor da venda" value="${esc(String(l.price).replace('.', ','))}"><button class="pri">Marcar como vendida</button></form><label><input type="checkbox" id="pubad" checked style="min-height:0"> Contar no histórico público de preços (sem seu nome)</label>
        <div class="row"><label class="btn">${icon('camera')}Trocar fotos<input type="file" accept="image/*" multiple id="repics" data-id="${esc(id)}" hidden></label><button data-s="unlist" data-id="${esc(id)}" data-k="${esc(l.key)}">Remover anúncio</button></div>`
      : `<div class="row">${NAME.test(p.username) ? `<a class="btn" data-link href="${esc(p.username)}">Ver perfil</a>` : ''}</div><button class="quiet" data-s="report" data-id="${esc(id)}">${icon('flag')}Denunciar anúncio</button>${can.moderate() ? `<div class="row"><button data-s="modremove" data-id="${esc(id)}">Remover anúncio (moderação)</button></div>` : ''}`) + '</div>', 'ad');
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
  $('#shelf').innerHTML = shelfList.map(([r, q]) => { const k = docId(r[0]); return `<div class="item"><a class="open" data-link href="${esc(k)}">${thumbBox(r)}<span class="txt"><b>${esc(r[F.name])}</b>${meta(r)}${!own_ && q > 1 ? `<span class="meta"><span>${q} unidades</span></span>` : ''}${byPrice ? `<span class="price"><small>a partir de</small>${brl(ask(r))}</span>` : ''}</span></a>${quick(k)}</div>`; }).join('') || `<p class="mut">${byPrice && cars.length ? 'Nenhuma destas miniaturas está à venda.' : own_ ? 'Sua garagem está vazia.' : 'Nenhuma miniatura na coleção ainda.'}</p>`;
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
    view.innerHTML = `<div class="hero">${avatar(p.photo)}<div class="who"><h2>${esc(p.name || name)}</h2><p class="mut at">@${esc(name)}</p>
      <div class="pstats"><p><b>${l.length}</b> à venda</p><p><b>${cars.reduce((a, x) => a + x[1], 0)}</b> coleção</p><p><b id="fans">${fans.length}</b> seguidores</p><p><b>${ing.length}</b> seguindo</p></div></div>
      <div class="bio">${p.city ? `<p>${flag(p.city)}${esc(p.city)}</p>` : ''}<p>${esc(p.bio)}</p></div>
      <div class="heroacts">${own_ ? `<div class="row"><a class="btn" data-link href="editar-perfil">${icon('pencil')}Editar perfil</a><button data-act="share">${icon('share')}Compartilhar</button></div>` : `<div class="row"><button data-s="follow" data-u="${esc(uid)}" aria-pressed="${iFollow}">${iFollow ? 'Seguindo' : 'Seguir'}</button><button data-act="share">${icon('share')}Compartilhar</button></div>`}</div></div>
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
const cadOk = () => !!(cad && /^\d{11}$/.test(cad.phone) && docType(cad.doc) && cad.name && cad.cep && cad.street && cad.number && cad.district && cad.city && UFS.includes(cad.uf));
const address = c => `${c.name}\n${c.street}, ${c.number}${c.complement ? ' - ' + c.complement : ''}\n${c.district} - ${c.city}/${c.uf}\nCEP ${c.cep.slice(0, 5)}-${c.cep.slice(5)}`;
function askCad(msg) { if ($('#dlg').open) $('#dlg').close(); wanted = 'dados'; go('editar-perfil'); say(msg); }
const cadField = (label, name, attrs = '') => `<label>${label}<input name="${name}" value="${esc(cad?.[name])}" ${attrs}></label>`;
// máscara do número conforme o tipo; o CNPJ novo aceita letras nas 12 primeiras posições
function maskDoc(v, kind) {
  const cpf = kind === 'cpf', d = String(v).toUpperCase().replace(cpf ? /\D/g : /[^0-9A-Z]/g, '').slice(0, cpf ? 11 : 14);
  return [...d].map((c, i) => ((cpf ? { 3: '.', 6: '.', 9: '-' } : { 2: '.', 5: '.', 8: '/', 12: '-' })[i] || '') + c).join('');
}
console.assert(maskDoc('52998224725', 'cpf') === '529.982.247-25' && maskDoc('12abc34501de35', 'cnpj') === '12.ABC.345/01DE-35' && maskDoc('529a', 'cpf') === '529', 'maskDoc');
const KINDS = { cpf: { name: 'Nome completo', doc: 'CPF', ph: '000.000.000-00', mode: 'numeric' }, cnpj: { name: 'Razão social', doc: 'CNPJ', ph: '00.000.000/0000-00', mode: 'text' } };
function setKind(f, kind) {
  const k = KINDS[kind], el = f.elements.doc;
  el.value = maskDoc(el.value, kind); el.placeholder = k.ph; el.inputMode = k.mode;
  f.querySelector('.docname').textContent = k.doc; f.querySelector('.fullname').textContent = k.name;
  f.querySelector('.birth').hidden = kind !== 'cpf';
}
document.addEventListener('change', e => { if (e.target.name === 'kind' && e.target.form?.id === 'cad') setKind(e.target.form, e.target.value); });
document.addEventListener('input', e => { const f = e.target.form; if (e.target.name === 'doc' && f?.id === 'cad') e.target.value = maskDoc(e.target.value, f.elements.kind.value); });
const cadKind = () => docType(cad?.doc) || 'cpf';
// a razão social vem da Receita (BrasilAPI); se a consulta falhar, a pessoa digita
async function lookupCnpj(f) {
  const el = f?.elements.name, hint = f?.querySelector('.cnpjhint'), doc = f?.elements.doc.value.replace(/[^0-9A-Z]/gi, '').toUpperCase();
  if (!el) return;
  const on = f.elements.kind.value === 'cnpj' && docType(doc) === 'cnpj';
  if (!on) { if (el.dataset.auto) { delete el.dataset.auto; el.readOnly = false; el.value = ''; } hint.textContent = ''; return; }
  if (el.dataset.auto === doc) return;
  hint.textContent = 'Consultando a Receita…';
  const still = () => f.isConnected && f.elements.kind.value === 'cnpj' && f.elements.doc.value.replace(/[^0-9A-Z]/gi, '').toUpperCase() === doc;
  try {
    const res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${doc}`), a = res.ok ? await res.json() : null;
    if (!still()) return;
    if (!a?.razao_social) throw new Error('CNPJ ' + res.status);
    const changed = el.value !== a.razao_social.slice(0, 100);
    el.value = a.razao_social.slice(0, 100); el.readOnly = true; el.dataset.auto = doc;
    const status = a.descricao_situacao_cadastral;
    hint.textContent = 'Razão social conforme a Receita Federal.' + (status && status !== 'ATIVA' ? ` Situação do CNPJ: ${status}.` : '');
    if (changed && f.closest('#edit')) autoSave('cad');
  } catch (e) {
    console.error(e); if (!still()) return;
    el.readOnly = false; delete el.dataset.auto; hint.textContent = 'Não consegui consultar a Receita. Digite a razão social.';
  }
}
document.addEventListener('input', e => { if (e.target.form?.id === 'cad' && e.target.name === 'doc') lookupCnpj(e.target.form); });
document.addEventListener('change', e => { if (e.target.form?.id === 'cad' && e.target.name === 'kind') lookupCnpj(e.target.form); });
const personalFields = () => {
  // depois de salvo, o CPF/CNPJ não muda mais
  const kind = cadKind(), k = KINDS[kind], locked = !!docType(cad?.doc);
  return `<div class="seg" role="radiogroup" aria-label="Tipo de documento">${Object.keys(KINDS).map(x => `<label><input type="radio" name="kind" value="${x}" ${x === kind ? 'checked' : ''} ${locked ? 'disabled' : ''}><span>${KINDS[x].doc}</span></label>`).join('')}</div>
    <label><span class="docname">${k.doc}</span><input name="doc" ${locked ? 'readonly' : ''} required maxlength="18" autocapitalize="characters" autocomplete="off" inputmode="${k.mode}" placeholder="${k.ph}" value="${esc(maskDoc(cad?.doc || '', kind))}">${locked ? `<small class="fine">O ${k.doc} não pode ser alterado.</small>` : ''}</label>
    <label><span class="fullname">${k.name}</span><input name="name" required maxlength="100" autocomplete="name" value="${esc(cad?.name)}"><small class="fine cnpjhint" aria-live="polite"></small></label>
    <label class="birth" ${kind === 'cpf' ? '' : 'hidden'}>Data de nascimento<input name="birth" type="date" autocomplete="bday" value="${esc(cad?.birth)}"></label>
    <div class="phone"><label>DDD<input name="ddd" required inputmode="numeric" maxlength="2" placeholder="51" value="${esc((cad?.phone || '').slice(0, 2))}"></label><label>Celular<input name="cel" required inputmode="numeric" maxlength="10" placeholder="99999-9999" value="${esc((cad?.phone || '').slice(2))}"></label></div>`;
};
const addressFields = () => `${cadField('CEP', 'cep', 'required inputmode="numeric" maxlength="9" autocomplete="postal-code" placeholder="90000-000"')}
    ${cadField('Rua', 'street', 'required maxlength="100" autocomplete="address-line1"')}
    <div class="phone">${cadField('Número', 'number', 'required maxlength="10"')}${cadField('Complemento', 'complement', 'maxlength="60" autocomplete="address-line2"')}</div>
    ${cadField('Bairro', 'district', 'required maxlength="60"')}
    <div class="cityuf">${cadField('Cidade', 'city', 'required maxlength="60" autocomplete="address-level2"')}${cadField('UF', 'uf', 'required maxlength="2" autocapitalize="characters" autocomplete="address-level1"')}</div>
    <label class="check"><input type="checkbox" name="ok" required ${cad?.ok ? 'checked' : ''}>Autorizo o uso destes dados nas minhas compras e vendas na G164.</label>`;
/* ---------- assistente de cadastro: perfil, seus dados, endereço; só grava no último passo ---------- */
const STEPS = ['Perfil', 'Seus dados', 'Endereço'];
// título e explicação de um lado, campos do outro (empilha em tela estreita)
const split = (title, hint, body) => `<div class="fhead"><h3>${title}</h3>${hint ? `<p class="mut">${hint}</p>` : ''}</div><div class="fields">${body}</div>`;
function wizard() {
  if ($('#wiz')?.dataset.uid === user.uid) return; // redesenhar apagaria o que foi digitado
  const isNew = !profile?.username, p = { name: user.displayName || '' };
  newPhoto = null;
  const actions = (back, next) => `<p class="werr" role="alert"></p><div class="wnav">${back ? `<button type="button" data-s="wstep" data-i="${back}">Voltar</button>` : ''}<button class="pri">${next}</button></div>`;
  $('#view').innerHTML = `<div id="wiz" data-uid="${esc(user.uid)}"><h2>${isNew ? 'Crie sua conta' : 'Complete seu cadastro'}</h2>
    <ol class="steps">${STEPS.slice(isNew ? 0 : 1).map(t => `<li>${t}</li>`).join('')}</ol>
    ${isNew ? `<form id="pf" class="stack split">${split('Seu perfil', 'É assim que as outras pessoas te veem.', `
      <div class="row photorow"><span id="myphoto">${avatar(user.photoURL)}</span><label class="btn">${icon('camera')}Trocar foto de perfil<input type="file" accept="image/*" id="avatarfile" hidden></label><button type="button" data-s="gphoto">${icon('image')}Usar foto do Google</button></div>
      <label>Nome de usuário<span class="handle"><span>${esc(location.host + BASE)}</span><input name="username" required maxlength="20" autocapitalize="none" autocomplete="off" spellcheck="false" aria-describedby="userhint"></span><small id="userhint" aria-live="polite">${USERHINT}</small></label>
      <label>Nome público<input name="name" required maxlength="60" value="${esc(p.name)}"></label>
      <label>Sobre você (opcional)<textarea name="bio" maxlength="300"></textarea></label>
      ${actions(0, 'Continuar')}`)}</form>` : ''}
    <form id="cad" class="stack">
      <fieldset class="stack split" data-step="2">${split('Seus dados', 'Privados: só você vê. O vendedor recebe seu nome e CPF/CNPJ quando você faz um pedido.', personalFields() + actions(isNew ? 1 : 0, 'Continuar'))}</fieldset>
      <fieldset class="stack split" data-step="3">${split('Endereço de entrega', 'Usado nas entregas e etiquetas. Só a cidade e o estado aparecem no seu perfil público.', addressFields() + actions(2, isNew ? 'Criar conta' : 'Salvar cadastro'))}</fieldset>
    </form>
    <div class="row wfoot"><button data-s="logout">${icon('out')}Sair</button>${isNew ? '' : `<button data-s="erase">${icon('trash')}Excluir minha conta</button>`}</div></div>`;
  showStep(isNew ? 1 : 2);
}
function showStep(n) {
  const first = $('#pf') ? 1 : 2;
  if ($('#pf')) $('#pf').hidden = n !== 1;
  $('#cad').hidden = n === 1;
  // fieldset desligado fica fora da validação do navegador, mas os valores continuam legíveis
  document.querySelectorAll('#cad fieldset').forEach(f => f.hidden = f.disabled = +f.dataset.step !== n);
  document.querySelectorAll('.steps li').forEach((li, i) => { li.classList.toggle('done', i + first < n); i + first === n ? li.setAttribute('aria-current', 'step') : li.removeAttribute('aria-current'); });
  document.querySelectorAll('.werr').forEach(x => x.textContent = '');
  $('#wiz').dataset.at = n; scrollTo(0, 0);
}
// no assistente o erro fica junto do botão e o foco vai para o campo
function cadError(f, name, msg) {
  const el = f.elements[name], box = $('#wiz') && f.querySelector('fieldset:not([hidden]) .werr, :scope > .fields > .werr');
  box ? box.textContent = msg : say(msg);
  el?.focus();
}
document.addEventListener('input', e => { const x = e.target.closest('#wiz form')?.querySelector('fieldset:not([hidden]) .werr, :scope > .fields > .werr'); if (x) x.textContent = ''; });
// documentos/{número} diz de quem é cada CPF/CNPJ: as regras só deixam ler o próprio ou um que não existe
const docRef = doc => fs.collection('documentos').doc(doc);
async function docTaken(doc) {
  if (role === 'admin') return '';
  try { const d = await docRef(doc).get(); return d.exists && d.data().uid !== user.uid ? 'Este CPF/CNPJ já está cadastrado em outra conta.' : ''; }
  catch (e) { if (e.code !== 'permission-denied') console.error(e); return e.code === 'permission-denied' ? 'Este CPF/CNPJ já está cadastrado em outra conta.' : 'Não consegui verificar o CPF/CNPJ. Confira a internet e tente de novo.'; }
}
async function saveCad(data) {
  const b = fs.batch();
  b.set(mine().collection('private').doc('cadastro'), data);
  // o admin pode usar um documento já registrado por outra conta: salva sem tomar o registro
  const other = role === 'admin' && await docRef(data.doc).get().then(d => d.exists && d.data().uid !== user.uid, e => e.code === 'permission-denied');
  if (!other) b.set(docRef(data.doc), { uid: user.uid });
  await b.commit();
}
async function firstStep(f) {
  const v = f.elements.username.value.trim().toLowerCase(), button = f.querySelector('.pri');
  const problem = userProblem(v) || (v ? '' : 'Escolha um nome de usuário.');
  if (problem) return cadError(f, 'username', problem);
  if (!f.elements.name.value.trim()) return cadError(f, 'name', 'Escreva o nome que vai aparecer no perfil.');
  button.disabled = true;
  try {
    const d = await fs.collection('usernames').doc(v).get();
    if (d.exists && d.data().uid !== user.uid) return cadError(f, 'username', 'Esse nome já está em uso. Escolha outro.');
    if (!$('#cad').elements.name.value) $('#cad').elements.name.value = f.elements.name.value.trim();
    showStep(2);
  } catch (e) { console.error(e); cadError(f, 'username', 'Não consegui verificar o nome. Confira a internet e tente de novo.'); }
  finally { button.disabled = false; }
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
    if (f.closest('#edit')) autoSave('cad');
  } catch (err) { console.error(err); say('Não consegui buscar o CEP. Preencha o endereço à mão.'); }
});
function readCad(f) {
  const v = Object.fromEntries(['name', 'doc', 'birth', 'cep', 'street', 'number', 'complement', 'district', 'city', 'uf'].map(k => [k, f.elements[k].value.trim()]));
  v.doc = v.doc.toUpperCase().replace(/[^0-9A-Z]/g, ''); v.cep = v.cep.replace(/\D/g, ''); v.uf = v.uf.toUpperCase();
  const kind = f.elements.kind.value;
  const ddd = f.elements.ddd.value.replace(/\D/g, ''), cel = f.elements.cel.value.replace(/\D/g, ''), type = docType(v.doc);
  v.phone = ddd + cel;
  const personal = () => !v.name ? ['name', 'Escreva seu nome completo.']
    : type !== kind ? ['doc', `Confira o ${KINDS[kind].doc}: os números não batem.`]
    : type === 'cpf' && !(v.birth && adult(v.birth)) ? ['birth', 'Informe a data de nascimento. É preciso ter 18 anos para comprar e vender.']
    : !(/^[1-9][1-9]$/.test(ddd) && /^9\d{8}$/.test(cel)) ? ['cel', 'Confira o DDD (2 dígitos) e o celular (9 dígitos, começando com 9).'] : null;
  const address = () => v.cep.length !== 8 ? ['cep', 'Digite um CEP com 8 números.']
    : ['street', 'number', 'district', 'city'].some(k => !v[k]) ? [['street', 'number', 'district', 'city'].find(k => !v[k]), 'Preencha todos os campos do endereço.']
    : !UFS.includes(v.uf) ? ['uf', 'Confira a UF. Exemplo: RS.'] : null;
  return { v, type, personal, address };
}
async function saveCadForm() {
  const f = $('#edit #cad'); if (!f) return;
  const { v, type, personal, address } = readCad(f), bad = personal() || address();
  if (bad) return note(bad[1], true, f);
  if (type === 'cnpj') v.birth = '';
  if (Object.keys(v).every(k => v[k] === (cad?.[k] ?? ''))) return;
  const data = { ...v, ok: now() };
  note('Salvando…', false, f);
  try { await saveCad(data); }
  catch (e) { console.error(e); return note('Não consegui salvar. Confira a internet.', true, f); }
  cad = data; cep = v.cep; syncZip(); note('Salvo.', false, f);
}
document.addEventListener('submit', async e => {
  const f = e.target; if (f.id !== 'cad') return;
  e.preventDefault(); if (!need()) return;
  if (!$('#wiz')) return autoSave('cad');
  const { v, type, personal, address } = readCad(f);
  const wiz = $('#wiz'), step = +wiz?.dataset.at;
  const bad = step === 2 ? personal() : personal() || address();
  if (bad) { if (wiz && step === 3 && personal()) showStep(2); return cadError(f, ...bad); }
  const button = f.querySelector('fieldset:not([hidden]) .pri') || f.querySelector('.pri');
  button.disabled = true;
  const taken = await docTaken(v.doc);
  button.disabled = false;
  if (taken) { if (wiz && step === 3) showStep(2); return cadError(f, 'doc', taken); }
  if (step === 2) return showStep(3);
  if (type === 'cnpj') v.birth = '';
  const isNew = !!(wiz && $('#pf'));
  if (isNew) {
    button.disabled = true;
    const created = await saveProfile($('#pf'), `${v.city} - ${v.uf}`);
    button.disabled = false;
    if (!created) return showStep(1);
  }
  const data = { ...v, ok: now() };
  button.disabled = true;
  try { await saveCad(data); }
  catch (err) { console.error(err); button.disabled = false; return cadError(f, 'doc', 'Não consegui salvar. O CPF/CNPJ pode já estar em outra conta, ou faltou internet.'); }
  button.disabled = false;
  cad = data; cep = v.cep;
  fs.collection('contacts').doc(user.uid).delete().catch(e => console.error(e));
  syncZip();
  wiz.remove();
  isNew ? go(profile.username) : render();
  say(isNew ? 'Conta criada.' : 'Cadastro completo.');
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
  const box = (...a) => `<section class="split">${split(...a)}</section>`;
  view.innerHTML = `<div class="admin"><h2>Administração</h2>
    ${box('Catálogo', `Versão ${esc(version)}. O site atualiza sozinho toda semana. O botão busca neste aparelho a versão mais recente já publicada.`, '<div class="row"><button data-act="update">Atualizar catálogo</button></div>')}
    ${role === 'admin' ? box('Slides da página inicial', 'Até 5 imagens deitadas, de preferência 1600 × 600. Aparecem para todos.', '<div id="slides"><p class="mut">Carregando…</p></div>') : ''}
    ${box('Denúncias', '', '<div id="reports"></div>')}
    ${role === 'admin' ? box('Equipe', 'Colaborador usa foto própria. Moderador também remove anúncios e vê as denúncias.', '<form id="roleform" class="stack"><label>E-mail do Google da pessoa<input name="email" type="email" required></label><label>Nível<select name="level"><option value="colaborador">Colaborador</option><option value="moderador">Moderador</option></select></label><button class="pri">Dar função</button></form><div id="team"></div>') : ''}</div>`;
  if (role === 'admin') { slideAdmin(); teamList(); }
  reportList();
}

const SECTIONS = [['perfil', 'Perfil', 'user'], ['dados', 'Dados cadastrais', 'idcard'], ['endereco', 'Endereço de entrega', 'pin'], ['sf', 'SuperFrete', 'truck'], ['ia', 'Leitura por IA', 'spark'], ['conta', 'Conta', 'gear']];
// editSec vazio = lista de seções no celular (no computador, mostra o Perfil); wanted = atalho de outra tela
let editSec = '', wanted = '';
const narrow = () => matchMedia('(max-width: 759px)').matches;
function showSection(id) {
  const open = !!(id && $(`#edit [data-sec="${id}"]`)), shown = open ? id : 'perfil';
  editSec = open ? id : '';
  $('#edit').classList.toggle('open', open);
  document.querySelectorAll('#edit [data-sec]').forEach(x => x.hidden = x.dataset.sec !== shown);
  document.querySelectorAll('.sidenav button').forEach(x => x.dataset.id === shown ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current'));
  $('#cad')?.classList.toggle('off', shown !== 'dados' && shown !== 'endereco');
}
// o "voltar" do celular volta para a lista
addEventListener('popstate', e => { if (!$('#edit')) return; document.activeElement?.blur(); editSec = e.state?.sec || ''; });
function openSection(id) {
  if (narrow() && !editSec) history.pushState({ ...history.state, sec: id }, '');
  showSection(id);
  if (narrow()) scrollTo(0, 0);
}
function closeSection() { history.state?.sec ? history.back() : showSection(''); }
// nome de usuário: uma troca a cada 30 dias (as regras do Firebase conferem)
const nextRename = (at = profile?.usernameAt?.toMillis?.()) => at && at + 30 * 864e5 > Date.now() ? at + 30 * 864e5 : 0;
console.assert(!nextRename(0) && !nextRename(Date.now() - 31 * 864e5) && nextRename(Date.now()), 'nextRename');
const renameHint = () => nextRename() ? `Você poderá mudar de novo em ${new Date(nextRename()).toLocaleDateString('pt-BR')}.` : 'Dá para mudar uma vez a cada 30 dias. O endereço antigo deixa de funcionar.';
// aviso de "salvo" (ou do problema) na própria seção
function note(msg, bad, form) {
  const el = form?.querySelector('section:not([hidden]) .saved') || document.querySelector('#edit section:not([hidden]) .saved');
  if (!el) return say(msg);
  el.textContent = msg; el.classList.toggle('bad', !!bad);
}
function editView() {
  const view = $('#view');
  if (!fs) { view.innerHTML = '<p>O login precisa da configuração do Firebase (veja o LEIAME).</p>'; return; }
  if (!authReady) { view.innerHTML = '<p>Carregando…</p>'; return; }
  if (!user) { view.innerHTML = '<h2>Entrar</h2><p>Entre para salvar sua coleção, anunciar e falar com vendedores. O login é feito pelo Google; o site não recebe nem guarda sua senha.</p><button class="pri" data-s="login">Entrar com o Google</button>'; return; }
  if (!loaded) { view.innerHTML = '<p>Não consegui carregar seu perfil. Confira a internet e recarregue a página.</p><button data-s="logout">Sair</button>'; return; }
  if (!profile?.username || !cadOk()) return wizard();
  if ($('#edit')?.dataset.uid === user.uid) { showSection(wanted || editSec); wanted = ''; return; } // redesenhar apagaria o que está sendo digitado
  editSec = wanted || history.state?.sec || ''; wanted = '';
  const p = profile;
  const town = / - [A-Z]{2}$/.test(p.city || '') ? p.city : ''; // cidade digitada antes precisa ser escolhida de novo
  newPhoto = null;
  const secs = SECTIONS.filter(([id]) => id !== 'sf' || window.FRETE_URL);
  const saved = '<p class="saved" role="status"></p>';
  view.innerHTML = `<div id="edit" data-uid="${esc(user.uid)}"><div class="edithead"><h2>Editar perfil</h2><p class="mut">As alterações são salvas sozinhas quando você sai do campo.</p></div>
    <div class="editgrid"><div class="sidenav" role="navigation" aria-label="Seções do perfil">${secs.map(([id, t, ic]) => `<button data-s="sec" data-id="${id}">${icon(ic)}<span>${t}</span>${icon('next')}</button>`).join('')}</div><div class="panel">
    <button class="backrow" data-s="secback">${icon('back')}Editar perfil</button>
    <section class="split" data-sec="perfil">${split('Perfil', `Sua coleção aparece no perfil para todos, sem os valores pagos.${role ? `<br>Nível: ${ROLES[role]}.` : ''}`, `<form id="pf" class="stack">
      <div class="row photorow"><span id="myphoto">${avatar(p.photo || user.photoURL)}</span><label class="btn">${icon('camera')}Trocar foto de perfil<input type="file" accept="image/*" id="avatarfile" hidden></label><button type="button" data-s="gphoto">${icon('image')}Usar foto do Google</button></div>
      <label>Nome de usuário<span class="handle"><span>${esc(location.host + BASE)}</span><input name="username" maxlength="20" autocapitalize="none" autocomplete="off" spellcheck="false" value="${esc(p.username)}" aria-describedby="userhint" ${nextRename() ? 'disabled' : ''}></span><small id="userhint" aria-live="polite">${renameHint()}</small></label>
      <label>Nome público<input name="name" required maxlength="60" value="${esc(p.name)}"></label>
      <label>Sobre você<textarea name="bio" maxlength="300">${esc(p.bio)}</textarea></label>
      <label>Cidade<input name="city" autocomplete="off" placeholder="Digite e escolha na lista" value="${esc(town)}" ${town ? 'data-ok="1"' : ''}></label><div id="towns" class="stack"></div>
      <label>Estado<span class="uf"><span id="ufflag">${flag(town)}</span><input name="uf" disabled value="${esc(town.slice(-2))}"></span></label>
      ${saved}</form>`)}</section>
    <form id="cad" class="stack">
      <section class="split" data-sec="dados">${split('Dados cadastrais', 'Privados: só você vê. O vendedor recebe seu nome e CPF/CNPJ quando você faz um pedido.', personalFields() + saved)}</section>
      <section class="split" data-sec="endereco">${split('Endereço de entrega', 'Usado nas entregas e etiquetas. O vendedor recebe quando você faz um pedido.', addressFields() + saved)}</section></form>
    ${window.FRETE_URL ? `<section data-sec="sf"><div id="sf" class="split">${split('SuperFrete', '', '<p class="mut">Consultando…</p>')}</div></section>` : ''}
    <section class="split" data-sec="ia">${split('Leitura por IA', 'Sem chave, o app lê só o texto da cartela. Com uma chave do Google AI Studio (Gemini), ele também analisa a miniatura solta. A chave fica salva na sua conta, vale em qualquer aparelho e só você consegue lê-la. A foto é enviada ao Google.', aiBox() + saved)}</section>
    <section class="split" data-sec="conta">${split('Conta', '', `<div class="row"><button data-s="logout">${icon('out')}Sair</button><button data-s="erase">${icon('trash')}Excluir minha conta</button></div>`)}</section>
    </div></div></div>`;
  showSection(editSec);
  if (cadKind() === 'cnpj') lookupCnpj($('#cad'));
  if ($('#sf')) { sfFor = ''; sfDraw(); loadSf(); } // saldo atualizado a cada visita
}

let newPhoto = null; // foto escolhida e ainda não salva
function pickPhoto(url) { newPhoto = url; $('#myphoto').innerHTML = avatar(url); if ($('#edit')) autoSave('pf'); }
document.addEventListener('change', async e => {
  if (e.target.id !== 'avatarfile' || !e.target.files[0]) return;
  try { // recorte quadrado de 256 px
    const img = await createImageBitmap(e.target.files[0]), side = Math.min(img.width, img.height), c = document.createElement('canvas');
    c.width = c.height = 256;
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    pickPhoto(c.toDataURL('image/jpeg', .85));
  } catch { say('Não consegui abrir essa imagem. Tente uma foto em JPG ou PNG.'); }
});

const USERHINT = '3 a 20 letras minúsculas, números, - ou _. Depois, dá para mudar uma vez a cada 30 dias.';
// valida enquanto digita; o que decide de verdade são as regras no Firebase
const userProblem = v => !v ? '' : !NAME.test(v) ? 'Use de 3 a 20 letras minúsculas, números, - ou _, começando e terminando com letra ou número.' : RESERVED.includes(v) || byId.has(v) ? 'Esse nome é reservado. Escolha outro.' : '';
console.assert(!userProblem('') && userProblem('a') && userProblem('com espaço') && userProblem('admin'), 'userProblem');
let userTimer;
document.addEventListener('input', e => {
  const input = e.target;
  if (input.name !== 'username' || input.form?.id !== 'pf') return;
  clearTimeout(userTimer);
  const low = input.value.toLowerCase();
  if (low !== input.value) { const at = input.selectionStart; input.value = low; input.setSelectionRange(at, at); }
  const v = low.trim(), show = (text, state = '') => {
    const hint = $('#userhint'); hint.textContent = text; hint.className = state;
    input.setCustomValidity(state === 'bad' ? text : ''); input.setAttribute('aria-invalid', state === 'bad');
  };
  const problem = userProblem(v);
  if (problem) return show(problem, 'bad');
  if (!v) return show(USERHINT);
  show('Verificando…');
  userTimer = setTimeout(async () => {
    try {
      const d = await fs.collection('usernames').doc(v).get();
      if (input.value.trim() !== v || !input.isConnected) return;
      d.exists && d.data().uid !== user.uid ? show('Esse nome já está em uso.', 'bad') : show(`“${v}” está disponível.`, 'good');
    } catch (err) { console.error(err); if (input.value.trim() === v) show('Não consegui verificar agora. Confiro ao criar o perfil.'); }
  }, 350);
});
async function saveProfile(f, newCity) {
  const isNew = !profile?.username, typed = f.elements.username.value.trim().toLowerCase();
  const username = isNew ? typed : typed || profile.username, renamed = !isNew && username !== profile.username;
  const fail = msg => { note(msg, true); return false; };
  const problem = (isNew || renamed) && (userProblem(username) || (username ? '' : 'Escolha um nome de usuário.'));
  if (problem) return fail(problem);
  const city = f.elements.city, name = f.elements.name.value.trim();
  if (!name) return fail('Escreva o nome que vai aparecer no perfil.');
  if (city?.value.trim() && !city.dataset.ok) return fail('Escolha a cidade na lista de sugestões.');
  const next = { username, name, city: newCity ?? city.value.trim(), bio: f.elements.bio.value.trim(), photo: newPhoto ?? (profile?.photo || user.photoURL || '') };
  next.shelf = shelf();
  if (renamed) next.usernameAt = firebase.firestore.FieldValue.serverTimestamp();
  else if (profile?.usernameAt) next.usernameAt = profile.usernameAt;
  const ref = fs.collection('usernames').doc(username);
  try {
    const b = fs.batch();
    if (isNew || renamed) {
      const taken = await ref.get();
      if (taken.exists && taken.data().uid !== user.uid) return fail('Esse nome já está em uso. Escolha outro.');
      if (!taken.exists) b.set(ref, { uid: user.uid });
      if (renamed) b.delete(fs.collection('usernames').doc(profile.username));
    }
    b.set(fs.collection('profiles').doc(user.uid), next);
    const sent = b.commit();
    // nome novo só vale quando o servidor confirma; o resto fica na fila se faltar internet
    isNew || renamed ? await sent : sent.catch(failed);
  } catch (e) { console.error(e); return fail('Não consegui salvar. O nome pode já estar em uso, ou faltou internet.'); }
  if (renamed) { const at = Date.now(); next.usernameAt = { toMillis: () => at }; }
  profile = next; showMe();
  return true;
}
// salvamento automático da tela de edição, um de cada vez
let saving = Promise.resolve();
const autoSave = id => saving = saving.then(() => id === 'pf' ? savePf() : saveCadForm()).catch(failed);
async function savePf() {
  const f = $('#edit #pf'); if (!f) return;
  const input = f.elements.username, typed = input.value.trim().toLowerCase();
  let renaming = typed && typed !== profile.username && !input.disabled;
  if (renaming && userProblem(typed)) return note(userProblem(typed), true);
  if (renaming && !confirm(`Mudar para @${typed}? Só dá para mudar de novo daqui a 30 dias, e o endereço antigo do seu perfil deixa de funcionar.`)) renaming = false;
  if (!renaming) { input.value = profile.username; $('#userhint').textContent = renameHint(); $('#userhint').className = ''; }
  note('Salvando…');
  if (!await saveProfile(f)) return;
  if (renaming) { input.disabled = true; $('#userhint').textContent = renameHint(); $('#userhint').className = ''; }
  note('Salvo.');
}
document.addEventListener('change', e => {
  if (!e.target.closest('#edit')) return;
  if (e.target.closest('#ai')) {
    const key = $('#key').value.trim(), model = $('#model').value.trim();
    ai = { key, model };
    saveAi(ai).then(() => note('Salvo na sua conta.'), err => { console.error(err); note('Não consegui salvar a chave na sua conta. Tente de novo.', true); });
    return;
  }
  const form = e.target.form?.id;
  // o CEP espera o endereço chegar; a cidade do perfil, a escolha na lista
  if (form === 'pf' && e.target.id !== 'avatarfile' && !(e.target.name === 'city' && e.target.value.trim())) autoSave('pf');
  if (form === 'cad' && e.target.name !== 'cep') autoSave('cad');
});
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
  if (orders.some(o => ['novo', 'aceito', 'enviado'].includes(o.status))) return say('Encerre os pedidos em andamento antes de excluir a conta.', ['pedidos', 'Ver pedidos']);
  await user.reauthenticateWithPopup(new firebase.auth.GoogleAuthProvider());
  if (window.FRETE_URL) await frete('disconnect', {}); // o token sai junto com a conta
  const refs = [];
  for (const q of [listings().where('seller', '==', user.uid), mine().collection('cars'), mine().collection('sales'), fs.collection('follows').where('by', '==', user.uid), fs.collection('follows').where('to', '==', user.uid)]) (await q.get()).docs.forEach(d => refs.push(d.ref));
  refs.push(mine().collection('settings').doc('ia'), mine().collection('settings').doc('app'), fs.collection('contacts').doc(user.uid), ...orders.map(o => orderDoc(o.id)));
  (await listings().where('seller', '==', user.uid).get()).docs.forEach(d => { for (let i = 0; i < MAXPICS; i++) refs.push(photosOf(d.id).doc(String(i))); });
  unsub.forEach(f => f()); unsub = [];
  for (let i = 0; i < refs.length; i += 400) { const b = fs.batch(); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit(); }
  // perfil e nome saem juntos, senão as regras recusam
  const last = fs.batch(); last.delete(fs.collection('profiles').doc(user.uid)); last.delete(mine().collection('private').doc('cadastro'));
  if (profile?.username) last.delete(fs.collection('usernames').doc(profile.username));
  await last.commit();
  if (cad?.doc) await fs.collection('documentos').doc(cad.doc).delete().catch(e => console.error(e)); // libera o CPF/CNPJ
  await user.delete();
  markWipe();
  say('Conta excluída.');
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-s]'); if (!t) return;
  const { s, id, u, k, i } = t.dataset;
  if (s === 'login') firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(err => { console.error(err); say('Não foi possível entrar. Permita a janela do Google e tente de novo.'); });
  else if (s === 'gphoto') pickPhoto(user.photoURL || '');
  else if (s === 'sec') openSection(id);
  else if (s === 'secback') closeSection();
  else if (s === 'gosf') { wanted = 'sf'; go('editar-perfil'); }
  else if (s === 'logout') logOut().catch(failed);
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
  else if (s === 'town') { const f = t.closest('form'); f.city.value = t.dataset.v; f.city.dataset.ok = '1'; f.uf.value = t.dataset.v.slice(-2); f.querySelector('#ufflag').innerHTML = flag(t.dataset.v); f.querySelector('#towns').innerHTML = ''; if ($('#edit')) autoSave('pf'); }
  else if (s === 'wstep') showStep(+t.dataset.i);
  else if (s === 'adstep') adStep(+t.dataset.i);
  else if (s === 'adclose') { picks = []; $('#sell').innerHTML = ''; }
  else if (s === 'order') placeOrders(t);
  else if (['oaccept', 'ocancel', 'odone'].includes(s)) orderAction(s, id);
  else if (s === 'olabel' || s === 'oprint') labelAction(s, id, t);
  else if (s === 'sfoff') sfOff();
  else if (s === 'report') { if (need()) fs.collection('reports').add({ ad: id, by: user.uid, at: now() }).then(() => say('Denúncia enviada.'), failed); }
  else if (s === 'unlist') {
    if (busyAd(id)) return busyMsg();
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
  if (f.id === 'pf') return $('#wiz') ? firstStep(f) : autoSave('pf');
  if (f.id === 'adform' && +f.dataset.at < 3) return adStep(+f.dataset.at + 1);
  const price = money(f.price.value), bad = !price || price >= 1000000;
  if (bad && f.id === 'adform') return f.querySelector('fieldset:not([hidden]) .werr').textContent = 'Digite um preço maior que zero.';
  if (bad) return say('Digite um preço maior que zero.');
  if (f.id === 'adform') {
    const { k, i } = f.dataset, ref = listings().doc(), list = units(k).map(x => ({ ...x }));
    list[+i].l = ref.id;
    const ad = { seller: user.uid, key: k, name: byId.get(k)[F.name], price, cond: f.cond.value, note: f.note.value.trim(), img: picks[0]?.thumb || (can.photo() && photos.get(k)) || '', pics: picks.length, at: now(), zip: shipZip(cad.cep) };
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
document.addEventListener('input', e => { if (e.target.name === 'city' && e.target.form?.id === 'pf') suggest(e.target); });
document.addEventListener('input', e => { if (e.target.id === 'mq') { mq = e.target.value; page = 1; drawAds(); } });
document.addEventListener('change', e => { if (e.target.id === 'mc') { mcond = e.target.value; page = 1; drawAds(); } });
