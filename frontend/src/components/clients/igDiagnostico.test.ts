// @ts-nocheck — teste node:test (rodar: node --test src/components/clients/igDiagnostico.test.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { igDiagnosticoLigado, diagnosticoVisivel, textoDias, mensagemDoErro, ROTULO_ESTADO } from './igDiagnostico.ts';

test('igDiagnosticoLigado: só com "1"', () => {
  assert.equal(igDiagnosticoLigado('1'), true);
  for (const v of [undefined, null, '', '0', 'true', ' 1']) assert.equal(igDiagnosticoLigado(v), false);
});

test('diagnosticoVisivel: chave ligada e cliente salvo', () => {
  assert.equal(diagnosticoVisivel(true, true), true);
  assert.equal(diagnosticoVisivel(false, true), false);
  assert.equal(diagnosticoVisivel(true, false), false);
});

test('textoDias: três situações', () => {
  assert.match(textoDias({ diasAtePrimeiraAutomacao: 0, diasDesdeConexao: 3 }), /mesmo dia/);
  assert.match(textoDias({ diasAtePrimeiraAutomacao: 1, diasDesdeConexao: 3 }), /1 dia depois/);
  assert.match(textoDias({ diasAtePrimeiraAutomacao: 4, diasDesdeConexao: 9 }), /4 dias depois/);
  assert.match(textoDias({ diasAtePrimeiraAutomacao: null, diasDesdeConexao: 2 }), /há 2 dias, sem automação/);
  assert.match(textoDias({ diasAtePrimeiraAutomacao: null, diasDesdeConexao: null }), /Ainda não há conexão/);
});

test('mensagemDoErro e rótulos: sem travessão', () => {
  assert.match(mensagemDoErro(403), /agência/);
  assert.match(mensagemDoErro(0), /Sem conexão/);
  assert.match(mensagemDoErro(500), /Tente de novo/);
  const src = readFileSync(new URL('./IgDiagnostico.tsx', import.meta.url), 'utf8') + JSON.stringify(ROTULO_ESTADO);
  assert.ok(!src.includes('—') && !src.includes('–'));
});
