// @ts-nocheck — teste node:test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posseUiLigada, limpezaAvisoLigado, avisoPainel, linhaDoQr, linhasConectar, POSSE_TEXTOS } from './posse.ts';

const proprio = { instanceKey: 'meu', clientId: 'c1', statusSource: 'gateway' };
const compartilhado = { instanceKey: 'agencia', clientId: null, statusSource: 'manual' };
const base = { clientId: 'c1', leitorCliente: false, instances: [proprio], ligada: true, limpeza: false };

test('chaves desligadas por padrão', () => {
  for (const f of [posseUiLigada, limpezaAvisoLigado]) {
    for (const v of [undefined, null, '', '0', 'true']) assert.equal(f(v), false);
    assert.equal(f('1'), true);
  }
});

test('desligada ou sem cliente: nada aparece, nem no /conectar, nem com a limpeza ligada', () => {
  assert.equal(avisoPainel({ ...base, ligada: false, limpeza: true }), null);
  assert.equal(avisoPainel({ ...base, ligada: undefined }), null);
  assert.equal(avisoPainel({ ...base, clientId: '' }), null);
  assert.equal(linhaDoQr({ clientId: 'c1', chipClientId: 'c1', leitorCliente: false }), null);
  assert.equal(linhasConectar(), null);
  assert.equal(linhasConectar({ ligada: false, limpeza: true }), null);
});

test('só número compartilhado ou sem número: nada aparece', () => {
  assert.equal(avisoPainel({ ...base, instances: [compartilhado] }), null);
  assert.equal(avisoPainel({ ...base, instances: [] }), null);
});

test('lista mista: só o número do cliente é marcado, e o botão manual do compartilhado não conta', () => {
  const a = avisoPainel({ ...base, instances: [compartilhado, proprio, { instanceKey: 'outro', clientId: 'c2' }] });
  assert.deepEqual(a.chavesProprias, ['meu']);
  assert.ok(!a.itens.includes(POSSE_TEXTOS.marcacaoManual));
  const manual = avisoPainel({ ...base, instances: [{ ...proprio, statusSource: 'manual' }] });
  assert.ok(manual.itens.includes(POSSE_TEXTOS.marcacaoManual));
});

test('frase muda conforme quem lê', () => {
  assert.equal(avisoPainel(base).deQuem, POSSE_TEXTOS.deQuemAgencia);
  assert.equal(avisoPainel({ ...base, leitorCliente: true }).deQuem, POSSE_TEXTOS.deQuemCliente);
});

test('aviso de limpeza só com a chave própria e no lugar de "nada é apagado"', () => {
  assert.ok(!avisoPainel(base).itens.includes(POSSE_TEXTOS.limpeza));
  const com = avisoPainel({ ...base, limpeza: true });
  assert.ok(com.itens.includes(POSSE_TEXTOS.limpeza));
  assert.ok(!com.itens.includes(POSSE_TEXTOS.nadaApagado));
  assert.ok(linhasConectar({ ligada: true, limpeza: false }).desconexao.endsWith(POSSE_TEXTOS.nadaApagado));
  assert.ok(linhasConectar({ ligada: true, limpeza: true }).desconexao.endsWith(POSSE_TEXTOS.limpeza));
});

test('janela do QR: número compartilhado da agência não é atribuído ao cliente', () => {
  const o = { clientId: 'c1', leitorCliente: false, ligada: true };
  assert.equal(linhaDoQr({ ...o, chipClientId: 'c1' }), POSSE_TEXTOS.deQuemAgencia);
  assert.equal(linhaDoQr({ ...o, chipClientId: null }), null);
  assert.equal(linhaDoQr({ ...o, chipClientId: 'c2' }), null);
});

test('textos sem travessão e telas ligadas a eles', () => {
  for (const t of Object.values(POSSE_TEXTOS)) assert.ok(!t.includes('—'), t);
  const ler = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  assert.ok(ler('./ChipsTab.tsx').includes('posse?.chavesProprias.includes(inst.instanceKey) && '));
  assert.ok(ler('./ChipModals.tsx').includes('{linhaPosse && '));
  const conectar = ler('../../conectar/ConectarPage.tsx');
  assert.ok(conectar.includes('linhasConectar()'));
  assert.ok(!conectar.includes('POSSE_TEXTOS'), 'a página não pode usar texto fora da chave');
});
