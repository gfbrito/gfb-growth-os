// @ts-nocheck — teste node:test (rodar: node --test src/components/traffic/leads/funilModo.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { listaCelularLigada, modoFunil } from './funilModo.ts';

test('a chave só liga com "1"', () => {
  assert.equal(listaCelularLigada('1'), true);
  for (const v of ['0', '', 'true', undefined]) assert.equal(listaCelularLigada(v), false);
});

test('sem a variável no ambiente, fica desligada', () => {
  assert.equal(listaCelularLigada(), false);
});

test('modo do funil por largura e chave', () => {
  assert.equal(modoFunil(false, true), 'colunas');
  assert.equal(modoFunil(false, false), 'colunas');
  assert.equal(modoFunil(true, false), 'abas');
  assert.equal(modoFunil(true, true), 'lista');
});
