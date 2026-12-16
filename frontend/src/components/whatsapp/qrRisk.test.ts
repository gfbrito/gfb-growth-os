// @ts-nocheck — teste node:test; o tsconfig do app não carrega os tipos do Node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretarConnect, QR_ERRO_PADRAO } from './qrRisk.ts';

test('409 QR_RISCO_SEM_ACEITE vira pedir aceite', () => {
  const r = interpretarConnect(409, { code: 'QR_RISCO_SEM_ACEITE', versao: 'v1', texto: 'risco', podeAceitar: true });
  assert.deepEqual(r, { tipo: 'pedir_aceite', versao: 'v1', texto: 'risco', podeAceitar: true });
  const semDono = interpretarConnect(409, { code: 'QR_RISCO_SEM_ACEITE', versao: 'v1', texto: 'risco' });
  assert.equal(semDono.podeAceitar, false);
});

test('200 com qrCodeBase64 vira QR', () => {
  assert.deepEqual(interpretarConnect(200, { status: 'QR_READY', qrCodeBase64: 'data:image/png;base64,AA' }), {
    tipo: 'qr',
    qr: 'data:image/png;base64,AA',
  });
});

test('outro erro continua erro de QR', () => {
  assert.deepEqual(interpretarConnect(503, { error: 'Pareamento indisponível', code: 'WHATSAPP_NOT_CONFIGURED' }), {
    tipo: 'erro',
    mensagem: 'Pareamento indisponível',
  });
  assert.deepEqual(interpretarConnect(409, { code: 'OUTRO' }), { tipo: 'erro', mensagem: QR_ERRO_PADRAO });
  assert.deepEqual(interpretarConnect(200, {}), { tipo: 'erro', mensagem: QR_ERRO_PADRAO });
  assert.deepEqual(interpretarConnect(500, null), { tipo: 'erro', mensagem: QR_ERRO_PADRAO });
});
