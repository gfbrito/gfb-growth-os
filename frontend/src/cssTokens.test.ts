// @ts-nocheck: teste node:test (rodar: node --test src/cssTokens.test.ts); o tsconfig do app não carrega os tipos do Node
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CSS = readFileSync(fileURLToPath(new URL('./index.css', import.meta.url)), 'utf8');

/** Corpo da primeira regra com o seletor exato (sem aninhamento). */
function regra(seletor) {
  const ini = CSS.search(new RegExp(`^${seletor}\\s*\\{`, 'm'));
  assert.ok(ini >= 0, `falta a regra ${seletor}`);
  const abre = CSS.indexOf('{', ini);
  return CSS.slice(abre + 1, CSS.indexOf('}', abre));
}

test(':root: nenhum --fs-* abaixo de 12px', () => {
  const tokens = [...regra(':root').matchAll(/--fs-[\w-]+:\s*(\d+(?:\.\d+)?)px/g)];
  assert.ok(tokens.length >= 8, 'escala --fs-* não encontrada');
  for (const [linha, px] of tokens) assert.ok(Number(px) >= 12, `abaixo do piso: ${linha}`);
  assert.match(regra(':root'), /--fs-xs:\s*12px/);
});

test('body: fundo liso, sem gradiente nem grade', () => {
  const body = regra('body');
  assert.match(body, /background-color:\s*var\(--bg-canvas\)/);
  assert.doesNotMatch(body, /gradient/);
  assert.doesNotMatch(body, /background-size/);
  assert.doesNotMatch(CSS, /Micro-mesh/);
});

test('--cyan-500 definido uma vez só', () => {
  assert.equal([...CSS.matchAll(/^\s*--cyan-500:/gm)].length, 1);
});
