// @ts-nocheck — teste node:test; o tsconfig do app não carrega os tipos do Node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./AutomationDetailModal.tsx', import.meta.url), 'utf8');

test('modal não mostra contadores que nunca sobem', () => {
  for (const termo of ['sentCount', 'convertedCount', 'Enviados', 'Convertidos', 'Taxa Conversão']) {
    assert.ok(!src.includes(termo), `não deve citar ${termo}`);
  }
});

test('modal continua com o gatilho do evento', () => {
  assert.ok(src.includes('Gatilho do Evento'));
});
