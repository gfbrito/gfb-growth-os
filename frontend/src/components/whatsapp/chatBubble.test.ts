// @ts-nocheck — teste node:test; o tsconfig do app não carrega os tipos do Node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AGENT_BUBBLE_BG,
  AGENT_BUBBLE_BG_HEX,
  AGENT_BUBBLE_TEXT,
  AGENT_BUBBLE_TEXT_HEX,
  contrastRatio,
} from './chatBubble.ts';

test('contrastRatio segue a fórmula WCAG', () => {
  assert.equal(contrastRatio('#000000', '#FFFFFF'), 21);
  assert.equal(contrastRatio('#fff', '#fff'), 1);
});

test('texto do balão do atendente passa de 4,5:1', () => {
  const r = contrastRatio(AGENT_BUBBLE_TEXT_HEX, AGENT_BUBBLE_BG_HEX);
  assert.ok(r >= 4.5, `contraste ${r.toFixed(2)}`);
  assert.ok(Math.abs(r - 7.57) < 0.05, `contraste ${r.toFixed(2)}`);
});

test('cores do atendente usam tokens e cor sólida', () => {
  assert.equal(AGENT_BUBBLE_BG, 'var(--accent-green)');
  assert.equal(AGENT_BUBBLE_TEXT, 'var(--text-inverse)');
});

test('ChatTab.tsx não usa gradiente nem branco no balão do atendente', () => {
  const src = readFileSync(new URL('./ChatTab.tsx', import.meta.url), 'utf8');
  assert.ok(!src.includes('linear-gradient'));
  const ini = src.indexOf("alignSelf: isAgent");
  const bloco = src.slice(ini, src.indexOf('boxShadow', ini));
  assert.ok(bloco.includes('AGENT_BUBBLE_BG') && bloco.includes('AGENT_BUBBLE_TEXT'));
  assert.ok(!bloco.includes('linear-gradient'));
  assert.ok(!/isAgent \? 'var\(--white\)'/.test(bloco));
});
