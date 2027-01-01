// node worker/frete.test.mjs
import assert from 'node:assert';
import app, { box } from './frete.js';

const env = { SUPERFRETE_TOKEN: 't', FIREBASE_PROJECT: 'p', FIREBASE_KEY: 'k', CONTACT: 'a@b.c' };
const kv = new Map(), good = 'seller-token-'.padEnd(40, 'x');
env.TOKENS = { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } };
const val = v => typeof v === 'object' ? { mapValue: { fields: enc(v) } } : typeof v === 'number' ? { doubleValue: v } : { stringValue: v };
const enc = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
const addr = { name: 'A', street: 'Rua', number: '1', district: 'C', city: 'POA', uf: 'RS', cep: '90000-000' };
const docs = { 'orders/o1': { seller: 's', buyer: 'b', status: 'aceito', way: 'pac', group: 'g', name: 'Carro', price: 30, doc: '52998224725', to: addr }, 'users/s/private/cadastro': { ...addr, phone: '51999998888' } };
let log = [], uid = 's', paid = false, used = [];
globalThis.fetch = async (url, o = {}) => {
  const body = o.body && JSON.parse(o.body);
  log.push([String(url), body]);
  const auth = (o.headers?.authorization || '').replace('Bearer ', '');
  if (url.includes('superfrete')) {
    used.push([url.split('/v0/')[1], auth]);
    if (auth !== 't' && auth !== good) return Response.json({ message: 'no' }, { status: 401 });
  }
  if (url.endsWith('/user')) return Response.json({ name: 'Loja', balance: 12.5 });
  if (url.includes('accounts:lookup')) return Response.json({ users: [{ localId: uid }] });
  if (url.includes('firestore')) {
    const path = url.split('/documents/')[1].split('?')[0];
    if (o.method === 'PATCH') { docs[path].label = body.fields.label.stringValue; return Response.json({}); }
    return Response.json({ fields: enc(docs[path]), updateTime: 't1' });
  }
  if (url.endsWith('/calculator')) return Response.json([{ id: 1, name: 'PAC', price: '20.5', delivery_time: 5 }, { id: 31, name: 'Loggi', has_error: true, error: 'x' }]);
  if (url.endsWith('/cart')) return Response.json({ id: 'L1' });
  if (url.includes('/order/info/')) return Response.json({ status: paid ? 'released' : 'pending', tracking: '' });
  if (url.endsWith('/checkout')) { paid = true; return Response.json({ success: true }); }
  throw new Error('rota inesperada ' + url);
};
const call = async (route, body, origin = 'https://ezlipe.github.io') => {
  const res = await app.fetch(new Request('https://w/' + route, { method: 'POST', headers: { origin, authorization: 'Bearer x' }, body: JSON.stringify(body) }), env);
  return [res.status, await res.json()];
};
console.error = () => {};

assert.deepEqual(box(1), { height: 4, width: 16, length: 24, weight: 0.3 });
assert.deepEqual((await call('quote', { from: '90000000', to: '01000-000', count: 1 }))[1], { pac: ['PAC', 20.5, 5] });
assert.equal((await call('quote', { from: '1', to: '01000000' }))[0], 400);
assert.equal((await call('quote', {}, 'https://outro.site'))[0], 404);
assert.equal((await call('label', { ids: ['o1'] }))[0], 409, 'sem conta conectada não há etiqueta');
assert.equal((await call('connect', { token: 'curto' }))[0], 400);
assert.equal((await call('connect', { token: 'recusado'.padEnd(40, 'x') }))[0], 401);
assert.equal(kv.size, 0, 'token recusado não é guardado');
const [, info] = await call('connect', { token: good });
assert.equal(info.balance, 12.5);
assert.ok(!JSON.stringify(info).includes(good), 'o token nunca volta para o site');
uid = 'outro';
assert.equal((await call('account', {}))[1].connected, false, 'cada um só vê a própria conexão');
assert.equal((await call('label', { ids: ['o1'] }))[0], 409);
uid = 's';
assert.equal((await call('label', { ids: ['../x'] }))[0], 400);
assert.deepEqual(await call('label', { ids: ['o1'] }), [200, { label: 'L1' }]);
assert.deepEqual(await call('label', { ids: ['o1'] }), [200, { label: 'L1' }]);
assert.equal(log.filter(([u]) => u.endsWith('/cart')).length, 1, 'não cria duas etiquetas');
assert.equal(log.filter(([u]) => u.endsWith('/checkout')).length, 1, 'não paga duas vezes');
assert.equal(log.find(([u]) => u.endsWith('/cart'))[1].to.document, '52998224725');
assert.ok(used.filter(([p]) => p === 'cart' || p === 'checkout').every(([, t]) => t === good), 'quem paga é a carteira do vendedor');
uid = 'b'; used = [];
assert.equal((await call('track', { ids: ['o1'] }))[0], 200);
assert.equal(used[0][1], good, 'o comprador rastreia pela conta do vendedor');
await call('quote', { from: '90000000', to: '01000000', seller: 's' });
assert.equal(used.at(-1)[1], good, 'cotação na conta do vendedor');
kv.set('s', 'revogado'.padEnd(40, 'x'));
assert.equal((await call('quote', { from: '90000000', to: '01000000', seller: 's' }))[0], 200, 'token revogado cota pela plataforma');
uid = 's';
assert.equal((await call('account', {}))[1].connected, false);
await call('disconnect', {});
assert.equal(kv.size, 0);
console.log('ok');

// App Check: a verificação que veio do site segue junto para o Firestore
{
  const seen = [], real = globalThis.fetch;
  globalThis.fetch = (url, o = {}) => { if (String(url).includes('firestore')) seen.push(o.headers['x-firebase-appcheck']); return real(url, o); };
  await app.fetch(new Request('https://w/print', { method: 'POST', headers: { origin: 'https://ezlipe.github.io', authorization: 'Bearer x', 'x-firebase-appcheck': 'ac' }, body: JSON.stringify({ ids: ['o1'] }) }), env);
  assert.ok(seen.length && seen.every(x => x === 'ac'), 'App Check não repassado');
  globalThis.fetch = real;
  const pre = await app.fetch(new Request('https://w/print', { method: 'OPTIONS' }), env);
  assert.match(pre.headers.get('access-control-allow-headers'), /x-firebase-appcheck/);
}
console.log('app check ok');
