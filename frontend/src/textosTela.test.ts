// @ts-nocheck — teste node:test (rodar: node --test); lê o texto dos .tsx
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ler = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const app = ler('./App.tsx');
const chips = ler('./components/whatsapp/ChipsTab.tsx');
const chat = ler('./components/whatsapp/ChatTab.tsx');
const modais = ler('./components/whatsapp/ChipModals.tsx');
const todos = [app, chips, chat, modais];

test('textos em inglês e jargão saíram da tela', () => {
  for (const proibido of ['v2.4', 'TRAFFIC', 'CAPI GATEWAY', 'QR Code indisponível.', 'pareado no gateway', 'Instância']) {
    for (const src of todos) assert.ok(!src.includes(proibido), `ainda tem: ${proibido}`);
  }
});

test('título da aba do cliente não usa caixa alta', () => {
  assert.ok(!app.includes('clientTab.toUpperCase()'));
  assert.ok(!app.includes("'ORGÂNICO (INSTAGRAM)'"));
  assert.ok(app.includes('Orgânico (Instagram)'));
  assert.ok(app.includes('Tráfego pago'));
});

const novos = [
  [chips, 'Nenhum número. Use Conectar número.'],
  [chips, 'Conectar número'],
  [chat, 'Nenhuma conversa ainda. Elas aparecem quando um número conectado receber mensagem.'],
  [chat, 'Nada encontrado com esse filtro.'],
  [modais, 'O QR Code não carregou. Feche esta janela e tente conectar de novo. Se repetir, fale com a agência.'],
  [modais, 'Nome do número'],
];

test('textos novos presentes e sem travessão', () => {
  for (const [src, texto] of novos) {
    assert.ok(src.includes(texto), `falta: ${texto}`);
    assert.ok(!texto.includes('\u2014'));
  }
  for (const src of todos) assert.ok(!src.replace("'\u2014'", '').includes('\u2014'), 'travessão no código'); // '—' é o valor vazio do contador
});

test('rótulos usam número, não chip', () => {
  assert.ok(chips.includes('Número usado na simulação:'));
  assert.ok(chat.includes('Número ativo:'));
  assert.ok(modais.includes('Código: <strong>'));
});

test('o botão citado no vazio existe na tela de Chips', () => {
  assert.ok(chips.includes('<Plus size={16} /> Conectar número'));
});
