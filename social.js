// login, sincronização, perfis e mercado. Usa as variáveis do index.html.
let fs = null, user = null, profile = null, unsub = [], market = [], mq = '', mcond = '', phone = ''; // o telefone fica fora do perfil público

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

const mine = () => fs.collection('users').doc(user.uid);
const listings = () => fs.collection('listings');
const now = () => Date.now();

function need() {
  if (user) return true;
  if ($('#dlg').open) $('#dlg').close();
  tab = 'profile'; render(); say('Entre com o Google para continuar.');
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
const shelf = () => profile?.showCollection ? [...own].map(([k, o]) => ({ k, q: o.units.length })) : [];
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
    user = u; role = ''; profile = null; phone = ''; own = new Map(); wish = new Set(); photos = new Map(); sales = [];
    $('#me').innerHTML = u ? `<img class="av" src="${esc(u.photoURL || 'icon-192.png')}" alt="" referrerpolicy="no-referrer">` : 'Entrar';
    if (!u) { if ($('#dlg').open) $('#dlg').close(); return render(); }
    role = await myRole(u);
    const redraw = () => { if (!$('#dlg').open && tab !== 'scan' && tab !== 'profile' && !document.activeElement?.matches('input,textarea,select')) render(); };
    try {
      profile = (await fs.collection('profiles').doc(u.uid).get()).data() || null;
      phone = (await fs.collection('contacts').doc(u.uid).get()).data()?.whatsapp || '';
    } catch (e) { console.error(e); }
    let first = true;
    unsub.push(mine().collection('cars').onSnapshot(q => {
      own = new Map(); wish = new Set(); photos = new Map();
      q.docs.forEach(d => { const c = d.data(); if (c.units.length) own.set(d.id, { units: c.units, row: c.row }); if (c.wish) wish.add(d.id); if (c.photo) photos.set(d.id, c.photo); });
      setCatalog([...own].filter(([k, o]) => !byId.has(k) && o.row).map(([, o]) => [...o.row]));
      redraw(); if (first) { first = false; importOld(); }
    }, failed));
    unsub.push(mine().collection('sales').onSnapshot(q => { sales = q.docs.map(d => d.data()); redraw(); }, failed));
    render();
  });
}

/* ---------- mercado ---------- */
const carOf = l => byId.get(l.key) || [l.key, l.name];
const thumb = l => l.img?.startsWith('data:image/') ? `<img src="${esc(l.img)}" alt="">` : pic(carOf(l), 320);
const adCard = l => `<button class="item" data-s="ad" data-id="${esc(l.id)}">${thumbBox(byId.get(l.key) || [], thumb(l))}<span class="txt"><b>${esc(l.name)}</b><small>${esc([l.cond, byId.get(l.key)?.[F.year], byId.get(l.key)?.[F.color]].filter(Boolean).join(', '))}</small></span><span class="price">${brl(Number(l.price))}</span></button>`;
const ads = async q => (await q.get()).docs.map(d => ({ ...d.data(), id: d.id }));

async function marketView() {
  $('#view').innerHTML = fs ? `<input id="mq" type="search" placeholder="Buscar anúncios" aria-label="Buscar anúncios" value="${esc(mq)}" style="width:100%">
    <div class="bar"><select id="mc" aria-label="Estado">${opts([['Na cartela', 'Na cartela'], ['Solto', 'Solto']], mcond, 'Cartela ou solto')}</select>${viewToggle()}</div><div id="ads" class="cards"><p>Carregando anúncios…</p></div>`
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
  $('#ads').innerHTML = l.length ? l.map(adCard).join('') : '<p>Nenhum anúncio. Abra um carrinho da sua garagem e toque em Anunciar.</p>';
}
async function offers(key) {
  if (!fs) return;
  try {
    const l = (await ads(listings().where('key', '==', key).limit(30))).sort((a, b) => a.price - b.price);
    if ($('#dlg').dataset.key === key && $('#offers') && l.length) $('#offers').innerHTML = `<h2>À venda a partir de ${brl(l[0].price)}</h2><div class="cards">${l.map(adCard).join('')}</div>`;
  } catch (e) { console.error(e); }
}

function dialog(html, cls = '') { const d = $('#dlg'); d.className = cls ? 'wide' : ''; d.innerHTML = closeX + `<div class="box ${cls}">${html}</div>`; if (!d.open) d.showModal(); }
// anúncio que sumiu (removido pela moderação): solta a unidade que apontava para ele
function unlink(id) {
  for (const [k, o] of own) if (o.units.some(u => u.l === id)) {
    change(k, () => setUnits(k, o.units.map(u => { if (u.l !== id) return u; const { l, ...rest } = u; return rest; })));
    if ($('#dlg').open && $('#dlg').dataset.key === k) detail(k);
  }
}

function sellForm(k, i) {
  if (!need()) return;
  const u = units(k)[i];
  if (u.l) return openAd(u.l);
  if (!phone) { $('#dlg').close(); tab = 'profile'; render(); return say('Preencha seu perfil com WhatsApp antes de anunciar.'); }
  $('#sell').innerHTML = `<form id="adform" class="stack" data-k="${esc(k)}" data-i="${i}"><label>Preço (R$)<input name="price" inputmode="decimal" required></label>
    <label>Estado<select name="cond"><option>Na cartela</option><option>Solto</option></select></label><label>Observações<textarea name="note" maxlength="500"></textarea></label>
    <p class="mut">${!can.photo() ? 'O anúncio usa a imagem da wiki.' : photos.has(k) ? 'Sua foto vai junto no anúncio.' : 'Sem foto sua, o anúncio usa a imagem da wiki. Use "Usar minha foto" para mostrar o estado real.'}</p><button class="pri">Publicar anúncio</button></form>`;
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
      <p class="price">${brl(Number(l.price))}</p><p>${esc(l.cond)}. ${esc(l.note)}</p><p class="mut">Vendedor: ${esc(p.name || 'sem nome')}${p.city ? ', ' + esc(p.city) : ''}</p>` +
      (own_ ? `<form id="priceform" class="row" data-id="${esc(id)}"><input name="price" inputmode="decimal" aria-label="Novo preço" value="${esc(String(l.price).replace('.', ','))}"><button>Mudar preço</button></form>
        <form id="soldform" class="row" data-id="${esc(id)}" data-k="${esc(l.key)}"><input name="price" inputmode="decimal" aria-label="Valor da venda" value="${esc(String(l.price).replace('.', ','))}"><button class="pri">Marcar vendido</button></form>
        <div class="row"><button data-s="unlist" data-id="${esc(id)}" data-k="${esc(l.key)}">Remover anúncio</button></div>`
      : `<div class="row"><button class="pri" data-s="contact" data-u="${esc(l.seller)}" data-n="${esc(l.name)}">Falar no WhatsApp</button><button data-s="seller" data-u="${esc(l.seller)}">Ver perfil</button></div><div id="contact"></div><button data-s="report" data-id="${esc(id)}">Denunciar anúncio</button>${can.moderate() ? `<div class="row"><button data-s="modremove" data-id="${esc(id)}">Remover anúncio (moderação)</button></div>` : ''}`) + '</div>', 'car');
  } catch (e) { console.error(e); say('Não consegui abrir o anúncio.'); }
}
async function openSeller(uid) {
  try {
    const p = (await fs.collection('profiles').doc(uid).get()).data() || {};
    const l = await ads(listings().where('seller', '==', uid).limit(100));
    const cars = (p.shelf || []).map(x => [byId.get(x.k), x.q]).filter(x => x[0]);
    dialog(`${p.photo?.startsWith('https://') ? `<img class="av" src="${esc(p.photo)}" alt="" referrerpolicy="no-referrer">` : ''}<h2>${esc(p.name || 'Vendedor')}</h2>${user?.uid === uid ? '<p class="mut">É assim que os outros veem seu perfil.</p>' : ''}<p class="mut">${esc(p.city)}</p><p>${esc(p.bio)}</p><h2>À venda (${l.length})</h2><div class="cards">${l.map(adCard).join('') || '<p>Nada à venda.</p>'}</div>` +
      (cars.length ? `<h2>Coleção (${cars.length} modelos)</h2>` + `<div class="cards">${cars.slice(0, 60).map(([r, q]) => `<div class="item">${thumbBox(r)}<span class="txt"><b>${esc(r[F.name])}</b><small>${esc(info(r))}</small></span><span class="qty">${Number(q) || 0}×</span></div>`).join('')}</div>` : ''), 'seller');
  } catch (e) { console.error(e); say('Não consegui abrir o perfil.'); }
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
  delete input.dataset.ok; f.uf.value = '';
  if (q.length < 2) { box.innerHTML = ''; return; }
  try {
    const all = await loadTowns();
    if (norm(input.value).trim() !== q) return;
    const hit = all.filter(t => norm(t.n).startsWith(q)).concat(all.filter(t => !norm(t.n).startsWith(q) && norm(t.n).includes(q))).slice(0, 8);
    box.innerHTML = hit.length ? hit.map(t => `<button type="button" data-s="town" data-v="${esc(cityLabel(t))}">${esc(cityLabel(t))}</button>`).join('') : '<p class="mut">Nenhuma cidade com esse nome.</p>';
  } catch (e) { console.error(e); box.innerHTML = '<p class="mut">Não consegui carregar as cidades. Confira a internet.</p>'; }
}

async function profileView() {
  if (!fs) { $('#view').innerHTML = '<p>O login precisa da configuração do Firebase (veja o LEIAME).</p>'; return; }
  if (!user) { $('#view').innerHTML = '<p>Entre para salvar sua coleção, anunciar e falar com vendedores. O login é feito pelo Google; o app não recebe nem guarda sua senha.</p><button class="pri" data-s="login">Entrar com o Google</button>'; return; }
  const p = profile || { name: user.displayName || '' };
  const town = / - [A-Z]{2}$/.test(p.city || '') ? p.city : ''; // cidade digitada antes precisa ser escolhida de novo
  $('#view').innerHTML = `<h2>Seu perfil</h2><p class="mut">Nível: ${ROLES[role]}</p>${profile ? `<div class="row"><button data-s="seller" data-u="${esc(user.uid)}">Ver meu perfil</button></div>` : ''}<form id="pf" class="stack">
    <label>Nome público<input name="name" required maxlength="60" value="${esc(p.name)}"></label><label>Cidade<input name="city" autocomplete="off" placeholder="Digite e escolha na lista" value="${esc(town)}" ${town ? 'data-ok="1"' : ''}></label><div id="towns" class="stack"></div>
    <label>Estado<input name="uf" readonly tabindex="-1" value="${esc(town.slice(-2))}"></label>
    <div class="phone"><label>País<input value="+55" readonly tabindex="-1"></label><label>DDD<input name="ddd" inputmode="numeric" maxlength="2" placeholder="51" value="${esc(phone.slice(2, 4))}"></label><label>Celular<input name="cel" inputmode="numeric" maxlength="10" placeholder="99999-9999" value="${esc(phone.slice(4))}"></label></div><p class="mut">Só quem entrou com o Google consegue ver seu número, ao tocar em um anúncio seu.</p>
    <label>Sobre você<textarea name="bio" maxlength="300">${esc(p.bio)}</textarea></label><label style="display:block"><input type="checkbox" name="show" ${p.showCollection ? 'checked' : ''} style="min-height:0"> Mostrar minha coleção no perfil (sem valores pagos)</label>
    <button class="pri">Salvar perfil</button></form><h2>Meus anúncios</h2><div id="myads" class="cards"></div>${role === 'admin' ? `<h2>Equipe</h2><p class="mut">Colaborador usa foto própria. Moderador também remove anúncios e vê as denúncias.</p>
    <form id="roleform" class="stack"><label>E-mail do Google da pessoa<input name="email" type="email" required></label><label>Nível<select name="level"><option value="colaborador">Colaborador</option><option value="moderador">Moderador</option></select></label><button class="pri">Dar função</button></form><div id="team"></div>` : ''}${can.moderate() ? '<h2>Denúncias</h2><div id="reports"></div>' : ''}
    <div class="row"><button data-s="logout">Sair</button><button data-s="erase">Excluir minha conta</button></div>`;
  if (role === 'admin') teamList();
  if (can.moderate()) reportList();
  try {
    const l = await ads(listings().where('seller', '==', user.uid));
    if ($('#myads')) $('#myads').innerHTML = l.map(adCard).join('') || '<p>Você não tem anúncios.</p>';
  } catch (e) { console.error(e); }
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
  for (const q of [listings().where('seller', '==', user.uid), mine().collection('cars'), mine().collection('sales')]) (await q.get()).docs.forEach(d => refs.push(d.ref));
  refs.push(fs.collection('profiles').doc(user.uid), fs.collection('contacts').doc(user.uid));
  unsub.forEach(f => f()); unsub = [];
  for (let i = 0; i < refs.length; i += 400) { const b = fs.batch(); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit(); }
  await user.delete();
  say('Conta excluída.');
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-s]'); if (!t) return;
  const { s, id, u, k, i } = t.dataset;
  if (s === 'profile') { tab = 'profile'; render(); }
  else if (s === 'login') firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(err => { console.error(err); say('Não foi possível entrar. Permita a janela do Google e tente de novo.'); });
  else if (s === 'logout') firebase.auth().signOut();
  else if (s === 'sell') sellForm($('#dlg').dataset.key, +i);
  else if (s === 'ad') openAd(id);
  else if (s === 'seller') openSeller(u);
  else if (s === 'town') { const f = t.closest('form'); f.city.value = t.dataset.v; f.city.dataset.ok = '1'; f.uf.value = t.dataset.v.slice(-2); f.querySelector('#towns').innerHTML = ''; }
  else if (s === 'contact') {
    if (!need()) return;
    try {
      const n = (await fs.collection('contacts').doc(u).get()).data()?.whatsapp;
      if (!n) return say('O vendedor não informou WhatsApp.');
      $('#contact').innerHTML = `<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${esc(n.replace(/\D/g, ''))}?text=${encodeURIComponent('Olá! Vi seu anúncio na Garagem 1:64: ' + t.dataset.n)}">Abrir conversa com ${esc(n)}</a>`;
    } catch (err) { failed(err); }
  }
  else if (s === 'report') { if (need()) fs.collection('reports').add({ ad: id, by: user.uid, at: now() }).then(() => say('Denúncia enviada.'), failed); }
  else if (s === 'unlist') {
    const list = units(k).map(x => { if (x.l !== id) return x; const { l, ...rest } = x; return rest; });
    if (change(k, () => setUnits(k, list), b => b.delete(listings().doc(id)))) { $('#dlg').close(); render(); }
  }
  else if (s === 'unrole') fs.collection('roles').doc(t.dataset.e).delete().then(teamList, failed);
  else if (s === 'dismiss') fs.collection('reports').doc(id).delete().then(reportList, failed);
  else if (s === 'modremove' && confirm('Remover este anúncio de outra pessoa?')) listings().doc(id).delete().then(() => { $('#dlg').close(); render(); say('Anúncio removido.'); }, failed);
  else if (s === 'erase' && confirm('Apagar coleção, vendas, anúncios e perfil? Não dá para desfazer.')) erase().catch(failed);
});

document.addEventListener('submit', async e => {
  const f = e.target; if (!['pf', 'adform', 'priceform', 'soldform', 'roleform'].includes(f.id)) return;
  e.preventDefault(); if (!need()) return;
  if (f.id === 'roleform') {
    const email = f.email.value.trim().toLowerCase(), level = f.level.value;
    if (!/^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(email)) return say('Confira o e-mail.');
    fs.collection('roles').doc(email).set({ role: level }).then(() => { f.reset(); teamList(); say('Função salva. Vale quando a pessoa abrir o site de novo.'); }, failed);
    return;
  }
  if (f.id === 'pf') {
    const ddd = f.ddd.value.replace(/\D/g, ''), cel = f.cel.value.replace(/\D/g, '');
    if ((ddd || cel) && !(/^[1-9][1-9]$/.test(ddd) && /^9\d{8}$/.test(cel))) return say('Confira o DDD (2 dígitos) e o celular (9 dígitos, começando com 9).');
    if (f.city.value.trim() && !f.city.dataset.ok) return say('Escolha a cidade na lista de sugestões.');
    const wa = ddd ? '55' + ddd + cel : '';
    profile = { name: f.name.value.trim(), city: f.city.value.trim(), bio: f.bio.value.trim(), showCollection: f.show.checked, photo: user.photoURL || '' };
    profile.shelf = shelf();
    const b = fs.batch(), c = fs.collection('contacts').doc(user.uid);
    b.set(fs.collection('profiles').doc(user.uid), profile);
    wa ? b.set(c, { whatsapp: wa }) : b.delete(c);
    phone = wa; b.commit().catch(failed); render(); say('Perfil salvo.');
    return;
  }
  const price = money(f.price.value);
  if (!price) return say('Digite um preço maior que zero.');
  if (f.id === 'adform') {
    const { k, i } = f.dataset, ref = listings().doc(), list = units(k).map(x => ({ ...x }));
    list[+i].l = ref.id;
    const ad = { seller: user.uid, key: k, name: byId.get(k)[F.name], price, cond: f.cond.value, note: f.note.value.trim(), img: (can.photo() && photos.get(k)) || '', at: now() };
    if (change(k, () => setUnits(k, list), b => b.set(ref, ad))) { $('#dlg').close(); render(); say('Anúncio publicado.'); }
  } else if (f.id === 'priceform') {
    listings().doc(f.dataset.id).update({ price }).then(() => { $('#dlg').close(); render(); say('Preço alterado.'); }, failed);
  } else {
    const { id, k } = f.dataset, list = units(k).map(x => ({ ...x })), n = list.findIndex(x => x.l === id);
    if (n < 0) return say('Este carrinho não está mais na sua garagem. Remova o anúncio.');
    const [gone] = list.splice(n, 1);
    const sale = { id: 'v' + now(), key: k, name: byId.get(k)?.[F.name] || k, paid: gone.p, price, date: now() };
    if (change(k, () => { setUnits(k, list); sales = [...sales, sale]; }, b => { b.set(mine().collection('sales').doc(sale.id), sale); b.delete(listings().doc(id)); })) { $('#dlg').close(); render(); say('Venda registrada.'); }
  }
});
document.addEventListener('input', e => { if (e.target.name === 'city') suggest(e.target); });
document.addEventListener('input', e => { if (e.target.id === 'mq') { mq = e.target.value; drawAds(); } });
document.addEventListener('change', e => { if (e.target.id === 'mc') { mcond = e.target.value; drawAds(); } });
