// Servidor de frete da G164 (Cloudflare Workers). Os tokens da SuperFrete ficam só aqui, nunca no site.
// Cada vendedor conecta a própria conta: a etiqueta é paga com a carteira dele. O token fica no KV `TOKENS` (binding).
// Variáveis: SUPERFRETE_TOKEN (secreta, só para cotar quando o vendedor não conectou), SUPERFRETE_URL (padrão: ambiente de teste), FIREBASE_PROJECT,
// FIREBASE_KEY (apiKey pública do app web), ORIGIN, CONTACT (e-mail técnico).

export const SERVICES = { pac: 1, sedex: 2, mini: 17, jadlog: 3, loggi: 31, jt: 33 };
// shortcut: caixa única estimada para miniaturas em cartela; medir de verdade se a SuperFrete cobrar diferença
export const box = n => ({ height: Math.min(4 + 3 * (n - 1), 40), width: 16, length: 24, weight: Math.round((0.3 + 0.1 * (n - 1)) * 100) / 100 });

class Fail extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const zip = v => { const z = String(v || '').replace(/\D/g, ''); if (z.length !== 8) throw new Fail('CEP inválido.'); return z; };
const idOk = v => { if (typeof v !== 'string' || !/^[\w-]{1,100}$/.test(v)) throw new Fail('Pedido inválido.'); return v; };

async function superfrete(env, token, path, body) {
  const res = await fetch(`${env.SUPERFRETE_URL || 'https://sandbox.superfrete.com'}/api/v0/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'user-agent': `G164/1.0 (${env.CONTACT})`, 'content-type': 'application/json', accept: 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401) throw new Fail('A SuperFrete recusou o token. Gere outro e conecte de novo.', 401);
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
  const app = request.headers.get('x-firebase-appcheck');
  return { uid: u.localId, token, auth: { authorization: `Bearer ${token}`, ...(app ? { 'x-firebase-appcheck': app } : {}) } };
}

// Firestore com o login de quem chamou: valem as mesmas regras do site
const decode = v => 'mapValue' in v ? fields(v.mapValue.fields) : 'integerValue' in v ? +v.integerValue : 'nullValue' in v ? null : Object.values(v)[0];
const fields = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, decode(v)]));
const docUrl = (env, path) => `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT}/databases/(default)/documents/${path}`;
async function getDoc(env, user, path) {
  const res = await fetch(docUrl(env, path), { headers: user.auth });
  if (!res.ok) throw new Fail('Não consegui ler o pedido ou o cadastro.', res.status === 404 ? 404 : 403);
  const d = await res.json();
  return { ...fields(d.fields), updateTime: d.updateTime };
}
async function orderList(env, user, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 20) throw new Fail('Pedido inválido.');
  return Promise.all([...new Set(ids)].map(async id => ({ ...(await getDoc(env, user, 'orders/' + idOk(id))), id })));
}

const tokens = env => { if (!env.TOKENS) throw new Fail('Servidor sem o armazenamento de tokens (KV TOKENS).', 500); return env.TOKENS; };
async function sellerToken(env, uid) {
  const token = await tokens(env).get(uid);
  if (!token) throw new Fail('O vendedor não está com a SuperFrete conectada.', 409);
  return token;
}
const panel = env => `https://${String(env.SUPERFRETE_URL || 'sandbox').includes('sandbox') ? 'sandbox' : 'web'}.superfrete.com/#/integrations`;
const account = async (env, token) => {
  const u = await superfrete(env, token, 'user');
  return { connected: true, name: String(u.name || u.firstname || u.email || ''), balance: Number(u.balance) || 0, panel: panel(env) };
};

export const routes = {
  async connect(env, request, { token }) {
    const user = await whoIs(env, request);
    if (typeof token !== 'string' || !/^[\w.~+\/=-]{20,4000}$/.test(token)) throw new Fail('Esse não parece um token da SuperFrete.');
    const info = await account(env, token); // só guarda token que a SuperFrete aceita
    await tokens(env).put(user.uid, token);
    return info;
  },

  async account(env, request) {
    const user = await whoIs(env, request), token = await tokens(env).get(user.uid);
    if (!token) return { connected: false, panel: panel(env) };
    try { return await account(env, token); }
    catch (e) { if (e.status !== 401) throw e; return { connected: false, panel: panel(env) }; }
  },

  async disconnect(env, request) {
    const user = await whoIs(env, request);
    await tokens(env).delete(user.uid);
    return { connected: false, panel: panel(env) };
  },

  async quote(env, request, { from, to, count, seller }) {
    const n = Math.min(Math.max(Math.trunc(+count) || 1, 1), 20);
    const body = { from: { postal_code: zip(from) }, to: { postal_code: zip(to) }, services: Object.values(SERVICES).join(','), package: box(n) };
    // cota na conta do vendedor, que é quem paga a etiqueta
    const own = seller ? await env.TOKENS?.get(idOk(seller)) : null;
    const list = await superfrete(env, own || env.SUPERFRETE_TOKEN, 'calculator', body)
      .catch(e => { if (!own || e.status !== 401) throw e; return superfrete(env, env.SUPERFRETE_TOKEN, 'calculator', body); });
    const out = {};
    for (const s of list) {
      const way = Object.keys(SERVICES).find(k => SERVICES[k] === Number(s.id)), price = Number(s.price);
      if (way && !s.error && !s.has_error && price > 0) out[way] = [s.name, price, Number(s.delivery_time) || 0];
    }
    return out;
  },

  // cria a etiqueta de um pacote (pedidos do mesmo comprador e vendedor) e paga com o saldo da carteira
  async label(env, request, { ids }) {
    const user = await whoIs(env, request), token = await sellerToken(env, user.uid);
    const list = await orderList(env, user, ids), [o] = list;
    if (list.some(x => x.seller !== user.uid || x.buyer !== o.buyer || x.status !== 'aceito' || x.way !== o.way || x.group !== o.group || !x.to)) throw new Fail('Esses pedidos não podem ir na mesma etiqueta.');
    const labels = [...new Set(list.map(x => x.label).filter(Boolean))];
    if (labels.length > 1) throw new Fail('Esses pedidos já têm etiquetas diferentes.');
    let label = labels[0];
    if (!label) {
      const c = (await getDoc(env, user, `users/${user.uid}/private/cadastro`));
      const party = a => ({ name: String(a.name), address: String(a.street).slice(0, 50), number: String(a.number).slice(0, 10), complement: String(a.complement || ''), district: String(a.district), city: String(a.city), state_abbr: String(a.uf), postal_code: zip(a.cep) });
      const cart = await superfrete(env, token, 'cart', {
        from: { ...party(c), ...(c.phone ? { phone: c.phone } : {}) },
        to: { ...party(o.to), document: String(o.doc) },
        service: SERVICES[o.way], volumes: box(list.length), platform: 'G164', options: { insurance_value: null, tags: [{ tag: o.group }] },
        products: list.map(x => ({ name: String(x.name).slice(0, 80), quantity: 1, unitary_value: x.price })),
      });
      label = cart.id;
      // grava antes de pagar: se o pagamento falhar, tentar de novo usa a mesma etiqueta
      for (const x of list) {
        const res = await fetch(`${docUrl(env, 'orders/' + x.id)}?updateMask.fieldPaths=label&currentDocument.updateTime=${encodeURIComponent(x.updateTime)}`,
          { method: 'PATCH', headers: { ...user.auth, 'content-type': 'application/json' }, body: JSON.stringify({ fields: { label: { stringValue: label } } }) });
        if (!res.ok) throw new Fail('Não consegui ligar a etiqueta ao pedido. Tente de novo.', 409);
      }
    }
    const info = await superfrete(env, token, 'order/info/' + idOk(label));
    if (info.status === 'pending') await superfrete(env, token, 'checkout', { orders: [label] });
    return { label };
  },

  async print(env, request, { ids }) {
    const user = await whoIs(env, request), list = await orderList(env, user, ids);
    if (list.some(x => x.seller !== user.uid || !x.label)) throw new Fail('Etiqueta não encontrada.', 404);
    return { url: (await superfrete(env, await sellerToken(env, user.uid), 'tag/print', { orders: [...new Set(list.map(x => x.label))] })).url };
  },

  async track(env, request, { ids }) {
    const user = await whoIs(env, request), [o] = await orderList(env, user, ids); // as regras só deixam comprador e vendedor lerem
    if (!o.label) throw new Fail('Este pedido não tem etiqueta.', 404);
    const i = await superfrete(env, await sellerToken(env, o.seller), 'order/info/' + idOk(o.label));
    return { status: String(i.status || ''), tracking: String(i.tracking || '') };
  },
};

export default {
  async fetch(request, env) {
    env = { ORIGIN: 'https://ezlipe.github.io', ...env };
    const headers = { 'access-control-allow-origin': env.ORIGIN, 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck', 'access-control-allow-methods': 'POST', vary: 'origin' };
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
