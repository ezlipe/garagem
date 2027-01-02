// Regras de segurança contra o emulador, com usuários fictícios.
import { test, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertSucceeds as ok, assertFails as no } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, writeBatch, serverTimestamp } from 'firebase/firestore';

let env;
const google = { firebase: { sign_in_provider: 'google.com' } };
const as = uid => env.authenticatedContext(uid, google).firestore();
// no teste, o administrador é um endereço fictício
const rules = readFileSync('../firestore.rules', 'utf8').replace('93f83e823f452aac1ffb625648a53f817c313796c3f76246d527bfae179096e7', createHash('sha256').update('chefe@exemplo.com').digest('hex'));
const mail = (uid, email, verified = true) => env.authenticatedContext(uid, { ...google, email, email_verified: verified }).firestore();
const photo = 'data:image/jpeg;base64,AAAA';
const anon = () => env.unauthenticatedContext().firestore();
const ad = (extra = {}) => ({ seller: 'ana', key: 'HYY35-1', name: 'Carro', price: 35, cond: 'Solto', note: '', img: '', at: 1, ...extra });

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-garagem', firestore: { rules } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, 'users/ana/cars/x'), { units: [{ p: 10, d: 1 }] });
    await setDoc(doc(db, 'users/ana/sales/v1'), { price: 30, paid: 10 });
    await setDoc(doc(db, 'contacts/ana'), { whatsapp: '5551999999999' });
    await setDoc(doc(db, 'listings/a1'), ad());
    await setDoc(doc(db, 'listings/a2'), ad({ img: photo }));
    await setDoc(doc(db, 'roles/mod@exemplo.com'), { role: 'moderador' });
    await setDoc(doc(db, 'roles/col@exemplo.com'), { role: 'colaborador' });
    await setDoc(doc(db, 'reports/r1'), { ad: 'a1', by: 'bia', at: 1 });
  });
});

test('coleção, valores pagos e vendas são só do dono', async () => {
  await ok(getDoc(doc(as('ana'), 'users/ana/cars/x')));
  for (const db of [as('bia'), anon()]) {
    await no(getDoc(doc(db, 'users/ana/cars/x')));
    await no(getDocs(collection(db, 'users/ana/sales')));
    await no(setDoc(doc(db, 'users/ana/cars/x'), { units: [] }));
  }
});

test('a chave de IA é só do dono', async () => {
  await ok(setDoc(doc(as('ana'), 'users/ana/settings/ia'), { key: 'k', model: 'm' }));
  await ok(getDoc(doc(as('ana'), 'users/ana/settings/ia')));
  for (const db of [as('bia'), anon()]) {
    await no(getDoc(doc(db, 'users/ana/settings/ia')));
    await no(setDoc(doc(db, 'users/ana/settings/ia'), { key: 'x' }));
  }
});

test('a chave de IA pela API REST (como o site lê e grava)', async () => {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const token = uid => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: uid, user_id: uid, aud: 'demo-garagem', iss: 'https://securetoken.google.com/demo-garagem', iat: now, exp: now + 600, firebase: google.firebase })}.`;
  const url = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/demo-garagem/databases/(default)/documents/users/ana/settings/ia`;
  const call = (uid, init = {}) => fetch(url, { ...init, headers: { authorization: 'Bearer ' + token(uid) } });
  const save = uid => call(uid, { method: 'PATCH', body: JSON.stringify({ fields: { key: { stringValue: 'k' }, model: { stringValue: 'm' } } }) });
  assert.equal((await call('ana')).status, 404);
  assert.equal((await save('ana')).status, 200);
  assert.equal((await (await call('ana')).json()).fields.key.stringValue, 'k');
  assert.equal((await call('bia')).status, 403);
  assert.equal((await save('bia')).status, 403);
});

test('só o vendedor altera ou apaga o anúncio', async () => {
  await ok(getDoc(doc(anon(), 'listings/a1')));
  await no(updateDoc(doc(as('bia'), 'listings/a1'), { price: 1 }));
  await no(deleteDoc(doc(as('bia'), 'listings/a1')));
  await no(updateDoc(doc(as('ana'), 'listings/a1'), { seller: 'bia' }));
  await ok(updateDoc(doc(as('ana'), 'listings/a1'), { price: 40 }));
  await ok(deleteDoc(doc(as('ana'), 'listings/a1')));
});

test('anúncio só no próprio nome e com dados válidos', async () => {
  await ok(setDoc(doc(as('ana'), 'listings/n1'), ad()));
  await no(setDoc(doc(as('bia'), 'listings/n2'), ad()));
  await no(setDoc(doc(as('ana'), 'listings/n3'), ad({ price: -1 })));
  await no(setDoc(doc(as('ana'), 'listings/n4'), ad({ img: 'https://exemplo.com/x.jpg' })));
  await no(setDoc(doc(as('ana'), 'listings/n5'), ad({ extra: true })));
});

test('celular antigo: só o dono lê e apaga', async () => {
  await ok(getDoc(doc(as('ana'), 'contacts/ana')));
  for (const db of [as('bia'), anon()]) await no(getDoc(doc(db, 'contacts/ana')));
  await no(getDocs(collection(as('bia'), 'contacts')));
  await no(setDoc(doc(as('ana'), 'contacts/ana'), { whatsapp: '5551888888888' }));
  await ok(deleteDoc(doc(as('ana'), 'contacts/ana')));
});

test('perfil: leitura pública, escrita só do dono', async () => {
  await ok(setDoc(doc(as('ana'), 'profiles/ana'), { name: 'Ana' }));
  await ok(getDoc(doc(anon(), 'profiles/ana')));
  await no(setDoc(doc(as('bia'), 'profiles/ana'), { name: 'outra' }));
});

test('login que não é do Google não grava', async () => {
  const db = env.authenticatedContext('eva', { firebase: { sign_in_provider: 'password' } }).firestore();
  await no(setDoc(doc(db, 'users/eva/cars/x'), { units: [] }));
});

test('só o administrador concede funções', async () => {
  const chefe = mail('c', 'chefe@exemplo.com'), bia = mail('bia', 'bia@exemplo.com');
  await ok(setDoc(doc(chefe, 'roles/bia@exemplo.com'), { role: 'colaborador' }));
  await ok(getDocs(collection(chefe, 'roles')));
  await ok(getDoc(doc(bia, 'roles/bia@exemplo.com')));
  await no(getDoc(doc(bia, 'roles/mod@exemplo.com')));
  await no(getDocs(collection(bia, 'roles')));
  await no(setDoc(doc(bia, 'roles/bia@exemplo.com'), { role: 'moderador' }));
  await no(setDoc(doc(mail('m', 'mod@exemplo.com'), 'roles/bia@exemplo.com'), { role: 'moderador' }));
  await no(setDoc(doc(mail('x', 'chefe@exemplo.com', false), 'roles/bia@exemplo.com'), { role: 'moderador' }));
  await no(setDoc(doc(chefe, 'roles/bia@exemplo.com'), { role: 'admin' }));
});

test('fotos do anúncio: qualquer vendedor, só nas próprias vendas', async () => {
  const put = (uid, listing, n = '0', img = photo, extra = {}) => { const db = as(uid), b = writeBatch(db); b.set(doc(db, 'listings/' + listing), ad({ seller: uid, img, pics: 1, ...extra })); b.set(doc(db, `listings/${listing}/photos/${n}`), { img }); return b.commit(); };
  await ok(put('bia', 'f1'));
  await ok(getDoc(doc(anon(), 'listings/f1/photos/0')));
  await no(put('bia', 'f2', '9'));
  await no(put('bia', 'f3', '0', photo, { pics: 7 }));
  await no(setDoc(doc(as('ana'), 'listings/f1/photos/1'), { img: photo }));
  await no(setDoc(doc(as('bia'), 'listings/f1/photos/1'), { img: 'https://exemplo.com/x.jpg' }));
  await no(deleteDoc(doc(as('ana'), 'listings/f1/photos/0')));
  const db = as('bia'), b = writeBatch(db); b.delete(doc(db, 'listings/f1')); for (let i = 0; i < 6; i++) b.delete(doc(db, 'listings/f1/photos/' + i));
  await ok(b.commit());
});

test('moderador remove anúncio e lê denúncias', async () => {
  const col = mail('col', 'col@exemplo.com'), mod = mail('m', 'mod@exemplo.com');
  await no(deleteDoc(doc(col, 'listings/a1')));
  await no(getDocs(collection(col, 'reports')));
  await no(updateDoc(doc(mod, 'listings/a1'), { price: 1 }));
  await ok(getDocs(collection(mod, 'reports')));
  await ok(deleteDoc(doc(mod, 'reports/r1')));
  await ok(deleteDoc(doc(mod, 'listings/a1')));
});

test('nome de usuário: único, um por pessoa e sem troca', async () => {
  const claim = (uid, name) => { const db = as(uid), b = writeBatch(db); b.set(doc(db, 'usernames/' + name), { uid }); b.set(doc(db, 'profiles/' + uid), { name: uid, username: name }); return b.commit(); };
  await no(claim('ana', 'mercado'));
  await no(claim('ana', 'Ana Maria'));
  await no(setDoc(doc(as('ana'), 'usernames/solto'), { uid: 'ana' }));
  await ok(claim('ana', 'ana'));
  await ok(getDoc(doc(anon(), 'usernames/ana')));
  await no(claim('bia', 'ana'));
  await no(setDoc(doc(as('bia'), 'profiles/bia'), { name: 'b', username: 'ana' }));
  await no(deleteDoc(doc(as('ana'), 'usernames/ana')));
  await no(deleteDoc(doc(as('ana'), 'profiles/ana')));
  await ok(setDoc(doc(as('ana'), 'profiles/ana'), { shelf: [] }, { merge: true }));
  const rename = (from, to, at = serverTimestamp()) => { const db = as('ana'), b = writeBatch(db); b.delete(doc(db, 'usernames/' + from)); b.set(doc(db, 'usernames/' + to), { uid: 'ana' }); b.set(doc(db, 'profiles/ana'), { name: 'ana', username: to, usernameAt: at }); return b.commit(); };
  await no(rename('ana', 'ana2', new Date(0))); // só vale a hora do servidor
  await no(claim('ana', 'sem-apagar-o-antigo'));
  await ok(rename('ana', 'ana2'));
  await no(rename('ana2', 'ana3')); // antes de 30 dias
  await no(updateDoc(doc(as('ana'), 'profiles/ana'), { usernameAt: new Date(0) }));
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'profiles/ana'), { usernameAt: new Date(Date.now() - 31 * 864e5) }));
  await ok(rename('ana2', 'ana'));
  const db = as('ana'), b = writeBatch(db); b.delete(doc(db, 'usernames/ana')); b.delete(doc(db, 'profiles/ana'));
  await ok(b.commit());
});

test('seguir: só em nome próprio', async () => {
  const f = { by: 'bia', to: 'ana', at: 1 };
  await no(setDoc(doc(as('eva'), 'follows/bia_ana'), f));
  await no(setDoc(doc(as('bia'), 'follows/outro'), f));
  await no(setDoc(doc(as('bia'), 'follows/bia_bia'), { by: 'bia', to: 'bia', at: 1 }));
  await ok(setDoc(doc(as('bia'), 'follows/bia_ana'), f));
  await ok(getDoc(doc(anon(), 'follows/bia_ana')));
  await no(deleteDoc(doc(as('eva'), 'follows/bia_ana')));
  await ok(deleteDoc(doc(as('bia'), 'follows/bia_ana')));
});

test('histórico de preços: só junto com a venda e sem identificação', async () => {
  const sale = { key: 'K-1', price: 20, paid: null }, point = { key: 'K-1', price: 20, cond: 'Loose', at: 1 };
  await no(setDoc(doc(as('ana'), 'history/h1'), point));
  const sell = (extra = {}) => { const db = as('ana'), b = writeBatch(db); b.set(doc(db, 'users/ana/sales/h1'), sale); b.set(doc(db, 'history/h1'), { ...point, ...extra }); return b.commit(); };
  await no(sell({ price: 999 }));
  await no(sell({ by: 'ana' }));
  await ok(sell());
  await ok(getDoc(doc(anon(), 'history/h1')));
  await no(deleteDoc(doc(as('bia'), 'history/h1')));
  await no(deleteDoc(doc(as('ana'), 'history/h1')));
  const db = as('ana'), b = writeBatch(db); b.delete(doc(db, 'users/ana/sales/h1')); b.delete(doc(db, 'history/h1'));
  await ok(b.commit());
});

test('foto de perfil e estado do anúncio', async () => {
  await ok(setDoc(doc(as('ana'), 'profiles/ana'), { name: 'a', photo: 'data:image/jpeg;base64,AAAA' }));
  await no(setDoc(doc(as('ana'), 'profiles/ana'), { name: 'a', photo: 'javascript:alert(1)' }));
  await ok(setDoc(doc(as('ana'), 'listings/c1'), ad({ cond: 'Loose com detalhes' })));
  await no(setDoc(doc(as('ana'), 'listings/c2'), ad({ cond: 'qualquer' })));
});

test('o administrador pode repetir o CPF de outra conta, sem tomar o registro', async () => {
  const dani = as('dani'), b = writeBatch(dani);
  b.set(doc(dani, 'users/dani/private/cadastro'), { doc: '999' });
  b.set(doc(dani, 'documentos/999'), { uid: 'dani' });
  await ok(b.commit());
  const chefe = mail('c', 'chefe@exemplo.com');
  await ok(setDoc(doc(chefe, 'users/c/private/cadastro'), { doc: '999' }));
  await ok(setDoc(doc(chefe, 'users/c/private/cadastro'), { doc: '999', name: 'C' }));
  await no(setDoc(doc(chefe, 'documentos/999'), { uid: 'c' }));
  await no(setDoc(doc(chefe, 'users/dani/private/cadastro'), { doc: '999' }));
  await no(setDoc(doc(mail('z', 'z@exemplo.com'), 'users/z/private/cadastro'), { doc: '999' }));
});

test('CPF/CNPJ: um por conta, e ninguém lê o dos outros', async () => {
  const cad = uid => doc(as(uid), `users/${uid}/private/cadastro`);
  const save = (uid, n, old) => { const db = as(uid), b = writeBatch(db); if (old) b.delete(doc(db, 'documentos/' + old)); b.set(doc(db, `users/${uid}/private/cadastro`), { doc: n }); b.set(doc(db, 'documentos/' + n), { uid }); return b.commit(); };
  await no(setDoc(cad('ana'), { doc: '111' }));
  await no(setDoc(doc(as('ana'), 'documentos/111'), { uid: 'ana' }));
  await ok(save('ana', '111'));
  await ok(setDoc(cad('ana'), { doc: '111', name: 'Ana' }));
  await ok(getDoc(doc(as('ana'), 'documentos/111')));
  await ok(getDoc(doc(as('bia'), 'documentos/222')));
  await no(getDoc(doc(as('bia'), 'documentos/111')));
  await no(getDoc(doc(anon(), 'documentos/222')));
  await no(getDoc(cad('bia') && doc(as('bia'), 'users/ana/private/cadastro')));
  await no(save('bia', '111'));
  await no(deleteDoc(doc(as('bia'), 'documentos/111')));
  await no(save('ana', '333')); // depois de salvo, o documento não muda
  await no(save('ana', '333', '111'));
  await ok(setDoc(doc(as('ana'), 'profiles/ana'), { name: 'a' }));
  await no(deleteDoc(cad('ana'))); // não dá para apagar e cadastrar outro
  const db = as('ana'), b = writeBatch(db); b.delete(doc(db, 'profiles/ana')); b.delete(doc(db, 'users/ana/private/cadastro')); await ok(b.commit());
  await ok(deleteDoc(doc(as('ana'), 'documentos/111')));
  await ok(save('bia', '111'));
  // cadastro de antes do registro: no login o documento é registrado
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'users/eva/private/cadastro'), { doc: '444' }));
  await ok(setDoc(doc(as('eva'), 'documentos/444'), { uid: 'eva' }));
});

test('pedido: só as duas partes, cada passo por quem pode', async () => {
  const to = { name: 'B', street: 'R', number: '1', complement: '', district: 'C', city: 'POA', uf: 'RS', cep: '90000000' };
  const order = { buyer: 'bia', seller: 'ana', key: 'HYY35-1', name: 'Carro', price: 35, cond: 'Solto', way: 'pac', ship: 20, status: 'novo', at: 1, doc: '111', address: 'x', to, group: 'g' };
  const place = (extra = {}) => { const db = as('bia'), b = writeBatch(db); b.set(doc(db, 'orders/a1'), { ...order, ...extra }); b.update(doc(db, 'listings/a1'), { reserved: true }); return b.commit(); };
  const set = (uid, patch) => updateDoc(doc(as(uid), 'orders/a1'), patch);
  await no(place({ price: 1 }));
  await ok(place());
  await ok(getDoc(doc(as('ana'), 'orders/a1')));
  await no(getDoc(doc(as('eva'), 'orders/a1')));
  await no(set('bia', { status: 'aceito' }));
  await ok(set('ana', { status: 'aceito' }));
  await no(set('bia', { label: 'L1' }));
  await ok(set('ana', { label: 'L1' }));
  await no(set('ana', { label: 'L2' }));
  await ok(set('ana', { status: 'enviado', tracking: 'BR1' }));
  await no(set('ana', { status: 'recebido' }));
  await ok(set('bia', { status: 'recebido' }));
});
