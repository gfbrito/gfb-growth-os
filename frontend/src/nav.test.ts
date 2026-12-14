// @ts-nocheck — teste node:test (rodar: node --test src/nav.test.ts); o tsconfig do app não carrega os tipos do Node
import test from 'node:test';
import assert from 'node:assert/strict';
import { lerNav, montarNav, modoHistorico, aplicarNav } from './nav.ts';

test('ida e volta lerNav(montarNav(x))', () => {
  for (const x of [{}, { cliente: 'c1' }, { cliente: 'c1', aba: 'crm', sub: 'leads', conversa: 'x_9-Z' }]) {
    assert.deepEqual(lerNav(montarNav(x)), x);
  }
  assert.equal(montarNav({}), '/');
  assert.equal(montarNav({ conversa: 'k', cliente: 'c', sub: 's', aba: 'a' }), '?cliente=c&aba=a&sub=s&conversa=k');
});

test('valor inválido, vazio ou longo é descartado', () => {
  assert.deepEqual(lerNav('?cliente=<b>&aba=a"b&sub=&conversa=' + 'x'.repeat(65)), {});
  assert.deepEqual(lerNav('?cliente=' + 'x'.repeat(64)), { cliente: 'x'.repeat(64) });
  assert.deepEqual(lerNav('?view=tarefas'), {});
});

test('lista de clientes para cliente é push, e o contrário também', () => {
  assert.equal(modoHistorico({}, { cliente: 'c1' }, false), 'push');
  assert.equal(modoHistorico({ cliente: 'c1' }, {}, false), 'push');
  assert.equal(modoHistorico({ cliente: 'c1' }, { cliente: 'c2' }, false), 'push');
});

test('troca de aba, subaba ou conversa no mesmo cliente é replace', () => {
  assert.equal(modoHistorico({ cliente: 'c1', aba: 'crm' }, { cliente: 'c1', aba: 'tasks' }, false), 'replace');
  assert.equal(modoHistorico({ cliente: 'c1', aba: 'crm' }, { cliente: 'c1', aba: 'crm', sub: 'leads' }, false), 'replace');
  assert.equal(modoHistorico({ cliente: 'c1', aba: 'whatsapp' }, { cliente: 'c1', aba: 'whatsapp', conversa: 'k' }, false), 'replace');
});

test('entrar em aba de histórico é push', () => {
  assert.equal(modoHistorico({ cliente: 'c1', aba: 'crm' }, { cliente: 'c1', aba: 'automacoes' }, true), 'push');
});

test('mesmo estado é nada e aplicarNav não chama o histórico', () => {
  const calls = [];
  const hist = { pushState: (...a) => calls.push(['push', ...a]), replaceState: (...a) => calls.push(['replace', ...a]) };
  const e = { cliente: 'c1', aba: 'crm' };
  assert.equal(modoHistorico(e, { ...e }, false), 'nada');
  aplicarNav(hist, e, { ...e }, false);
  assert.deepEqual(calls, []);
  aplicarNav(hist, {}, e, false);
  aplicarNav(hist, e, { ...e, sub: 'leads' }, false);
  assert.deepEqual(calls, [
    ['push', null, '', '?cliente=c1&aba=crm'],
    ['replace', null, '', '?cliente=c1&aba=crm&sub=leads'],
  ]);
});

test('link de push de hoje dá cliente, aba e subaba', () => {
  assert.deepEqual(lerNav('/?cliente=c1&aba=crm&sub=leads'.slice(1)), { cliente: 'c1', aba: 'crm', sub: 'leads' });
});
