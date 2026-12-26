// @ts-nocheck — teste node:test (rodar: node --test src/components/automations/automacoes.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  corpoDaSimulacao, corpoDoFormulario, formularioDoFluxo, formularioValido, igAutomacoesUiLigada, lerPalavras,
  mensagemDoErro, passoDaAtivacao, podeLigarDesligar, podeMontar, resumoDaSimulacao, rotuloEstado, textoGatilho,
  textoUltimaExecucao, validarFormulario, type FluxoLista,
} from './automacoes.ts';

const base: FluxoLista = {
  id: 'f1', nome: 'Guia', estado: 'desligado', status: 'rascunho', gatilho: { tipo: 'comentario', palavras: ['quero', 'guia'] },
  resposta: 'Oi!', editavel: true, ultimaExecucaoEm: null, alteracaoPendente: false, simulada: false, podeLigar: true,
  atualizadoEm: '2026-12-17T10:00:00Z',
};

test('chave: só "1" liga', () => {
  assert.equal(igAutomacoesUiLigada('1'), true);
  assert.equal(igAutomacoesUiLigada('true'), false);
  assert.equal(igAutomacoesUiLigada(undefined), false);
  assert.equal(igAutomacoesUiLigada(''), false);
});

test('papéis: GESTOR monta e simula, nunca liga; cliente só lê', () => {
  assert.equal(podeMontar('GESTOR'), true);
  assert.equal(podeLigarDesligar('GESTOR'), false);
  assert.equal(podeLigarDesligar('ADMIN'), true);
  assert.equal(podeLigarDesligar('OWNER'), true);
  for (const r of ['CLIENT', 'COLLABORATOR', null, undefined]) {
    assert.equal(podeMontar(r), false);
    assert.equal(podeLigarDesligar(r), false);
  }
});

test('lerPalavras separa por vírgula e linha, tira vazias e repetidas sem acento ou caixa', () => {
  assert.deepEqual(lerPalavras('Quero, quero,\n  Preço ,, PREÇO\n'), ['Quero', 'Preço']);
  assert.deepEqual(lerPalavras('  '), []);
});

test('formulário: campos obrigatórios e limites', () => {
  assert.deepEqual(Object.keys(validarFormulario({ nome: '', palavras: '', resposta: '' })).sort(), ['nome', 'palavras', 'resposta']);
  assert.equal(formularioValido({ nome: 'A', palavras: 'quero', resposta: 'Oi' }), true);
  assert.ok(validarFormulario({ nome: 'x'.repeat(81), palavras: 'a', resposta: 'b' }).nome);
  assert.ok(validarFormulario({ nome: 'A', palavras: Array.from({ length: 11 }, (_, i) => `p${i}`).join(','), resposta: 'b' }).palavras);
  assert.ok(validarFormulario({ nome: 'A', palavras: 'a', resposta: 'b'.repeat(1001) }).resposta);
});

test('palavra de saída é recusada, com acento e caixa', () => {
  assert.match(validarFormulario({ nome: 'A', palavras: 'quero, SAIR', resposta: 'b' }).palavras ?? '', /saída/);
  assert.ok(validarFormulario({ nome: 'A', palavras: 'Cancelar', resposta: 'b' }).palavras);
  assert.equal(validarFormulario({ nome: 'A', palavras: 'sair de casa', resposta: 'b' }).palavras, undefined);
});

test('palavra de saída com pontuação ou ponto também é recusada, como no motor', () => {
  for (const p of ['sair!', 'STOP.', '  Pare?? ', 'cancelar...']) {
    assert.ok(validarFormulario({ nome: 'A', palavras: p, resposta: 'b' }).palavras, p);
  }
  assert.equal(validarFormulario({ nome: 'A', palavras: 'quero sair', resposta: 'b' }).palavras, undefined);
});

test('corpo e formulário de volta', () => {
  assert.deepEqual(corpoDoFormulario({ nome: ' Guia ', palavras: 'quero, guia', resposta: ' Oi ' }), { nome: 'Guia', palavras: ['quero', 'guia'], resposta: 'Oi' });
  assert.deepEqual(formularioDoFluxo(base), { nome: 'Guia', palavras: 'quero, guia', resposta: 'Oi!', posts: { modo: 'qualquer', ids: [], enviar: false } });
});

test('rótulos: Ligado, Desligado e os especiais', () => {
  assert.equal(rotuloEstado({ estado: 'ligado', status: 'no_ar' }), 'Ligado');
  assert.equal(rotuloEstado({ estado: 'desligado', status: 'pausada' }), 'Desligado');
  assert.equal(rotuloEstado({ estado: 'desligado', status: 'pausado_por_sinal' }), 'Desligado pelo sistema');
  assert.equal(rotuloEstado({ estado: 'teste', status: 'em_teste' }), 'Em teste, sem envio');
});

test('gatilho em texto', () => {
  assert.equal(textoGatilho(['quero']), 'Comentário com "quero"');
  assert.equal(textoGatilho(['quero', 'guia']), 'Comentário com "quero" ou "guia"');
  assert.equal(textoGatilho([]), 'Comentário com uma palavra');
});

test('última execução', () => {
  const agora = new Date('2026-12-17T12:00:00Z');
  assert.equal(textoUltimaExecucao(null, agora), 'Ainda não executou');
  assert.equal(textoUltimaExecucao('2026-12-17T11:59:40Z', agora), 'agora há pouco');
  assert.equal(textoUltimaExecucao('2026-12-17T11:30:00Z', agora), 'há 30 min');
  assert.equal(textoUltimaExecucao('2026-12-17T09:00:00Z', agora), 'há 3 h');
  assert.equal(textoUltimaExecucao('2026-12-16T11:00:00Z', agora), 'há 1 dia');
  assert.equal(textoUltimaExecucao('2026-12-10T12:00:00Z', agora), 'há 7 dias');
  assert.equal(textoUltimaExecucao('lixo', agora), 'Ainda não executou');
});

test('ativação: sem simular não liga; simulada liga; editada volta a pedir simulação', () => {
  const novo = passoDaAtivacao(base);
  assert.equal(novo.acao, 'simular');
  assert.equal(novo.ligarLiberado, false);
  const simulada = passoDaAtivacao({ ...base, simulada: true });
  assert.equal(simulada.acao, 'ligar');
  assert.equal(simulada.ligarLiberado, true);
  const editada = passoDaAtivacao({ estado: 'ligado', podeLigar: true, simulada: false, alteracaoPendente: true });
  assert.equal(editada.acao, 'simular');
  assert.equal(editada.botao, 'Ativar alterações');
  assert.equal(editada.ligarLiberado, false);
  assert.equal(passoDaAtivacao({ estado: 'ligado', podeLigar: false, simulada: false, alteracaoPendente: false }).acao, 'desligar');
  assert.equal(passoDaAtivacao({ estado: 'desligado', podeLigar: false, simulada: false, alteracaoPendente: false }).acao, 'nenhuma');
});

test('simulação: corpo usa a primeira palavra; resumo exige sucesso e liberação', () => {
  assert.deepEqual(corpoDaSimulacao(base), { tipoEvento: 'comentario', texto: 'quero' });
  const ok = resumoDaSimulacao({ sucesso: true, motivoFalha: null, gatilhoCasou: true, envios: [{ nodeId: 'a', texto: 'Oi!' }], liberadoParaAtivar: true });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.envios, ['Oi!']);
  const ruim = resumoDaSimulacao({ sucesso: false, motivoFalha: null, gatilhoCasou: false, envios: [], liberadoParaAtivar: false });
  assert.equal(ruim.ok, false);
  assert.match(ruim.titulo, /não passou/);
  assert.equal(resumoDaSimulacao({ sucesso: true, motivoFalha: null, gatilhoCasou: true, envios: [], liberadoParaAtivar: false }).ok, false);
});

test('mensagens de erro por código e status', () => {
  assert.equal(mensagemDoErro(409, 'SIMULATION_REQUIRED'), 'Simule esta versão antes de ligar.');
  assert.match(mensagemDoErro(403), /Peça ao responsável/);
  assert.match(mensagemDoErro(0), /Sem conexão/);
  assert.match(mensagemDoErro(500, 'X'), /Tente de novo/);
});
