// @ts-nocheck: teste node:test (rodar: node --test src/designDoc.test.ts); o tsconfig do app não carrega os tipos do Node
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DOC = readFileSync(fileURLToPath(new URL('../DESIGN.md', import.meta.url)), 'utf8');

/** Texto da seção `## titulo` até a próxima `## `. */
function secao(titulo) {
  const linhas = DOC.split('\n');
  const ini = linhas.findIndex((l) => l.trim() === `## ${titulo}`);
  assert.ok(ini >= 0, `falta a seção "## ${titulo}"`);
  const fim = linhas.findIndex((l, i) => i > ini && l.startsWith('## '));
  return linhas.slice(ini + 1, fim < 0 ? undefined : fim).join('\n');
}

/** Linhas de dados da primeira tabela do trecho, como listas de células. */
function tabela(trecho) {
  const linhas = trecho.split('\n').filter((l) => l.trim().startsWith('|'));
  const celulas = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  assert.ok(linhas.length >= 3, 'tabela vazia');
  return { cabecalho: celulas(linhas[0]), linhas: linhas.slice(2).map(celulas) };
}

const sem = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

test('o topo diz que está aprovado', () => {
  const topo = DOC.split('\n').slice(0, 5).join('\n');
  assert.match(topo, /Aprovado em 13\/12\/2026 pelo coordenador \(D62 a D66 delegadas pelo dono\)/);
  assert.doesNotMatch(topo, /Rascunho/);
});

test('mapa do menu: lista da 9.4, uma caixa de entrada, aba própria e regra da tela', () => {
  const s = secao('Mapa do menu');
  assert.match(s, /item só aparece quando a tela existe/i);
  assert.match(s, /\?aba=automacoes/);
  assert.match(s, /uma só caixa de entrada/i);
  assert.match(s, /ClientSidebar\.tsx/);
  const { cabecalho, linhas } = tabela(s);
  assert.deepEqual(cabecalho.map(sem), ['rotulo proposto', 'o que existe hoje', 'subitens propostos']);
  const propostos = linhas.map((l) => l[0]);
  for (const item of ['Visão geral', 'Conversas', 'Leads e vendas', 'Automações', 'WhatsApp', 'Tráfego', 'Orgânico', 'Tarefas', 'Relatórios', 'Mídia', 'Configurações']) {
    assert.ok(propostos.includes(item), `falta "${item}" no mapa`);
  }
  for (const r of propostos) assert.doesNotMatch(r, /\p{Lu}{3,}/u, `rótulo em caixa alta: ${r}`);
  const caixas = linhas.filter((l) => /caixa de entrada/i.test(l[2]));
  assert.equal(caixas.length, 1, 'mais de uma caixa de entrada no mapa');
});

test('glossário: colunas e os 8 termos da IG.0 (b2)', () => {
  const { cabecalho, linhas } = tabela(secao('Glossário'));
  assert.deepEqual(cabecalho.map(sem), ['termo interno', 'rotulo na tela', 'onde aparece']);
  const termos = linhas.map((l) => sem(l[0]));
  for (const t of ['gatilho', 'ice breakers', 'ref', 'execucao', 'modo sem envio', 'resposta publica', 'resposta privada', 'possivel robo']) {
    assert.ok(termos.some((x) => x.includes(t)), `falta o termo "${t}"`);
  }
  for (const [termo, rotulo, onde] of linhas) {
    assert.ok(rotulo && onde, `linha incompleta: ${termo}`);
    assert.doesNotMatch(rotulo, /\b(ice breakers?|ref|trigger|run|dry run|bot|inbox)\b/i, `inglês no rótulo: ${rotulo}`);
  }
});

test('quatro estados nas duas telas, com 360 px e 1280 px', () => {
  const s = secao('Quatro estados');
  assert.match(s, /carregando, vazio, erro e com dados/, 'falta anotar a divergência com o v0');
  for (const tela of ['Lista de automações', 'Formulário de automação']) {
    const ini = s.indexOf(`### ${tela}`);
    assert.ok(ini >= 0, `falta "### ${tela}"`);
    const prox = s.indexOf('\n### ', ini + 1);
    const { cabecalho, linhas } = tabela(s.slice(ini, prox < 0 ? undefined : prox));
    assert.deepEqual(cabecalho.map(sem), ['estado', 'texto proposto', '360 px', '1280 px']);
    assert.deepEqual(linhas.map((l) => sem(l[0])), ['vazio', 'carregando', 'erro', 'sem permissao'], `estados de ${tela}`);
    for (const l of linhas) assert.ok(l.slice(1).every((c) => c.length > 0), `célula vazia em ${tela}: ${l[0]}`);
  }
});

test('decisões D62 a D66 com o valor escolhido', () => {
  const s = secao('Decisões');
  assert.ok(!DOC.includes('## Perguntas abertas'), 'a seção Perguntas abertas deveria ter sumido');
  for (const d of ['D62', 'D63', 'D64', 'D65', 'D66']) {
    const linha = s.split('\n').find((l) => l.includes(d));
    assert.ok(linha, `falta ${d}`);
    assert.ok(linha.replace(/^.*?D6\d[^:]*:/, '').trim().length > 20, `${d} sem valor`);
    assert.doesNotMatch(linha, /Hoje:/, `${d} ainda é pergunta`);
  }
  assert.match(s, /antislop-ui/, 'falta a regra do antislop-ui');
});

test('direção visual: aceito e não adotado marcados', () => {
  const s = secao('Direção visual da 9.4');
  assert.doesNotMatch(s, /ainda sem decisão/);
  assert.match(s, /não adotado/i);
});

test('regra 3 da 9.3: piso de 12 px cumprido no token', () => {
  assert.match(secao('Regras da 9.3'), /`--fs-xs` vale 12 px \(feito na 0\.30\)/);
  assert.match(DOC, /`--fs-xs` 12,/);
  assert.doesNotMatch(DOC, /`--fs-xs` 11/);
  assert.match(secao('Decisões'), /D65[^\n]*Feito na 0\.30/);
});

test('sem travessão e sem emoji', () => {
  assert.ok(!DOC.includes('—'), 'tem travessão (U+2014)');
  assert.ok(!DOC.includes('–'), 'tem meia-risca (U+2013)');
  assert.doesNotMatch(DOC, /\p{Extended_Pictographic}/u, 'tem emoji');
});
