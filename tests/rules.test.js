// Regras de segurança contra o emulador, com usuários fictícios.
import { test, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds as ok, assertFails as no } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection } from 'firebase/firestore';

let env;
const google = { firebase: { sign_in_provider: 'google.com' } };
const as = uid => env.authenticatedContext(uid, google).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const ad = (extra = {}) => ({ seller: 'ana', key: 'HYY35-1', name: 'Carro', price: 35, cond: 'Solto', note: '', img: '', at: 1, ...extra });

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-garagem', firestore: { rules: readFileSync('../firestore.rules', 'utf8') } });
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

test('telefone: só com login, um por vez', async () => {
  await ok(getDoc(doc(as('bia'), 'contacts/ana')));
  await no(getDoc(doc(anon(), 'contacts/ana')));
  await no(getDocs(collection(as('bia'), 'contacts')));
  await no(setDoc(doc(as('bia'), 'contacts/ana'), { whatsapp: '5551888888888' }));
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
