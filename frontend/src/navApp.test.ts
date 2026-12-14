// @ts-nocheck — teste node:test (rodar: node --test src/navApp.test.ts); lê o App.tsx como texto
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

test('App.tsx usa o nav.ts', () => {
  assert.match(app, /import\s*\{[^}]*\blerNav\b[^}]*\baplicarNav\b[^}]*\}\s*from\s*'\.\/nav'/);
});

test('link com cliente ou aba não é mais apagado da barra', () => {
  assert.ok(!/if\s*\([^)]*(clientId|tab)[^)]*\)\s*window\.history\.replaceState\(null,\s*'',\s*'\/'\)/.test(app));
});

test('Voltar do navegador lê o endereço com lerNav', () => {
  const i = app.indexOf("addEventListener('popstate'");
  assert.ok(i > 0, 'sem popstate');
  const corpo = app.slice(Math.max(0, i - 2500), i);
  assert.ok(/lerNav\(window\.location\.search\)/.test(corpo), 'popstate sem lerNav');
});

test('histórico só muda por aplicarNav, fora a limpeza do ?view=', () => {
  assert.equal((app.match(/history\.pushState/g) || []).length, 0);
  const replaces = app.match(/history\.replaceState/g) || [];
  assert.equal(replaces.length, 1);
  assert.match(app, /if \(view\) window\.history\.replaceState\(null, '', '\/'\)/);
  assert.match(app, /aplicarNav\(window\.history,/);
});
