// @ts-nocheck — teste node:test (rodar: node --test src/components/clients/encerrarCliente.test.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encerrarLigado, botaoVisivel, podeConfirmar, mensagemDoErro } from './encerrarCliente.ts';

test('encerrarLigado: só com "1"', () => {
  assert.equal(encerrarLigado('1'), true);
  for (const v of [undefined, null, '', '0', 'true', 'on', ' 1']) assert.equal(encerrarLigado(v), false);
});

test('botaoVisivel: só OWNER, com chave e cliente salvo', () => {
  assert.equal(botaoVisivel('OWNER', true, true), true);
  for (const p of ['ADMIN', 'GESTOR', 'CLIENT', 'SUPER_ADMIN', undefined, null]) assert.equal(botaoVisivel(p, true, true), false);
  assert.equal(botaoVisivel('OWNER', false, true), false);
  assert.equal(botaoVisivel('OWNER', true, false), false);
});

test('podeConfirmar: nome exato e motivo de 5 a 300', () => {
  assert.equal(podeConfirmar('Loja Sol', 'Loja Sol', 'Pediu para sair'), true);
  assert.equal(podeConfirmar('Loja Sol ', 'Loja Sol', 'Pediu para sair'), false);
  assert.equal(podeConfirmar('loja sol', 'Loja Sol', 'Pediu para sair'), false);
  assert.equal(podeConfirmar('', '', 'Pediu para sair'), false);
  assert.equal(podeConfirmar('Loja Sol', 'Loja Sol', 'abcd'), false);
  assert.equal(podeConfirmar('Loja Sol', 'Loja Sol', '  abcd  '), false);
  assert.equal(podeConfirmar('Loja Sol', 'Loja Sol', 'abcde'), true);
  assert.equal(podeConfirmar('Loja Sol', 'Loja Sol', 'a'.repeat(300)), true);
  assert.equal(podeConfirmar('Loja Sol', 'Loja Sol', 'a'.repeat(301)), false);
});

test('mensagemDoErro: um texto por caso', () => {
  assert.match(mensagemDoErro(400, 'NOME'), /nome do cliente/);
  assert.match(mensagemDoErro(400, 'MOTIVO'), /motivo/);
  assert.match(mensagemDoErro(403), /dono da agência/);
  assert.match(mensagemDoErro(404), /não encontrado/);
  assert.match(mensagemDoErro(0), /Sem conexão/);
  assert.match(mensagemDoErro(500), /Tente de novo/);
  assert.equal(mensagemDoErro(400, 'OUTRO'), mensagemDoErro(500));
});
