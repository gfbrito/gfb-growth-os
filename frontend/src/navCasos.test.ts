// @ts-nocheck — teste node:test (rodar: node --test src/navCasos.test.ts); o tsconfig do app não carrega os tipos do Node
import test from 'node:test';
import assert from 'node:assert/strict';
import { lerNav, montarNav, aplicarNav, lerEntrada, tokenPublico } from './nav.ts';
import { abasVisiveis } from './routes.ts';

test('caso 1: link de push antigo', () => {
  assert.equal(lerEntrada('/', '?view=notificacoes').view, 'notifications');
  assert.equal(lerEntrada('/', '?view=notificacoes-personalizadas').view, 'push-campaigns');
  assert.equal(lerEntrada('/', '?view=tarefas').view, 'tasks');
  assert.equal(lerEntrada('/', '?view=NOTIFICACOES').view, 'notifications');
  const r = lerEntrada('/', '?cliente=c1&aba=crm&sub=leads');
  assert.deepEqual(r.nav, { cliente: 'c1', aba: 'crm', sub: 'leads' });
  assert.equal(r.view, undefined);
  assert.equal(lerEntrada('/', '?view=outra').view, undefined);
});

test('caso 2: caminho /notificacoes', () => {
  assert.equal(lerEntrada('/notificacoes', '').view, 'notifications');
  assert.equal(lerEntrada('/notificacoes/', '').view, 'notifications');
  assert.equal(lerEntrada('/notificacoesx', '').view, undefined);
});

test('caso 3: aba bloqueada por allowedModules', () => {
  assert.deepEqual(abasVisiveis(['crm', 'whatsapp', 'traffic'], ['crm']), ['crm']);
  assert.deepEqual(abasVisiveis(['crm', 'whatsapp', 'traffic'], null), ['crm', 'whatsapp', 'traffic']);
  assert.deepEqual(abasVisiveis(['crm', 'automacoes'], null), ['crm']);
});

test('caso 4: link público /r/<token>', () => {
  assert.equal(tokenPublico('/r/abcdefgh'), 'abcdefgh');
  assert.equal(tokenPublico('/r/abcdefgh/'), 'abcdefgh');
  assert.equal(tokenPublico('/r/' + 'a'.repeat(200)), 'a'.repeat(200));
  assert.equal(tokenPublico('/r/curto'), null);
  assert.equal(tokenPublico('/r/abc def12'), null);
  assert.equal(tokenPublico('/r/' + 'a'.repeat(201)), null);
  assert.equal(tokenPublico('/x/r/abcdefgh'), null);
});

test('caso 5: cliente inexistente ou inválido', () => {
  for (const s of ['?cliente=<b>', '?cliente=']) {
    const nav = lerNav(s);
    assert.equal(nav.cliente, undefined);
    assert.equal(montarNav(nav), '/');
  }
  assert.equal(lerNav('?cliente=nao_existe_9').cliente, 'nao_existe_9');
  assert.deepEqual(abasVisiveis(['crm', 'whatsapp'], []), []);
});

test('caso 6: voltar (lista, cliente, troca de aba, lista)', () => {
  const chamadas = [];
  const hist = {
    pushState: (_d, _t, url) => chamadas.push(['push', url]),
    replaceState: (_d, _t, url) => chamadas.push(['replace', url]),
  };
  const lista = {};
  const crm = { cliente: 'c1', aba: 'crm' };
  const tasks = { cliente: 'c1', aba: 'tasks' };
  aplicarNav(hist, lista, crm, false);
  aplicarNav(hist, crm, tasks, false);
  aplicarNav(hist, tasks, lista, false);
  assert.deepEqual(chamadas.map((c) => c[0]), ['push', 'replace', 'push']);
  assert.deepEqual(lerNav(chamadas.at(-1)[1]), {});
});
