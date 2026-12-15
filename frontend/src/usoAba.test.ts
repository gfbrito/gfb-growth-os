// @ts-nocheck — teste node:test (rodar: node --test src/usoAba.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { chaveDaAbertura, deveContar, contarAbertura } from './usoAba.ts';

test('mesma chave não conta duas vezes; troca de aba conta', () => {
  const a = chaveDaAbertura('c1', 'traffic', 'client-portal');
  assert.deepEqual(a, { tab: 'traffic', clientId: 'c1' });
  assert.equal(deveContar(null, a), true);
  assert.equal(deveContar(a, chaveDaAbertura('c1', 'traffic', 'client-portal')), false);
  assert.equal(deveContar(a, chaveDaAbertura('c1', 'crm', 'client-portal')), true);
  assert.equal(deveContar(a, chaveDaAbertura('c2', 'traffic', 'client-portal')), true);
});

test('tela da agência sai com clientId null', () => {
  assert.deepEqual(chaveDaAbertura('c1', 'traffic', 'users'), { tab: 'users', clientId: null });
  assert.deepEqual(chaveDaAbertura(null, 'traffic', 'push-campaigns'), { tab: 'push-campaigns', clientId: null });
});

test('client-portal sem cliente, new-client e edit-client não contam', () => {
  assert.equal(chaveDaAbertura(null, 'traffic', 'client-portal'), null);
  assert.equal(chaveDaAbertura('c1', 'traffic', 'new-client'), null);
  assert.equal(chaveDaAbertura('c1', 'traffic', 'edit-client'), null);
  assert.equal(deveContar(null, null), false);
});

test('portal sem aba liberada não conta; voltar de tela sem chave conta de novo', () => {
  assert.equal(chaveDaAbertura('c1', null, 'client-portal'), null);
  const a = chaveDaAbertura('c1', 'crm', 'client-portal');
  // App zera o ref quando a chave é null (ex.: edit-client), então a volta conta
  assert.equal(deveContar(null, a), true);
});

test('contarAbertura engole erro de rede', async () => {
  const antes = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('fora do ar'); };
  try {
    contarAbertura({ tab: 'crm', clientId: 'c1' });
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    globalThis.fetch = antes;
  }
});
