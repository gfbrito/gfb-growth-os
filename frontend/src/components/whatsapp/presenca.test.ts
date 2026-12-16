// @ts-nocheck — teste node:test; o tsconfig do app não carrega os tipos do Node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aplicarPresenca, deveAbrirCanal, deveBater, lerEventoPresenca, presentes, reduzirCiclo, textoPresenca,
  CICLO_INICIAL, PRESENCA_TTL_MS,
} from './presenca.ts';

const aberta = { clientId: 'c1', conversationId: 'cv1' };
const ev = (o = {}) => ({ clientId: 'c1', conversationId: 'cv1', userId: 'u2', tipo: 'vendo', ttlMs: 30_000, ...o });

test('lerEventoPresenca: aceita só o formato do servidor com tipo "vendo"', () => {
  assert.deepEqual(lerEventoPresenca(JSON.stringify(ev())), ev());
  assert.equal(lerEventoPresenca(JSON.stringify(ev({ tipo: 'digitando' }))), null);
  assert.equal(lerEventoPresenca(JSON.stringify(ev({ userId: 3 }))), null);
  assert.equal(lerEventoPresenca('não é json'), null);
  assert.equal(lerEventoPresenca('null'), null);
});

test('aplicarPresenca: só a conversa aberta e nunca o próprio usuário', () => {
  const vazio = new Map();
  assert.equal(aplicarPresenca(vazio, ev({ conversationId: 'cv2' }), aberta, 'u1', 0), vazio);
  assert.equal(aplicarPresenca(vazio, ev({ clientId: 'c2' }), aberta, 'u1', 0), vazio);
  assert.equal(aplicarPresenca(vazio, ev({ userId: 'u1' }), aberta, 'u1', 0), vazio);
  assert.equal(aplicarPresenca(vazio, ev(), null, 'u1', 0), vazio);
  const s = aplicarPresenca(vazio, ev(), aberta, 'u1', 1_000);
  assert.deepEqual(presentes(s, 1_000), ['u2']);
});

test('some 30 s depois do último evento; ttl do servidor não passa de 30 s', () => {
  let s = aplicarPresenca(new Map(), ev(), aberta, 'u1', 1_000);
  assert.deepEqual(presentes(s, 1_000 + PRESENCA_TTL_MS - 1), ['u2']);
  assert.deepEqual(presentes(s, 1_000 + PRESENCA_TTL_MS), []);
  s = aplicarPresenca(s, ev(), aberta, 'u1', 20_000);
  assert.deepEqual(presentes(s, 40_000), ['u2']);
  s = aplicarPresenca(new Map(), ev({ ttlMs: 999_999 }), aberta, 'u1', 0);
  assert.deepEqual(presentes(s, PRESENCA_TTL_MS), []);
});

test('textoPresenca: nome conhecido, sem nome e mais de uma pessoa', () => {
  assert.equal(textoPresenca([], {}), '');
  assert.equal(textoPresenca(['u2'], { u2: 'Marina' }), 'Marina está vendo esta conversa');
  assert.equal(textoPresenca(['u2'], {}), 'Outra pessoa da equipe está vendo esta conversa');
  assert.equal(textoPresenca(['u2', 'u3'], { u2: 'Marina' }), '2 pessoas da equipe estão vendo esta conversa');
  for (const t of [textoPresenca(['u2'], { u2: 'Marina' }), textoPresenca(['u2'], {}), textoPresenca(['u2', 'u3'], {})]) {
    assert.ok(!/[–—]/.test(t), `travessão: ${t}`);
  }
});

const ctx = (o = {}) => ({ clientId: 'c1', conversationId: 'cv1', abaVisivel: true, ...o });

test('ciclo: bate com conversa aberta e aba visível; canal só depois de batida aceita', () => {
  let s = CICLO_INICIAL;
  assert.equal(deveBater(s, ctx()), true);
  assert.equal(deveAbrirCanal(s, ctx()), false);
  assert.equal(deveBater(s, ctx({ abaVisivel: false })), false);
  assert.equal(deveBater(s, ctx({ conversationId: undefined })), false);
  assert.equal(deveBater(s, ctx({ clientId: '' })), false);
  s = reduzirCiclo(s, { tipo: 'batida-ok' });
  assert.equal(deveAbrirCanal(s, ctx()), true);
  // aba oculta ou sem conversa: canal fecha, mesmo com batida aceita
  assert.equal(deveAbrirCanal(s, ctx({ abaVisivel: false })), false);
  assert.equal(deveAbrirCanal(s, ctx({ conversationId: undefined })), false);
  assert.equal(deveAbrirCanal(s, ctx({ clientId: '' })), false);
});

test('ciclo: 403 ou 404 depois de aceita fecham o canal e param as batidas; resposta atrasada não religa', () => {
  for (const status of [403, 404]) {
    let s = reduzirCiclo(CICLO_INICIAL, { tipo: 'batida-ok' });
    assert.equal(deveAbrirCanal(s, ctx()), true);
    s = reduzirCiclo(s, { tipo: 'batida-erro', status });
    assert.equal(s.aceita, false);
    assert.equal(deveAbrirCanal(s, ctx()), false);
    assert.equal(deveBater(s, ctx()), false);
    s = reduzirCiclo(s, { tipo: 'batida-ok' });
    assert.equal(deveAbrirCanal(s, ctx()), false);
    assert.equal(deveBater(s, ctx()), false);
  }
});

test('ciclo: 429, 500 e rede não desligam', () => {
  const aceita = reduzirCiclo(CICLO_INICIAL, { tipo: 'batida-ok' });
  for (const status of [0, 429, 500, 503]) {
    const s = reduzirCiclo(aceita, { tipo: 'batida-erro', status });
    assert.equal(s, aceita);
    assert.equal(deveBater(s, ctx()), true);
    assert.equal(deveAbrirCanal(s, ctx()), true);
  }
});

test('ciclo: canal fechado de vez desarma e não reabre na troca de aba; erro passageiro não', () => {
  let s = reduzirCiclo(CICLO_INICIAL, { tipo: 'batida-ok' });
  assert.equal(reduzirCiclo(s, { tipo: 'canal-erro', fechado: false }), s);
  s = reduzirCiclo(s, { tipo: 'canal-erro', fechado: true });
  assert.equal(deveAbrirCanal(s, ctx()), false);
  // aba oculta e visível de novo, nova batida aceita: continua fechado
  assert.equal(deveAbrirCanal(s, ctx({ abaVisivel: false })), false);
  s = reduzirCiclo(s, { tipo: 'batida-ok' });
  assert.equal(deveAbrirCanal(s, ctx()), false);
  // a batida segue (o servidor aceita), só o canal fica desarmado
  assert.equal(deveBater(s, ctx()), true);
});
