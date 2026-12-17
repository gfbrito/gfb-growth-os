// @ts-nocheck — teste node:test; o tsconfig do app não carrega os tipos do Node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  acaoDoEvento, avisoResponsavel, caixa32eLigada, deveManterCanal, intervaloPolling, juntarMensagens, lerEventoCaixa,
  proximaEspera, somarAcoes, ESPERA_MAX_MS, POLLING_NORMAL_MS, MAX_FALHAS_SEM_ABRIR, acaoAposFalha,
} from './inboxEventos.ts';

test('chave 32E: só "1" liga', () => {
  assert.equal(caixa32eLigada('1'), true);
  for (const v of [undefined, null, '', '0', 'true']) assert.equal(caixa32eLigada(v), false);
});

test('proximaEspera: cresce, tem teto e variação limitada', () => {
  assert.equal(proximaEspera(0, () => 0), 1_000);
  assert.equal(proximaEspera(1, () => 0), 2_000);
  assert.equal(proximaEspera(3, () => 0), 8_000);
  assert.equal(proximaEspera(2, () => 1), 4_800);
  assert.equal(proximaEspera(50, () => 1), ESPERA_MAX_MS);
  assert.equal(proximaEspera(NaN, () => NaN), 1_000);
  let ant = 0;
  for (let i = 0; i < 10; i++) { const v = proximaEspera(i, () => 0); assert.ok(v >= ant); ant = v; }
});

test('deveManterCanal e intervaloPolling', () => {
  assert.equal(deveManterCanal(true, 1, true), true);
  assert.equal(deveManterCanal(true, 1, false), false);
  assert.equal(deveManterCanal(true, 0, true), false);
  assert.equal(deveManterCanal(false, 1, true), false);
  assert.equal(intervaloPolling(false, false, true), POLLING_NORMAL_MS);
  assert.equal(intervaloPolling(false, true, false), POLLING_NORMAL_MS);
  assert.equal(intervaloPolling(true, true, true), null);
  assert.equal(intervaloPolling(true, false, false), null);
  assert.equal(intervaloPolling(true, false, true), 15_000);
  assert.equal(intervaloPolling(true, false, true), POLLING_NORMAL_MS);
});

test('lerEventoCaixa: tipo desconhecido some; JSON ruim vira dados vazios', () => {
  assert.equal(lerEventoCaixa('outro', '{}'), null);
  assert.deepEqual(lerEventoCaixa('message.new', '{"conversationId":"a"}'), { tipo: 'message.new', dados: { conversationId: 'a' } });
  assert.deepEqual(lerEventoCaixa('unread', 'x'), { tipo: 'unread', dados: {} });
  assert.deepEqual(lerEventoCaixa('resync', '{}').dados, {});
});

test('acaoDoEvento', () => {
  const ev = (tipo, dados) => ({ tipo, dados });
  assert.deepEqual(acaoDoEvento(ev('message.new', { clientId: 'c1', conversationId: 'v1' }), 'c1', 'v1'), { lista: true, mensagens: true });
  assert.deepEqual(acaoDoEvento(ev('message.new', { clientId: 'c1', conversationId: 'v2' }), 'c1', 'v1'), { lista: true, mensagens: false });
  assert.deepEqual(acaoDoEvento(ev('message.status', { clientId: 'c1', conversationId: 'v1' }), 'c1', 'v1'), { lista: true, mensagens: true });
  assert.deepEqual(acaoDoEvento(ev('message.new', { clientId: 'c2', conversationId: 'v1' }), 'c1', 'v1'), { lista: false, mensagens: false });
  assert.deepEqual(acaoDoEvento(ev('conversation.updated', { clientId: 'c1', conversationId: 'v1' }), 'c1', 'v1'), { lista: true, mensagens: false });
  assert.deepEqual(acaoDoEvento(ev('presence', { clientId: 'c1' }), 'c1', 'v1'), { lista: false, mensagens: false });
  assert.deepEqual(acaoDoEvento(ev('resync', {}), 'c1', 'v1'), { lista: true, mensagens: true });
  assert.deepEqual(acaoDoEvento(ev('resync', {}), 'c1', null), { lista: true, mensagens: false });
  assert.deepEqual(somarAcoes({ lista: true, mensagens: false }, { lista: false, mensagens: true }), { lista: true, mensagens: true });
});

test('juntarMensagens: sem duplicar, servidor vale, envio local pendente fica', () => {
  const m = (id, text = id) => ({ id, text, sender: 'AGENT', time: '' });
  assert.deepEqual(juntarMensagens([m('a'), m('b')], [m('a'), m('b')]).map((x) => x.id), ['a', 'b']);
  assert.deepEqual(juntarMensagens([m('a'), m('x')], [m('a', 'novo'), m('b')]).map((x) => x.id), ['a', 'b', 'x']);
  assert.equal(juntarMensagens([m('a', 'velho')], [m('a', 'novo')])[0].text, 'novo');
  assert.deepEqual(juntarMensagens([], [m('a'), m('a')]).map((x) => x.id), ['a']);
});

test('avisoResponsavel: com presença real, "está respondendo" só se está na conversa', () => {
  const nomes = new Map([['u2', 'Marina']]);
  assert.equal(avisoResponsavel('u2', 'u1', nomes, { ativa: false, ids: [] }), 'Marina está respondendo');
  assert.equal(avisoResponsavel('u2', 'u1', nomes, { ativa: true, ids: ['u2'] }), 'Marina está respondendo');
  assert.equal(avisoResponsavel('u2', 'u1', nomes, { ativa: true, ids: ['u3'] }), 'Marina é o responsável');
  assert.equal(avisoResponsavel('u2', 'u1', nomes, { ativa: true, ids: [] }), 'Marina é o responsável');
  assert.equal(avisoResponsavel('u1', 'u1', nomes, { ativa: true, ids: [] }), null);
  assert.equal(avisoResponsavel(null, 'u1', nomes, { ativa: true, ids: [] }), null);
  assert.equal(avisoResponsavel('u9', 'u1', nomes, { ativa: true, ids: [] }), null);
});

test('fiação: chave declarada, ARG=1 no Dockerfile, URL sem token e cookie', () => {
  const env = readFileSync(new URL('../../vite-env.d.ts', import.meta.url), 'utf8');
  assert.ok(env.includes('VITE_INBOX_32E_ENABLED'));
  const dock = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  assert.match(dock, /ARG VITE_INBOX_32E_ENABLED=1/);
  assert.match(dock, /VITE_INBOX_32E_ENABLED=\$VITE_INBOX_32E_ENABLED/);
  const hook = readFileSync(new URL('./useInboxEvents.ts', import.meta.url), 'utf8');
  assert.match(hook, /new EventSource\(URL_CANAL, \{ withCredentials: true \}\)/);
  assert.ok(!/token|\?/.test(hook.match(/const URL_CANAL = '([^']*)'/)[1]));
  assert.ok(hook.includes("visibilitychange"));
  const painel = readFileSync(new URL('./InboxPanel.tsx', import.meta.url), 'utf8');
  assert.match(painel, /intervaloPolling\(canal32e, canalVivo, abaVisivelCaixa\)/);
  assert.ok(!painel.includes('setInterval(fetchMsgs'));
});

test('acaoAposFalha: 404, 401 e 403 desistem; 429 e rede reabrem até N falhas sem abrir', () => {
  for (const st of [404, 401, 403]) assert.equal(acaoAposFalha(st, 1), 'desistir');
  for (const st of [429, 503, null, 200]) assert.equal(acaoAposFalha(st, 1), 'reabrir');
  assert.equal(acaoAposFalha(429, MAX_FALHAS_SEM_ABRIR - 1), 'reabrir');
  assert.equal(acaoAposFalha(429, MAX_FALHAS_SEM_ABRIR), 'desistir');
  assert.equal(acaoAposFalha(null, MAX_FALHAS_SEM_ABRIR + 3), 'desistir');
});

test('fiação dos 3 defeitos: resync só no onopen, ativa exige canal vivo', () => {
  const hook = readFileSync(new URL('./useInboxEvents.ts', import.meta.url), 'utf8');
  assert.ok(!hook.includes('pularResync') && !hook.includes('jaAbriu'));
  assert.equal((hook.match(/resync\(\)/g) || []).length, 1); // só a chamada no onopen
  assert.match(hook, /fonte\.onopen = \(\) => \{[\s\S]*?resync\(\);/);
  assert.match(hook, /acaoAposFalha\(status, tentativa\)/);
  const pres = readFileSync(new URL('../whatsapp/usePresenca.ts', import.meta.url), 'utf8');
  assert.match(pres, /\(!canalUnico \|\| canalVivo\)/);
});
