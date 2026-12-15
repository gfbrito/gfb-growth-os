// @ts-nocheck — teste node:test (rodar: node --test src/components/organic/igConexao.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { fraseAutomacoesPausadas } from './igConexao.ts';

test('0 não mostra nada', () => {
  assert.equal(fraseAutomacoesPausadas(0), null);
  assert.equal(fraseAutomacoesPausadas(-1), null);
});
test('1 no singular', () => {
  assert.equal(fraseAutomacoesPausadas(1)?.titulo, '1 automação do Instagram parou porque a conexão caiu.');
});
test('3 no plural', () => {
  assert.equal(fraseAutomacoesPausadas(3)?.titulo, '3 automações do Instagram pararam porque a conexão caiu.');
  assert.equal(fraseAutomacoesPausadas(3)?.orientacao, 'Depois de reconectar, religue cada uma. Elas não voltam sozinhas.');
});
