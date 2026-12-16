// @ts-nocheck — teste node:test (rodar: node --test src/pwa/pushEvents.test.ts); o tsconfig do app não carrega os tipos do Node
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_EVENT_KEYS, EVENT_KEYS, TEAM_FALLBACK_KEYS, eventsForSave, isEventKey } from './pushEvents.ts';

const tudo = Object.fromEntries(EVENT_KEYS.map((k) => [k, true]));

test('mensagem_recebida é aviso conhecido', () => {
  assert.ok(isEventKey('mensagem_recebida'));
  assert.ok(!isEventKey('outro'));
});

test('sem available do backend, a reserva não mostra mensagem_recebida (tela como antes)', () => {
  assert.ok(!TEAM_FALLBACK_KEYS.includes('mensagem_recebida'));
  assert.ok(!CLIENT_EVENT_KEYS.includes('mensagem_recebida'));
  assert.deepEqual(TEAM_FALLBACK_KEYS, ['lead_novo', 'alerta_conta', 'metrica_ruim', 'tarefa_atribuida', 'aprovacao_pendente', 'relatorio_disponivel']);
});

test('PUT: mensagem_recebida só vai quando o backend a libera', () => {
  assert.ok(!('mensagem_recebida' in eventsForSave(tudo, ['lead_novo'])));
  const com = eventsForSave({ ...tudo, mensagem_recebida: false }, ['lead_novo', 'mensagem_recebida']);
  assert.equal(com.mensagem_recebida, false);
  assert.equal(com.lead_novo, true);
});
