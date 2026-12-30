// Servidor de frete da G164 (Cloudflare Workers). O token da SuperFrete fica só aqui, nunca no site.
// Variáveis: SUPERFRETE_TOKEN (secreta), SUPERFRETE_URL (padrão: ambiente de teste), FIREBASE_PROJECT,
// FIREBASE_KEY (apiKey pública do app web), ORIGIN, CONTACT (e-mail técnico),
// LABEL_SELLERS (e-mails que podem gastar o saldo da carteira com etiquetas, separados por vírgula).

export const SERVICES = { pac: 1, sedex: 2, mini: 17, jadlog: 3, loggi: 31, jt: 33 };
// shortcut: caixa única estimada para miniaturas em cartela; medir de verdade se a SuperFrete cobrar diferença
export const box = n => ({ height: Math.min(4 + 3 * (n - 1), 40), width: 16, length: 24, weight: Math.round((0.3 + 0.1 * (n - 1)) * 100) / 100 });

class Fail extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const zip = v => { const z = String(v || '').replace(/\D/g, ''); if (z.length !== 8) throw new Fail('CEP inválido.'); return z; };
const idOk = v => { if (typeof v !== 'string' || !/^[\w-]{1,100}$/.test(v)) throw new Fail('Pedido inválido.'); return v; };

async function superfrete(env, path, body) {
  const res = await fetch(`${env.SUPERFRETE_URL || 'https://sandbox.superfrete.com'}/api/v0/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${env.SUPERFRETE_TOKEN}`, 'user-agent': `G164/1.0 (${env.CONTACT})`, 'content-type': 'application/json', accept: 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) { console.error(path, res.status, JSON.stringify(data)); throw new Fail(data?.message || 'A SuperFrete não respondeu como esperado.', 502); }
  return data;
}

// quem chama: o login do Firebase é conferido no Google
async function whoIs(env, request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  if (!token) throw new Fail('Entre na sua conta.', 401);
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_KEY}`,
    { method: 'POST', headers: { 'content-type': 'application/json', referer: env.ORIGIN + '/' }, body: JSON.stringify({ idToken: token }) });
  const u = (await res.json().catch(() => ({}))).users?.[0];
  if (!res.ok || !u) throw new Fail('Sessão expirada. Entre de novo.', 401);
  return { uid: u.localId, email: u.emailVerified ? String(u.email).toLowerCase() : '', token };
}

// Firestore com o login de quem chamou: valem as mesmas regras do site
const decode = v => 'mapValue' in v ? fields(v.mapValue.fields) : 'integerValue' in v ? +v.integerValue : 'nullValue' in v ? null : Object.values(v)[0];
const fields = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, decode(v)]));
const docUrl = (env, path) => `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT}/databases/(default)/documents/${path}`;
async function getDoc(env, user, path) {
  const res = await fetch(docUrl(env, path), { headers: { authorization: `Bearer ${user.token}` } });
  if (!res.ok) throw new Fail('Não consegui ler o pedido ou o cadastro.', res.status === 404 ? 404 : 403);
  const d = await res.json();
  return { ...fields(d.fields), updateTime: d.updateTime };
}
async function orderList(env, user, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 20) throw new Fail('Pedido inválido.');
  return Promise.all([...new Set(ids)].map(async id => ({ ...(await getDoc(env, user, 'orders/' + idOk(id))), id })));
}

export const routes = {
  async quote(env, request, { from, to, count }) {
    const n = Math.min(Math.max(Math.trunc(+count) || 1, 1), 20);
    const list = await superfrete(env, 'calculator', { from: { postal_code: zip(from) }, to: { postal_code: zip(to) }, services: Object.values(SERVICES).join(','), package: box(n) });
    const out = {};
    for (const s of list) {
      const way = Object.keys(SERVICES).find(k => SERVICES[k] === Number(s.id)), price = Number(s.price);
      if (way && !s.error && !s.has_error && price > 0) out[way] = [s.name, price, Number(s.delivery_time) || 0];
    }
    return out;
  },

  // cria a etiqueta de um pacote (pedidos do mesmo comprador e vendedor) e paga com o saldo da carteira
  async label(env, request, { ids }) {
    const user = await whoIs(env, request);
    if (!(env.LABEL_SELLERS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean).includes(user.email)) throw new Fail('Sua conta não gera etiquetas pelo site.', 403);
    const list = await orderList(env, user, ids), [o] = list;
    if (list.some(x => x.seller !== user.uid || x.buyer !== o.buyer || x.status !== 'aceito' || x.way !== o.way || x.group !== o.group || !x.to)) throw new Fail('Esses pedidos não podem ir na mesma etiqueta.');
    const labels = [...new Set(list.map(x => x.label).filter(Boolean))];
    if (labels.length > 1) throw new Fail('Esses pedidos já têm etiquetas diferentes.');
    let label = labels[0];
    if (!label) {
      const c = (await getDoc(env, user, `users/${user.uid}/private/cadastro`));
      const party = a => ({ name: String(a.name), address: String(a.street).slice(0, 50), number: String(a.number).slice(0, 10), complement: String(a.complement || ''), district: String(a.district), city: String(a.city), state_abbr: String(a.uf), postal_code: zip(a.cep) });
      const cart = await superfrete(env, 'cart', {
        from: { ...party(c), ...(c.phone ? { phone: c.phone } : {}) },
        to: { ...party(o.to), document: String(o.doc) },
        service: SERVICES[o.way], volumes: box(list.length), platform: 'G164', options: { insurance_value: null, tags: [{ tag: o.group }] },
        products: list.map(x => ({ name: String(x.name).slice(0, 80), quantity: 1, unitary_value: x.price })),
      });
      label = cart.id;
      // grava antes de pagar: se o pagamento falhar, tentar de novo usa a mesma etiqueta
      for (const x of list) {
        const res = await fetch(`${docUrl(env, 'orders/' + x.id)}?updateMask.fieldPaths=label&currentDocument.updateTime=${encodeURIComponent(x.updateTime)}`,
          { method: 'PATCH', headers: { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ fields: { label: { stringValue: label } } }) });
        if (!res.ok) throw new Fail('Não consegui ligar a etiqueta ao pedido. Tente de novo.', 409);
      }
    }
    const info = await superfrete(env, 'order/info/' + idOk(label));
    if (info.status === 'pending') await superfrete(env, 'checkout', { orders: [label] });
    return { label };
  },

  async print(env, request, { ids }) {
    const user = await whoIs(env, request), list = await orderList(env, user, ids);
    if (list.some(x => x.seller !== user.uid || !x.label)) throw new Fail('Etiqueta não encontrada.', 404);
    return { url: (await superfrete(env, 'tag/print', { orders: [...new Set(list.map(x => x.label))] })).url };
  },

  async track(env, request, { ids }) {
    const user = await whoIs(env, request), [o] = await orderList(env, user, ids); // as regras só deixam comprador e vendedor lerem
    if (!o.label) throw new Fail('Este pedido não tem etiqueta.', 404);
    const i = await superfrete(env, 'order/info/' + idOk(o.label));
    return { status: String(i.status || ''), tracking: String(i.tracking || '') };
  },
};

export default {
  async fetch(request, env) {
    env = { ORIGIN: 'https://ezlipe.github.io', ...env };
    const headers = { 'access-control-allow-origin': env.ORIGIN, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST', vary: 'origin' };
    const reply = (data, status = 200) => Response.json(data, { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const route = new URL(request.url).pathname.slice(1);
    if (request.method !== 'POST' || !Object.hasOwn(routes, route) || request.headers.get('origin') !== env.ORIGIN) return reply({ error: 'Não encontrado.' }, 404);
    try {
      return reply(await routes[route](env, request, await request.json()));
    } catch (e) {
      console.error(e);
      return reply({ error: e instanceof Fail ? e.message : 'Erro no servidor de frete.' }, e instanceof Fail ? e.status : 500);
    }
  },
};
