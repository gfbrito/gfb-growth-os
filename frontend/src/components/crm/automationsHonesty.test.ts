// @ts-nocheck — teste node:test (rodar: node --test); lê o texto do .tsx
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./CrmAutomationsTab.tsx', import.meta.url), 'utf8');

test('a tela avisa que a regra ainda não envia mensagens', () => {
  assert.ok(src.includes('Esta regra ainda não envia mensagens.'));
});

test('contadores de envio e conversão não são mais exibidos', () => {
  assert.ok(!src.includes('sentCount'));
  assert.ok(!src.includes('convertedCount'));
});
