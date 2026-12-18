// @ts-nocheck — teste node:test (rodar: node --test src/components/automations/contatos.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  avisoDoCsv, chaveDesligadaNoServidor, criarSequencia, proximaParte, contadoresDaSemana, faixaDaPagina, temAnterior, temProxima, textoPeriodo, igContatosLigados, mensagemDoErroContatos, nomeDoArquivoCsv,
  detalheWhatsApp, nomeDoContato, podeVerContatos, porQueRecebeu, resumoVazio, rotuloEstadoDisparo, rotuloEstadoPasso, rotuloModo,
  textoCampos, textoDisparos, textoOrigem, textoUltimoContato, type ContatoLista,
} from './contatos.ts';

const maria: ContatoLista = {
  id: 'c1', usuario: 'maria', nome: 'Maria', etiquetas: ['quente', 'guia'], campos: { cidade: 'Recife' },
  origem: { tipo: 'post', ref: 'post-9', em: null }, ultimoContatoEm: '2026-12-16T10:00:00Z', criadoEm: '2026-12-10T10:00:00Z', disparos: 2,
};
const joao: ContatoLista = { ...maria, id: 'c2', usuario: 'joao', nome: null, etiquetas: [], campos: {}, origem: { tipo: null, ref: null, em: null }, ultimoContatoEm: null, disparos: 0 };

test('chave: só "1" liga', () => {
  assert.equal(igContatosLigados('1'), true);
  for (const v of ['0', 'true', '', undefined, null]) assert.equal(igContatosLigados(v), false);
});

test('papéis: só agência vê pessoas', () => {
  for (const r of ['OWNER', 'ADMIN', 'GESTOR', 'SUPER_ADMIN']) assert.equal(podeVerContatos(r), true);
  for (const r of ['CLIENT', 'COLLABORATOR', null, undefined]) assert.equal(podeVerContatos(r), false);
});

test('nome do contato com e sem nome e usuário', () => {
  assert.equal(nomeDoContato(maria), 'Maria (@maria)');
  assert.equal(nomeDoContato(joao), '@joao');
  assert.equal(nomeDoContato({ usuario: null, nome: null }), 'Contato sem nome');
});

test('textos de origem, último contato e disparos', () => {
  assert.equal(textoOrigem(maria.origem), 'Comentou em um post: post-9');
  assert.equal(textoOrigem(joao.origem), 'Origem não registrada');
  assert.equal(textoOrigem({ tipo: 'ref', ref: null, em: null }), 'Veio por um link');
  const agora = new Date('2026-12-17T10:00:00Z');
  assert.equal(textoUltimoContato(maria.ultimoContatoEm, agora), 'Última mensagem há 1 dia');
  assert.equal(textoUltimoContato(null, agora), 'Sem mensagem recebida');
  assert.equal(textoUltimoContato('2026-12-17T09:30:00Z', agora), 'Última mensagem há 30 min');
  assert.equal(textoDisparos(0), 'Nenhum disparo');
  assert.equal(textoDisparos(1), '1 disparo');
  assert.equal(textoDisparos(3), '3 disparos');
  assert.deepEqual(textoCampos({ a: '1', b: '2' }), ['a: 1', 'b: 2']);
});

test('aviso do CSV diz o que foi baixado e qual botão baixa o resto', () => {
  const um = { total: 1, exportados: 1, parte: 1, partes: 1, de: 1, ate: 1 };
  assert.equal(avisoDoCsv(um), 'Baixamos 1 contato.');
  assert.equal(avisoDoCsv({ ...um, total: 57, exportados: 57, de: 1, ate: 57 }), 'Baixamos 57 contatos.');
  const p1 = { total: 7000, exportados: 5000, parte: 1, partes: 2, de: 1, ate: 5000 };
  assert.equal(avisoDoCsv(p1), 'Parte 1 de 2 baixada: contatos 1 a 5000 de 7000. Faltam os outros. Use o botão "Baixar parte 2 de 2".');
  const p2 = { total: 7000, exportados: 2000, parte: 2, partes: 2, de: 5001, ate: 7000 };
  assert.equal(avisoDoCsv(p2), 'Parte 2 de 2 baixada: contatos 5001 a 7000 de 7000. Esta era a última parte.');
  assert.equal(proximaParte(p1), 2);
  assert.equal(proximaParte(p2), null);
  assert.equal(nomeDoArquivoCsv('Loja', new Date('2026-12-17T10:00:00Z'), 2), 'contatos-loja-2026-12-17-parte2.csv');
});

test('só o 404 da chave desligada esconde a seção', () => {
  assert.equal(chaveDesligadaNoServidor(404, 'AUTOMATIONS_UI_OFF'), true);
  assert.equal(chaveDesligadaNoServidor(404, 'NOT_FOUND'), false);
  assert.equal(chaveDesligadaNoServidor(404, undefined), false);
  assert.equal(chaveDesligadaNoServidor(403, 'AUTOMATIONS_UI_OFF'), false);
});

test('pedidos fora de ordem: só o mais novo vale', () => {
  const seq = criarSequencia();
  const busca = seq.nova(); // pedido antigo (busca "a")
  const pagina = seq.nova(); // pedido novo (busca "ab")
  // o novo chega primeiro e o antigo chega depois: o antigo não pode sobrescrever
  assert.equal(seq.atual(pagina), true);
  assert.equal(seq.atual(busca), false);
  const terceiro = seq.nova();
  assert.equal(seq.atual(pagina), false);
  assert.equal(seq.atual(terceiro), true);
});

test('páginas: faixa e botões', () => {
  const p = { pagina: 2, porPagina: 50, total: 57 };
  assert.equal(faixaDaPagina(p), 'Mostrando 51 a 57 de 57');
  assert.equal(faixaDaPagina({ ...p, pagina: 1 }), 'Mostrando 1 a 50 de 57');
  assert.equal(faixaDaPagina({ pagina: 1, porPagina: 50, total: 0 }), 'Nenhum resultado');
  assert.equal(temAnterior(p), true);
  assert.equal(temProxima(p), false);
  assert.equal(temProxima({ ...p, pagina: 1 }), true);
  assert.equal(temAnterior({ ...p, pagina: 1 }), false);
});

test('o texto do período diz o que a faixa conta', () => {
  const t = textoPeriodo({ desdeDia: '2026-12-11', ateDia: '2026-12-17' });
  assert.match(t, /De 11\/12 até hoje \(17\/12\), horário de Brasília/);
  assert.match(t, /disparos reais do Instagram que começaram no período e os contatos que chegaram nele/);
  assert.match(t, /Testes e simulações ficam de fora/);
});

test('nome do arquivo: sem acento, sem barra, com data', () => {
  assert.equal(nomeDoArquivoCsv('Padaria São João / Centro', new Date('2026-12-17T10:00:00Z')), 'contatos-padaria-sao-joao-centro-2026-12-17.csv');
  assert.equal(nomeDoArquivoCsv('???', new Date('2026-12-17T10:00:00Z')), 'contatos-cliente-2026-12-17.csv');
});

test('rótulos do histórico seguem o glossário', () => {
  assert.equal(rotuloModo('real'), 'Envio real');
  assert.equal(rotuloModo('sem_envio'), 'Teste sem enviar');
  assert.equal(rotuloModo('simulacao'), 'Simulação, nada foi enviado');
  assert.equal(rotuloEstadoDisparo('humano'), 'Passado para uma pessoa');
  assert.equal(rotuloEstadoDisparo('outro'), 'Em andamento');
  assert.equal(rotuloEstadoPasso({ estado: 'feito', simulado: true }), 'Simulado, não foi enviado');
  assert.equal(rotuloEstadoPasso({ estado: 'feito', simulado: false }), 'Feito');
  assert.equal(rotuloEstadoPasso({ estado: 'pendente', simulado: false }), 'Na fila');
});

test('por que recebeu: só com evidência da própria execução', () => {
  const real = { automacao: 'Guia', gatilho: 'comentario', modo: 'real', estado: 'concluida', motivo: null };
  assert.equal(porQueRecebeu(real), 'A pessoa comentou e entrou em "Guia".');
  assert.equal(porQueRecebeu({ ...real, gatilho: null }), 'Entrou em "Guia". Origem não registrada.');
  assert.match(porQueRecebeu({ ...real, modo: 'simulacao' }), /Foi um teste: nada foi enviado ao Instagram\./);
  assert.match(porQueRecebeu({ ...real, estado: 'parada', motivo: 'pediu para sair' }), /Motivo: pediu para sair\./);
  assert.doesNotMatch(porQueRecebeu({ ...real, motivo: 'x' }), /Motivo/);
});

test('histórico explica janela, modelo e motivo de passo pulado', () => {
  const passo = (whatsapp, estado = 'feito', simulado = false) => ({ passo: 'n1', passagem: 1, estado, simulado, resultado: null, feitoEm: null, whatsapp });
  assert.equal(detalheWhatsApp(passo({ janela: 'aberta', modelo: null, idioma: null, motivo: null })), 'Enviado dentro da janela de 24 h.');
  assert.equal(detalheWhatsApp(passo({ janela: 'modelo', modelo: 'pedido_saiu', idioma: 'pt_BR', motivo: null })), 'Modelo usado “pedido_saiu” (pt_BR).');
  assert.equal(detalheWhatsApp(passo({ janela: 'modelo', modelo: 'pedido_saiu', idioma: 'pt_BR', motivo: 'recusado' }, 'falhou')), 'Modelo “pedido_saiu” (pt_BR) não saiu: recusado.');
  assert.equal(detalheWhatsApp(passo({ janela: 'modelo', modelo: null, idioma: null, motivo: null }, 'aguardando')), 'Modelo na fila.');
  assert.equal(detalheWhatsApp(passo({ janela: 'aberta', modelo: null, idioma: null, motivo: null }, 'feito', true)), null);
  assert.equal(detalheWhatsApp(passo({ janela: 'modelo', modelo: null, idioma: null, motivo: 'sem modelo' })), 'Modelo não saiu: sem modelo.');
  assert.equal(detalheWhatsApp(passo({ janela: 'modelo', modelo: 'pedido', idioma: null, motivo: null })), 'Modelo usado “pedido”.');
  assert.equal(detalheWhatsApp(passo({ janela: 'fechada', modelo: null, idioma: null, motivo: 'janela de 24 h fechada e o passo não tem modelo aprovado' })), 'Pulado: janela de 24 h fechada e o passo não tem modelo aprovado.');
});

test('contadores dos 7 dias e estado vazio', () => {
  const zero = { desdeDia: '2026-12-11', ateDia: '2026-12-17', disparos: 0, concluidos: 0, paradas: 0, comPessoa: 0, contatosNovos: 0, passosFeitos: 0 };
  assert.equal(resumoVazio(zero), true);
  assert.equal(resumoVazio({ ...zero, passosFeitos: 1 }), true); // passos não aparecem na faixa
  assert.equal(resumoVazio({ ...zero, contatosNovos: 1 }), false);
  const c = contadoresDaSemana({ ...zero, disparos: 5, paradas: 1 });
  assert.equal(c.find((x) => x.chave === 'disparos').valor, 5);
  assert.equal(c.length, 5);
  assert.equal(c.some((x) => x.chave === 'testes'), false);
});

test('mensagens de erro em português simples', () => {
  assert.match(mensagemDoErroContatos(403), /não tem acesso/);
  assert.match(mensagemDoErroContatos(0), /Sem conexão/);
  assert.match(mensagemDoErroContatos(500), /Tente de novo/);
  for (const s of [0, 403, 404, 500]) assert.ok(!mensagemDoErroContatos(s).includes('\u2014'));
});
