// @ts-nocheck — teste node:test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  conectarUiLigada, lerConfigMeta, lerClienteDaUrl, origemMetaValida, lerEventoSignup, coletaVazia, pronta,
  corpoConclusao, lerCodigoMeta, travaEnvio, mensagemErroApi, TEXTOS, META_GRAPH_VERSION_PADRAO,
} from './conectar.ts';

test('chave desligada por padrão', () => {
  assert.equal(conectarUiLigada(undefined), false);
  assert.equal(conectarUiLigada('0'), false);
  assert.equal(conectarUiLigada('true'), false);
  assert.equal(conectarUiLigada('1'), true);
});

test('config: sem APP_ID ou config_id devolve o que falta', () => {
  assert.deepEqual(lerConfigMeta({}), { ok: false, faltando: ['VITE_WHATSAPP_META_APP_ID', 'VITE_WHATSAPP_META_CONFIG_ID'] });
  assert.equal(lerConfigMeta({ VITE_WHATSAPP_META_APP_ID: 'abc', VITE_WHATSAPP_META_CONFIG_ID: '123456' }).ok, false);
  const r = lerConfigMeta({ VITE_WHATSAPP_META_APP_ID: ' 1234567890 ', VITE_WHATSAPP_META_CONFIG_ID: '987654321' });
  assert.deepEqual(r, { ok: true, config: { appId: '1234567890', configId: '987654321', graphVersion: META_GRAPH_VERSION_PADRAO } });
  assert.equal(lerConfigMeta({ VITE_WHATSAPP_META_APP_ID: '1234567890', VITE_WHATSAPP_META_CONFIG_ID: '987654321', VITE_WHATSAPP_META_GRAPH_VERSION: 'x' }).ok, false);
});

test('cliente da URL', () => {
  assert.equal(lerClienteDaUrl('?cliente=abc_12-3'), 'abc_12-3');
  assert.equal(lerClienteDaUrl(''), null);
  assert.equal(lerClienteDaUrl('?cliente=a b'), null);
  assert.equal(lerClienteDaUrl('?cliente=' + 'a'.repeat(65)), null);
});

test('origem do popup: só facebook.com por https', () => {
  for (const ok of ['https://www.facebook.com', 'https://web.facebook.com', 'https://facebook.com']) assert.equal(origemMetaValida(ok), true, ok);
  for (const ruim of ['https://evilfacebook.com', 'https://facebook.com.evil.com', 'http://www.facebook.com', 'https://www.facebook.com:8443', 'null', '', 'https://example.com'])
    assert.equal(origemMetaValida(ruim), false, ruim);
});

test('evento do Cadastro Incorporado', () => {
  const fin = { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: '111', waba_id: '222' } };
  assert.deepEqual(lerEventoSignup(JSON.stringify(fin)), { tipo: 'finish', wabaId: '222', phoneNumberId: '111' });
  assert.deepEqual(lerEventoSignup(fin), { tipo: 'finish', wabaId: '222', phoneNumberId: '111' });
  assert.deepEqual(lerEventoSignup({ ...fin, data: { waba_id: 'x' } }), { tipo: 'erro' });
  assert.deepEqual(lerEventoSignup({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE' } }), { tipo: 'cancel', etapa: 'PHONE' });
  assert.deepEqual(lerEventoSignup({ type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: {} }), { tipo: 'erro' });
  for (const lixo of [null, 1, 'texto', '{', { type: 'outro' }, { type: 'WA_EMBEDDED_SIGNUP', event: 'X' }]) assert.equal(lerEventoSignup(lixo), null);
});

test('só conclui com evento e código da Meta', () => {
  const c = coletaVazia();
  assert.equal(pronta(c), false);
  c.codigoMeta = 'abcdefghij123';
  assert.equal(pronta(c), false);
  assert.equal(corpoConclusao('cod', 'cli', c), null);
  c.evento = { tipo: 'finish', wabaId: '2', phoneNumberId: '1' };
  assert.deepEqual(corpoConclusao('cod', 'cli', c), { codigo: 'cod', codigoMeta: 'abcdefghij123', wabaId: '2', phoneNumberId: '1', clientId: 'cli' });
});

test('código da Meta', () => {
  assert.equal(lerCodigoMeta({ code: 'AQBxyz123456' }), 'AQBxyz123456');
  for (const ruim of [null, {}, { code: 5 }, { code: 'curto' }, { code: '<script>alert(1)</script>' }]) assert.equal(lerCodigoMeta(ruim), null);
});

test('mensagens de erro da API', () => {
  assert.equal(mensagemErroApi(401, 'x'), TEXTOS.semLogin);
  assert.equal(mensagemErroApi(403, 'x'), TEXTOS.semPermissao);
  assert.equal(mensagemErroApi(409, 'Código já usado'), 'Código já usado');
  assert.match(mensagemErroApi(500, 'detalhe interno'), /servidor falhou/);
});

test('textos da página sem travessão', () => {
  for (const t of Object.values(TEXTOS)) assert.ok(!/[—–]/.test(t), t);
});

test('o SDK é carregado só pela página: index.html, main.tsx e App.tsx não citam a Meta', () => {
  for (const rel of ['../../index.html', '../main.tsx', '../App.tsx']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.ok(!/connect\.facebook\.net|conectar\/sdk/.test(src), rel);
  }
});

test('conectar.html não registra service worker nem manifesto', () => {
  const html = readFileSync(new URL('../../conectar.html', import.meta.url), 'utf8');
  assert.ok(!/manifest|serviceWorker/.test(html.replace(/<!--[\s\S]*?-->/g, '')));
  assert.ok(!/serviceWorker|UpdatePrompt/.test(readFileSync(new URL('./main.tsx', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')));
});

test('trava de envio: segundo FINISH com o POST pendente não passa; depois de soltar, passa', () => {
  const t = travaEnvio();
  assert.equal(t.pegar(), true);
  assert.equal(t.pegar(), false);
  t.soltar();
  assert.equal(t.pegar(), true);
});

test('ConectarPage usa a trava antes do POST de conclusão e solta no finally', () => {
  const src = readFileSync(new URL('./ConectarPage.tsx', import.meta.url), 'utf8');
  assert.ok(src.indexOf('trava.current.pegar()') > 0 && src.indexOf('trava.current.pegar()') < src.indexOf('/api/whatsapp/connection/complete'));
  assert.ok(/finally\s*{\s*trava\.current\.soltar\(\)/.test(src));
});
