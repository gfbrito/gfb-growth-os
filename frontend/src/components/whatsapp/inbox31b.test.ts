// @ts-nocheck — teste node:test (rodar: node --test src/components/whatsapp/inbox31b.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ALVO_TOQUE_MIN,
  alturaTeclado,
  acaoAoAbrir,
  acaoBotaoVoltar,
  acaoPopstate,
  usaHistoricoCelular,
  alvoFocoTroca,
  anuncioTroca,
  caixa31bLigada,
  LARGURA_CELULAR_MAX,
  tecladoAberto,
  telaCaixa,
} from '../inbox/inboxCelular.ts';

test('chave da 3.1b só liga com "1" e vem desligada', () => {
  assert.equal(caixa31bLigada(undefined), false);
  assert.equal(caixa31bLigada(''), false);
  assert.equal(caixa31bLigada('true'), false);
  assert.equal(caixa31bLigada('1'), true);
});

test('telaCaixa: até 768 px são telas separadas; acima, lado a lado', () => {
  assert.equal(LARGURA_CELULAR_MAX, 768);
  assert.equal(telaCaixa(360, false, true), 'lista');
  assert.equal(telaCaixa(360, true, true), 'conversa');
  assert.equal(telaCaixa(768, true, true), 'conversa');
  assert.equal(telaCaixa(769, true, true), 'lado_a_lado');
  assert.equal(telaCaixa(1280, false, true), 'lado_a_lado');
});

test('telaCaixa com a chave desligada segue a regra da 3.1a (900 px)', () => {
  assert.equal(telaCaixa(800, true, false), 'conversa');
  assert.equal(telaCaixa(899, false, false), 'lista');
  assert.equal(telaCaixa(900, false, false), 'lado_a_lado');
});

test('foco: abre conversa vai ao título; voltar vai à linha da lista', () => {
  assert.equal(alvoFocoTroca('lista', 'conversa'), 'titulo_conversa');
  assert.equal(alvoFocoTroca('conversa', 'lista'), 'linha_lista');
  assert.equal(alvoFocoTroca('lista', 'lista'), 'nenhum');
  assert.equal(alvoFocoTroca('lado_a_lado', 'lista'), 'nenhum');
});

test('anúncio da troca de tela', () => {
  assert.equal(anuncioTroca('conversa', 'Ana', 3), ''); // o foco no título já lê o nome
  assert.equal(anuncioTroca('lista', null, 1), 'Lista de conversas. 1 conversa.');
  assert.equal(anuncioTroca('lista', null, 5), 'Lista de conversas. 5 conversas.');
  assert.equal(anuncioTroca('lado_a_lado', 'Ana', 5), '');
});

test('teclado: cobertura calculada do visualViewport', () => {
  assert.equal(alturaTeclado(800, 800, 0), 0);
  assert.equal(alturaTeclado(800, 500, 0), 300);
  assert.equal(alturaTeclado(800, 500, 40), 260);
  assert.equal(alturaTeclado(800, 900, 0), 0);
  assert.equal(alturaTeclado(NaN, 500, 0), 0);
  assert.equal(tecladoAberto(300), true);
  assert.equal(tecladoAberto(60), false);
});

test('CSS: ações e campos do celular têm 44 px e só valem com data-celular', () => {
  assert.equal(ALVO_TOQUE_MIN, 44);
  const css = readFileSync(new URL('../inbox/inbox.css', import.meta.url), 'utf8');
  const parte = css.slice(css.indexOf('/* 3.1b: celular'));
  assert.ok(parte.includes('min-height: 44px'));
  const seletores = parte.match(/^[^\n{}/]+(?=\{)/gm) || [];
  assert.ok(seletores.length > 0);
  for (const sel of seletores) assert.ok(sel.includes('[data-celular="1"]'), sel);
});

test('painel: chave 3.1b declarada e Voltar rotulado só com ela', () => {
  const painel = readFileSync(new URL('../inbox/InboxPanel.tsx', import.meta.url), 'utf8');
  assert.ok(painel.includes("celular31b ? 'Voltar para a lista de conversas' : undefined"));
  const env = readFileSync(new URL('../../vite-env.d.ts', import.meta.url), 'utf8');
  assert.ok(env.includes('VITE_INBOX_31B_ENABLED'));
});

test('histórico: só com a chave e até 768 px; uma entrada por abertura; Voltar sem sobra', () => {
  assert.equal(usaHistoricoCelular(true, 360), true);
  assert.equal(usaHistoricoCelular(true, 768), true);
  assert.equal(usaHistoricoCelular(true, 769), false);
  assert.equal(usaHistoricoCelular(false, 360), false);
  assert.equal(acaoAoAbrir(true, false), 'push');
  assert.equal(acaoAoAbrir(true, true), 'nenhuma');
  assert.equal(acaoAoAbrir(false, false), 'nenhuma');
  assert.equal(acaoBotaoVoltar(true), 'history_back');
  assert.equal(acaoBotaoVoltar(false), 'fechar_direto');
  assert.equal(acaoPopstate(true), 'fechar');
  assert.equal(acaoPopstate(false), 'ignorar');
});
