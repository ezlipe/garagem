// node worker/frete.test.mjs
import assert from 'node:assert';
import app, { box } from './frete.js';

const env = { SUPERFRETE_TOKEN: 't', FIREBASE_PROJECT: 'p', FIREBASE_KEY: 'k', CONTACT: 'a@b.c', LABEL_SELLERS: 'Dono@x.com' };
const val = v => typeof v === 'object' ? { mapValue: { fields: enc(v) } } : typeof v === 'number' ? { doubleValue: v } : { stringValue: v };
const enc = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
const addr = { name: 'A', street: 'Rua', number: '1', district: 'C', city: 'POA', uf: 'RS', cep: '90000-000' };
const docs = { 'orders/o1': { seller: 's', buyer: 'b', status: 'aceito', way: 'pac', group: 'g', name: 'Carro', price: 30, doc: '52998224725', to: addr }, 'users/s/private/cadastro': { ...addr, phone: '51999998888' } };
let log = [], email = 'dono@x.com', paid = false;
globalThis.fetch = async (url, o = {}) => {
  const body = o.body && JSON.parse(o.body);
  log.push([String(url), body]);
  if (url.includes('accounts:lookup')) return Response.json({ users: [{ localId: 's', email, emailVerified: true }] });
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
email = 'intruso@x.com';
assert.equal((await call('label', { ids: ['o1'] }))[0], 403, 'fora da lista não gasta saldo');
email = 'dono@x.com';
assert.equal((await call('label', { ids: ['../x'] }))[0], 400);
assert.deepEqual(await call('label', { ids: ['o1'] }), [200, { label: 'L1' }]);
assert.deepEqual(await call('label', { ids: ['o1'] }), [200, { label: 'L1' }]);
assert.equal(log.filter(([u]) => u.endsWith('/cart')).length, 1, 'não cria duas etiquetas');
assert.equal(log.filter(([u]) => u.endsWith('/checkout')).length, 1, 'não paga duas vezes');
assert.equal(log.find(([u]) => u.endsWith('/cart'))[1].to.document, '52998224725');
console.log('ok');
