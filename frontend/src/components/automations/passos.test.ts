// @ts-nocheck — teste node:test (rodar: node --test src/components/automations/passos.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acrescentar, acrescentarBotao, alvosFaltantes, apontamParaPasso, atualizar, cenarioParaAlvo, errosDoCorpo, textoApontam, textoNaoCobriu, distribuirErrosDoServidor, editorValido, erroDoServidor,
  errosDaMensagem, errosDoPasso, igEditorPassosLigado, lerGrafo, montarGrafo, mover, passosSemCaminho, remover, removerBotao,
  textoConfirmaExcluir, textoDoDestino, validarEditor,
} from './passos.ts';

const grafoForm = {
  schemaVersion: 1, id: 'f1', gatilho: { tipo: 'comentario', palavras: ['quero'] }, inicio: 'resposta',
  nos: [{ id: 'resposta', tipo: 'mensagem', sideEffect: 'envio', texto: 'Oi {{first_name}}!' }, { id: 'fim', tipo: 'fim', sideEffect: 'nenhum' }],
  arestas: [{ de: 'resposta', rotulo: 'proximo', para: 'fim' }],
};

/** Mensagem, botões (Sim/Não/outro) e dois finais. */
function comBotoes() {
  let p = acrescentar([], 'mensagem');
  p = atualizar(p, 'p1', { texto: 'Oi!' });
  p = acrescentar(p, 'botoes');
  p = atualizar(p, 'p2', { texto: 'Quer o guia?', opcoes: ['Sim', 'Não'] });
  p = acrescentar(p, 'mensagem');
  p = atualizar(p, 'p3', { texto: 'Aqui está.' });
  p = atualizar(p, 'p2', { saidas: { b0: 'p3', b1: '@fim', outro: '@fim' } });
  return p;
}

test('chave: só "1" liga o editor', () => {
  assert.equal(igEditorPassosLigado('1'), true);
  for (const v of ['true', '0', '', undefined, null]) assert.equal(igEditorPassosLigado(v), false);
});

test('grafo do formulário da IG.9a abre como 1 passo e volta igual', () => {
  const l = lerGrafo(grafoForm);
  assert.equal(l.ok, true);
  assert.equal(l.passos.length, 1);
  assert.equal(l.passos[0].texto, 'Oi {{first_name}}!');
  const g = montarGrafo('f1', l.palavras, l.passos);
  assert.deepEqual(g, grafoForm);
});

test('grafo com tipo desconhecido não abre, sem perder nada em silêncio', () => {
  const g = { ...grafoForm, nos: [...grafoForm.nos, { id: 'x', tipo: 'sorteio', sideEffect: 'nenhum' }] };
  const l = lerGrafo(g);
  assert.equal(l.ok, false);
  assert.match(l.motivo, /sorteio/);
  assert.equal(lerGrafo(null).ok, false);
  // 4.9: condição de etapa, origem ou horário não abre (o editor só mostra etiqueta e campo)
  const c = { ...grafoForm, nos: [...grafoForm.nos, { id: 'c', tipo: 'condicao', sideEffect: 'nenhum', se: { etapa: 'VENDA' } }] };
  const lc = lerGrafo(c);
  assert.equal(lc.ok, false);
  assert.match(lc.motivo, /condição/);
  assert.equal(lerGrafo({ ...grafoForm, gatilho: { tipo: 'mensagem', palavras: [] } }).ok, false);
});

test('botões: aresta por texto do botão, "outro" sempre presente, fim no final', () => {
  const g = montarGrafo('f1', ['quero'], comBotoes());
  assert.equal(g.inicio, 'p1');
  assert.deepEqual(g.nos.find((n) => n.id === 'p2'), { id: 'p2', tipo: 'botoes', sideEffect: 'envio', texto: 'Quer o guia?', opcoes: ['Sim', 'Não'] });
  const de = (id) => g.arestas.filter((a) => a.de === id).map((a) => `${a.rotulo}>${a.para}`);
  assert.deepEqual(de('p1'), ['proximo>p2']);
  assert.deepEqual(de('p2'), ['Sim>p3', 'Não>fim', 'outro>fim']);
  assert.deepEqual(de('p3'), ['proximo>fim']);
});

test('ida e volta do grafo com desvio preserva destinos', () => {
  const g = montarGrafo('f1', ['quero'], comBotoes());
  const l = lerGrafo(g);
  assert.equal(l.ok, true);
  assert.deepEqual(montarGrafo('f1', l.palavras, l.passos), g);
});

test('texto do destino: Passo N ou Termina aqui', () => {
  const p = comBotoes();
  assert.equal(textoDoDestino(p, 1, 'b0'), 'Passo 3');
  assert.equal(textoDoDestino(p, 1, 'b1'), 'Termina aqui');
  assert.equal(textoDoDestino(p, 2, 'proximo'), 'Termina aqui');
  assert.equal(textoDoDestino(p, 0, 'proximo'), 'Passo 2');
});

test('reordenar: o "próximo" acompanha a lista e o desvio por id continua', () => {
  const p = comBotoes();
  const m = mover(p, 2, 0);
  assert.deepEqual(m.map((x) => x.id), ['p3', 'p1', 'p2']);
  assert.equal(textoDoDestino(m, 2, 'b0'), 'Passo 1');
  assert.deepEqual(mover(p, 0, 9).map((x) => x.id), ['p1', 'p2', 'p3']);
});

test('excluir passo que é destino: conta os botões e passa a terminar', () => {
  const p = comBotoes();
  assert.equal(apontamParaPasso(p, 'p3'), 1);
  assert.equal(textoConfirmaExcluir(1), '1 botão aponta para este passo.');
  assert.equal(textoConfirmaExcluir(3), '3 botões apontam para este passo.');
  const r = remover(p, 'p3');
  assert.equal(r.length, 2);
  assert.equal(r[1].saidas.b0, '@fim');
});

test('botões: acrescentar até 3, remover desloca os desvios', () => {
  let p = comBotoes();
  p = acrescentarBotao(p, 'p2');
  p = atualizar(p, 'p2', { opcoes: ['Sim', 'Não', 'Talvez'] });
  assert.equal(acrescentarBotao(p, 'p2')[1].opcoes.length, 3);
  p = atualizar(p, 'p2', { saidas: { ...p[1].saidas, b0: 'p3', b1: '@fim', b2: 'p1' } });
  p = removerBotao(p, 'p2', 0);
  assert.deepEqual(p[1].opcoes, ['Não', 'Talvez']);
  assert.equal(p[1].saidas.b0, '@fim');
  assert.equal(p[1].saidas.b1, 'p1');
});

test('corrigir a letra de um botão não perde o desvio', () => {
  let p = comBotoes();
  p = atualizar(p, 'p2', { opcoes: ['Simm', 'Não'] });
  assert.equal(p[1].saidas.b0, 'p3');
});

test('validação do botão: 21 letras, 4 botões, repetido, vazio', () => {
  let p = comBotoes()[1];
  assert.deepEqual(errosDoPasso(p), []);
  assert.deepEqual(errosDoPasso({ ...p, opcoes: ['a'.repeat(21), 'b'] }), ['Máximo de 20 letras no botão. "' + 'a'.repeat(21) + '" tem 21.']);
  assert.ok(errosDoPasso({ ...p, opcoes: ['a', 'b', 'c', 'd'] }).includes('Use até 3 botões.'));
  assert.ok(errosDoPasso({ ...p, opcoes: ['Sim', 'sim'] }).includes('Dois botões têm o mesmo texto.'));
  assert.ok(errosDoPasso({ ...p, opcoes: ['Sim', ''] }).includes('Todo botão precisa de um texto.'));
  assert.ok(errosDoPasso({ ...p, opcoes: ['Outro', 'x'] }).some((m) => m.includes('reservado')));
});

test('validação por tipo de passo', () => {
  const vazio = (tipo) => acrescentar([], tipo)[0];
  assert.deepEqual(errosDoPasso(vazio('mensagem')), ['Escreva o texto da mensagem.']);
  assert.match(errosDoPasso({ ...vazio('mensagem'), texto: 'Oi {{nome}}' })[0], /variável \{\{nome\}\} não existe/);
  assert.match(errosDoPasso({ ...vazio('mensagem'), texto: 'a'.repeat(1001) })[0], /até 1000 caracteres. Este tem 1001/);
  assert.equal(errosDoPasso({ ...vazio('espera'), horas: '25' }).length, 1);
  assert.equal(errosDoPasso({ ...vazio('espera'), horas: '1.5' }).length, 1);
  assert.deepEqual(errosDoPasso({ ...vazio('espera'), horas: '2' }), []);
  assert.equal(errosDoPasso(vazio('condicao')).length, 1);
  assert.equal(errosDoPasso(vazio('campo')).length, 2);
  assert.equal(errosDoPasso(vazio('criar_tarefa')).length, 1);
  assert.deepEqual(errosDoPasso(vazio('humano')), []);
  assert.deepEqual(errosDoPasso(vazio('iniciar_lead')), []);
  assert.equal(errosDoPasso({ ...vazio('pedir_dado'), texto: 'E-mail?' }).length, 1);
});

test('validarEditor: sem passos, palavra de saída e tudo certo', () => {
  assert.ok(validarEditor('quero', []).geral.includes('Acrescente pelo menos um passo.'));
  assert.ok(validarEditor('sair', comBotoes()).palavras);
  assert.ok(validarEditor('', comBotoes()).palavras);
  assert.equal(editorValido(validarEditor('quero', comBotoes())), true);
});

test('passo que nenhum caminho alcança é avisado', () => {
  let p = comBotoes();
  p = atualizar(p, 'p2', { saidas: { b0: '@fim', b1: '@fim', outro: '@fim' } });
  assert.deepEqual([...passosSemCaminho(p)], ['p3']);
  assert.deepEqual([...passosSemCaminho(comBotoes())], []);
});

test('erros do servidor vão para o passo certo, em português', () => {
  const p = comBotoes();
  assert.deepEqual(errosDaMensagem('Grafo inválido: p2 precisa da aresta "Sim"; variável desconhecida em p1: nome.'), ['p2 precisa da aresta "Sim"', 'variável desconhecida em p1: nome']);
  assert.deepEqual(errosDaMensagem('outra coisa'), []);
  assert.deepEqual(erroDoServidor('p2 precisa da aresta "Sim"', p), { passoId: 'p2', texto: 'Escolha para onde ir: se clicar em "Sim".' });
  assert.deepEqual(erroDoServidor('variável desconhecida em p1: nome', p), { passoId: 'p1', texto: 'A variável {{nome}} não existe. Use {{first_name}} ou {{username}}.' });
  assert.equal(erroDoServidor('nó exige AUTOMATIONS_WHATSAPP_ENABLED: p3', p).passoId, 'p3');
  const t = acrescentar(p, 'resposta_publica');
  assert.equal(erroDoServidor('tipo desconhecido: resposta_publica', t).passoId, 'p4');
  assert.equal(erroDoServidor('gatilho sem palavra', p).passoId, null);
  const d = distribuirErrosDoServidor(['etapa inválida em p1', 'etapa inválida em p1', 'algo novo'], p);
  assert.deepEqual(d, { geral: ['algo novo'], porPasso: { p1: ['Escolha uma etapa do funil.'] } });
});

test('cobertura: caminho mais curto até cada alvo que o servidor diz faltar', () => {
  const p = comBotoes();
  assert.deepEqual(cenarioParaAlvo(p, 'quero').eventos, [{ tipo: 'comentario', texto: 'quero' }]);
  assert.deepEqual(cenarioParaAlvo(p, 'quero', { tipo: 'ramo', nodeId: 'p2', opcao: 'Não' }).eventos, [{ tipo: 'comentario', texto: 'quero' }, { tipo: 'mensagem', texto: 'Não' }]);
  assert.deepEqual(cenarioParaAlvo(p, 'quero', { tipo: 'envio', nodeId: 'p3' }).eventos.map((e) => e.texto), ['quero', 'Sim']);
  assert.equal(cenarioParaAlvo(p, 'quero', { tipo: 'envio', nodeId: 'zz' }), null);
  assert.deepEqual(alvosFaltantes({ nosEnvioFaltantes: ['p3'], ramosBotoesFaltantes: ['p2:Sim', 'p2:Talvez: ok'] }), [
    { tipo: 'envio', nodeId: 'p3' }, { tipo: 'ramo', nodeId: 'p2', opcao: 'Sim' }, { tipo: 'ramo', nodeId: 'p2', opcao: 'Talvez: ok' },
  ]);
  assert.deepEqual(alvosFaltantes(undefined), []);
});

test('cobertura: 2 níveis de 3 botões (mais de 12 caminhos) cobrem com um cenário por alvo', () => {
  let p = acrescentar([], 'botoes');
  p = atualizar(p, 'p1', { texto: 'A?', opcoes: ['a', 'b', 'c'] });
  p = acrescentar(p, 'botoes');
  p = atualizar(p, 'p2', { texto: 'B?', opcoes: ['x', 'y', 'z'] });
  p = acrescentar(p, 'mensagem');
  p = atualizar(p, 'p3', { texto: 'fim' });
  p = atualizar(p, 'p1', { saidas: { b0: 'p2', b1: 'p2', b2: 'p2', outro: '@espera' } });
  p = atualizar(p, 'p2', { saidas: { b0: 'p3', b1: 'p3', b2: 'p3', outro: '@espera' } });
  const faltam = [{ tipo: 'envio', nodeId: 'p3' }, ...['a', 'b', 'c'].map((o) => ({ tipo: 'ramo', nodeId: 'p1', opcao: o })), ...['x', 'y', 'z'].map((o) => ({ tipo: 'ramo', nodeId: 'p2', opcao: o }))];
  for (const a of faltam) assert.notEqual(cenarioParaAlvo(p, 'q', a), null, JSON.stringify(a));
  assert.deepEqual(cenarioParaAlvo(p, 'q', faltam[6]).eventos.map((e) => e.texto), ['q', 'a', 'z']);
});

test('cobertura: espera avança o relógio, dado inválido e condição por etiqueta', () => {
  let p = acrescentar([], 'espera');
  p = atualizar(p, 'p1', { horas: '3' });
  p = acrescentar(p, 'pedir_dado');
  p = acrescentar(p, 'condicao');
  p = atualizar(p, 'p3', { condValor: 'vip', saidas: { sim: '@fim', nao: '@fim' } });
  p = acrescentar(p, 'mensagem');
  p = atualizar(p, 'p4', { texto: 'tente de novo' });
  p = atualizar(p, 'p2', { texto: 'E-mail?', campo: 'email', saidas: { valido: '@proximo', invalido: 'p4' } });
  const c = cenarioParaAlvo(p, 'quero', { tipo: 'envio', nodeId: 'p4' });
  assert.deepEqual(c.eventos.slice(1), [{ tipo: 'tempo', avancarHoras: 4 }, { tipo: 'mensagem', texto: 'x' }]);
  const sim = cenarioParaAlvo(p, 'quero', { tipo: 'ramo', nodeId: 'p3', opcao: 'x' });
  assert.equal(sim, null);
  p = atualizar(p, 'p2', { dado: 'texto' });
  assert.equal(cenarioParaAlvo(p, 'quero', { tipo: 'envio', nodeId: 'p4' }), null);
  assert.match(textoNaoCobriu([{ tipo: 'envio', nodeId: 'p4' }, { tipo: 'ramo', nodeId: 'p2', opcao: 'Sim' }], p), /passo 4, o botão "Sim" do passo 2/);
});

test('botões sem "outro" voltam sem "outro" (continua esperando) e o grafo não muda ao abrir e salvar', () => {
  const g = {
    schemaVersion: 1, id: 'f1', gatilho: { tipo: 'comentario', palavras: ['quero'] }, inicio: 'a',
    nos: [{ id: 'a', tipo: 'botoes', sideEffect: 'envio', texto: ' Oi ', opcoes: ['Sim ', 'Não'] }, { id: 'fim', tipo: 'fim', sideEffect: 'nenhum' }],
    arestas: [{ de: 'a', rotulo: 'Sim ', para: 'fim' }, { de: 'a', rotulo: 'Não', para: 'fim' }],
  };
  const l = lerGrafo(g);
  assert.equal(l.passos[0].saidas.outro, '@espera');
  assert.equal(textoDoDestino(l.passos, 0, 'outro'), 'Continua esperando');
  assert.deepEqual(montarGrafo('f1', l.palavras, l.passos), g); // sem trim, sem aresta nova
});

test('passo com id "fim" não colide com o nó de fim', () => {
  const g = { ...grafoForm, inicio: 'fim', nos: [{ id: 'fim', tipo: 'mensagem', sideEffect: 'envio', texto: 'oi' }, { id: 'f2', tipo: 'fim', sideEffect: 'nenhum' }], arestas: [{ de: 'fim', rotulo: 'proximo', para: 'f2' }] };
  const out = montarGrafo('f1', ['quero'], lerGrafo(g).passos);
  assert.equal(new Set(out.nos.map((n) => n.id)).size, 2);
  assert.equal(out.arestas[0].para, 'fim_');
});

test('texto de excluir: "botões" só quando todos são botões, senão "caminhos"', () => {
  const p = comBotoes();
  assert.equal(textoApontam(p, 'p3'), '1 botão aponta para este passo.');
  const c = atualizar(acrescentar(p, 'condicao'), 'p4', { condValor: 'vip', saidas: { sim: 'p3', nao: '@fim' } });
  assert.equal(textoApontam(c, 'p3'), '2 caminhos apontam para este passo.');
  assert.equal(textoConfirmaExcluir(2, false), '2 caminhos apontam para este passo.');
});

test('erros do corpo (erros[]) valem mais que a mensagem; erro técnico vira frase', () => {
  assert.deepEqual(errosDoCorpo({ erros: ['rótulo "a; b" repetido em p2'] }, 'Grafo inválido: x'), ['rótulo "a; b" repetido em p2']);
  assert.deepEqual(errosDoCorpo({}, 'Grafo inválido: a; b.'), ['a', 'b']);
  assert.match(erroDoServidor('início x não existe', []).texto, /problema na estrutura/);
  assert.match(erroDoServidor('sideEffect de p1 deve ser envio', []).texto, /problema na estrutura/);
});

test('grafo com passo de etiqueta, condição e humano volta igual', () => {
  let p = acrescentar([], 'etiqueta');
  p = atualizar(p, 'p1', { etiqueta: 'quer', acao: 'adicionar' });
  p = acrescentar(p, 'condicao');
  p = atualizar(p, 'p2', { condTipo: 'campo', condValor: 'email', saidas: { sim: '@proximo', nao: '@fim' } });
  p = acrescentar(p, 'humano');
  const g = montarGrafo('f1', ['quero'], p);
  assert.deepEqual(g.nos.find((n) => n.id === 'p2').se, { campo: 'email' });
  assert.equal(g.arestas.filter((a) => a.de === 'p3').length, 0);
  assert.deepEqual(montarGrafo('f1', ['quero'], lerGrafo(g).passos), g);
});
