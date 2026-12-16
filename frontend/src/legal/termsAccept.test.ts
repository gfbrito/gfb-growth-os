// @ts-nocheck — teste node:test (rodar: node --test src/legal/termsAccept.test.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { janelaLigada, precisaAceitar } from './termsAccept.ts';

test('janelaLigada: só "1" liga', () => {
  assert.equal(janelaLigada(undefined), false);
  assert.equal(janelaLigada(''), false);
  assert.equal(janelaLigada('0'), false);
  assert.equal(janelaLigada('true'), false);
  assert.equal(janelaLigada('1'), true);
});

test('precisaAceitar: só CLIENT, chave ligada e aceite pendente', () => {
  const pendente = { versao: '2026-12-13', aceito: false, aceitoEm: null };
  const feito = { versao: '2026-12-13', aceito: true, aceitoEm: '2026-12-15T00:00:00Z' };
  assert.equal(precisaAceitar({ role: 'CLIENT', status: pendente, ligada: true }), true);
  for (const role of ['OWNER', 'ADMIN', 'COLLABORATOR', 'GESTOR', 'SUPER_ADMIN']) {
    assert.equal(precisaAceitar({ role, status: pendente, ligada: true }), false, role);
  }
  assert.equal(precisaAceitar({ role: 'CLIENT', status: feito, ligada: true }), false);
  assert.equal(precisaAceitar({ role: 'CLIENT', status: pendente, ligada: false }), false);
  assert.equal(precisaAceitar({ role: 'CLIENT', status: null, ligada: true }), false);
});
