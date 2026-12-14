// @ts-nocheck — teste node:test (rodar: node --test src/pages/definirSenha.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenDoEndereco, validarSenha, mensagemDoErro, MSG_LINK_VENCIDO } from './definirSenha.ts';

test('tokenDoEndereco lê #t= com formato de JWT', () => {
  assert.equal(tokenDoEndereco('#t=abc.def.ghi'), 'abc.def.ghi');
  assert.equal(tokenDoEndereco('#t=aB-_9.cD-_8.eF-_7'), 'aB-_9.cD-_8.eF-_7');
});

test('tokenDoEndereco devolve null para vazio, outra chave ou caractere estranho', () => {
  assert.equal(tokenDoEndereco(''), null);
  assert.equal(tokenDoEndereco('#t='), null);
  assert.equal(tokenDoEndereco('#x=1'), null);
  assert.equal(tokenDoEndereco('#t=abc def'), null);
  assert.equal(tokenDoEndereco('#t=abc<script>'), null);
  assert.equal(tokenDoEndereco('#t=abc&t=def'), null);
  assert.equal(tokenDoEndereco('#t=' + 'a'.repeat(3000)), null);
});

test('validarSenha: 10 ou mais e iguais', () => {
  assert.ok(validarSenha('123456789', '123456789'));
  assert.ok(validarSenha('1234567890', '1234567891'));
  assert.equal(validarSenha('1234567890', '1234567890'), null);
  assert.ok(validarSenha('a'.repeat(129), 'a'.repeat(129)));
});

test('mensagemDoErro traduz 410, 429 e falta de rede', () => {
  assert.equal(mensagemDoErro(410, 'LINK_INVALID'), MSG_LINK_VENCIDO);
  assert.match(mensagemDoErro(429), /Muitas tentativas/);
  assert.match(mensagemDoErro(0), /conexão/);
  assert.match(mensagemDoErro(500), /Tente de novo/);
});
