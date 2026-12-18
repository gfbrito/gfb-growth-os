// @ts-nocheck — teste node:test (rodar: node --test src/components/automations/passosWhatsApp.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acrescentar, atualizar, avisosDoPasso, catalogoDoCanal, cenarioParaAlvo, dentroDoHorario, erroDoServidor, errosDoPasso, instanteDoHorario,
  lerGrafo, montarGrafo, nomeDoTipo, textoDoRotulo, validarEditor, waEditorPassosLigado,
} from './passos.ts';
import { igAutomacoesUiLigada } from './automacoes.ts';

const MODELOS = [
  { nome: 'pedido_saiu', idioma: 'pt_BR', categoria: 'UTILITY', corpo: 'Oi {{1}}, o pedido {{2}} saiu.', variaveis: ['variável 1', 'variável 2'] },
  { nome: 'promo', idioma: 'pt_BR', categoria: 'MARKETING', corpo: 'Promo!', variaveis: [] },
];
const OFICIAL = { canal: 'whatsapp', oficial: true, modelos: MODELOS };
const CHIP = { canal: 'whatsapp', oficial: false, modelos: null };

const modelo = (extra = {}) => atualizar(acrescentar([], 'modelo'), 'p1', { modeloNome: 'pedido_saiu', modeloIdioma: 'pt_BR', modeloValores: ['{{first_name}}', 'A1'], ...extra });

test('chave do editor do WhatsApp: só "1" liga', () => {
  assert.equal(waEditorPassosLigado('1'), true);
  for (const v of ['true', '0', '', undefined, null]) assert.equal(waEditorPassosLigado(v), false);
  assert.equal(typeof igAutomacoesUiLigada, 'function');
});

test('catálogo do WhatsApp: sem botões, pedido de dado e resposta no comentário; modelo só no oficial com a lista lida', () => {
  const tipos = (ctx) => catalogoDoCanal(ctx).map((c) => c.tipo);
  const wa = tipos(OFICIAL);
  for (const t of ['botoes', 'pedir_dado', 'resposta_publica']) assert.ok(!wa.includes(t), t);
  for (const t of ['mensagem', 'modelo', 'espera', 'condicao', 'etiqueta', 'campo', 'mover_etapa']) assert.ok(wa.includes(t), t);
  assert.ok(!tipos(CHIP).includes('modelo'));
  assert.ok(!tipos({ ...OFICIAL, modelos: null }).includes('modelo'));
  const ig = tipos({ canal: 'instagram', oficial: false, modelos: null });
  assert.ok(ig.includes('botoes') && !ig.includes('modelo'));
  assert.equal(nomeDoTipo('mensagem', 'whatsapp'), 'Enviar texto');
  assert.equal(nomeDoTipo('mensagem'), 'Enviar mensagem');
});

test('modelo: precisa escolher, estar aprovado no número e ter todas as variáveis válidas', () => {
  assert.deepEqual(errosDoPasso(modelo()[0], OFICIAL), []);
  const vazio = acrescentar([], 'modelo')[0];
  assert.deepEqual(errosDoPasso(vazio, OFICIAL), ['Escolha o modelo aprovado.']);
  assert.match(errosDoPasso(modelo({ modeloNome: 'outro' })[0], OFICIAL).join(' '), /não está aprovado para este número/);
  assert.match(errosDoPasso(modelo({ modeloValores: ['x', ''] })[0], OFICIAL).join(' '), /Preencha variável 2/);
  assert.match(errosDoPasso(modelo({ modeloValores: ['x'] })[0], OFICIAL).join(' '), /2 variável\(is\)/);
  assert.match(errosDoPasso(modelo({ modeloValores: ['{{nome}}', 'a'] })[0], OFICIAL).join(' '), /\{\{nome\}\}/);
  assert.match(errosDoPasso(modelo({ modeloValores: ['x'.repeat(501), 'a'] })[0], OFICIAL).join(' '), /500/);
  // modelo sem variável não pede valores
  assert.deepEqual(errosDoPasso(modelo({ modeloNome: 'promo', modeloValores: [] })[0], OFICIAL), []);
  // chip não tem modelo; lista ainda não lida não derruba o passo
  assert.match(errosDoPasso(modelo()[0], CHIP).join(' '), /número oficial/);
  assert.deepEqual(errosDoPasso(modelo()[0], { ...OFICIAL, modelos: null }), []);
});

test('mensagem do WhatsApp oficial: avisa que fora da janela de 24 h só sai modelo; com modelo de reserva o aviso some', () => {
  let p = atualizar(acrescentar([], 'mensagem'), 'p1', { texto: 'Oi!' })[0];
  assert.deepEqual(errosDoPasso(p, OFICIAL), []);
  assert.match(avisosDoPasso(p, OFICIAL)[0], /este texto não sai e a automação para/);
  assert.match(avisosDoPasso({ ...p, semModelo: 'seguir' }, OFICIAL)[0], /pulado/);
  assert.deepEqual(avisosDoPasso(p, CHIP), []);
  assert.deepEqual(avisosDoPasso(p, { canal: 'instagram', oficial: false, modelos: null }), []);
  p = { ...p, modeloNome: 'pedido_saiu', modeloIdioma: 'pt_BR', modeloValores: ['a', 'b'] };
  assert.deepEqual(avisosDoPasso(p, OFICIAL), []);
  assert.deepEqual(errosDoPasso(p, OFICIAL), []);
  assert.match(errosDoPasso({ ...p, modeloValores: ['a', ''] }, OFICIAL).join(' '), /Preencha/);
});

test('grafo do WhatsApp: modelo, texto com reserva e condições da 4.9 voltam iguais', () => {
  let p = acrescentar([], 'condicao');
  p = atualizar(p, 'p1', { condTipo: 'janela', condValor: '' });
  p = acrescentar(p, 'mensagem');
  p = atualizar(p, 'p2', { texto: 'Oi {{first_name}}', modeloNome: 'pedido_saiu', modeloIdioma: 'pt_BR', modeloValores: ['{{first_name}}', 'A1'], semModelo: 'seguir' });
  p = acrescentar(p, 'modelo');
  p = atualizar(p, 'p3', { modeloNome: 'promo', modeloIdioma: 'pt_BR', modeloValores: [] });
  p = atualizar(p, 'p1', { saidas: { sim: 'p2', nao: 'p3' } });
  p = acrescentar(p, 'condicao');
  p = atualizar(p, 'p4', { condTipo: 'horario', horaDe: '8', horaAte: '18', dias: [5, 1] });
  const g = montarGrafo('f1', ['x'], p, OFICIAL);
  assert.deepEqual(g.nos.find((n) => n.id === 'p1').se, { janela: 'aberta' });
  assert.deepEqual(g.nos.find((n) => n.id === 'p2'), { id: 'p2', tipo: 'mensagem', sideEffect: 'envio', texto: 'Oi {{first_name}}', modelo: { nome: 'pedido_saiu', idioma: 'pt_BR', valores: ['{{first_name}}', 'A1'] }, semModelo: 'seguir' });
  assert.deepEqual(g.nos.find((n) => n.id === 'p3'), { id: 'p3', tipo: 'modelo', sideEffect: 'envio', modelo: { nome: 'promo', idioma: 'pt_BR', valores: [] }, semModelo: 'parar' });
  assert.deepEqual(g.nos.find((n) => n.id === 'p4').se, { horario: { de: 8, ate: 18, dias: [1, 5] } });
  const l = lerGrafo(g, 'whatsapp');
  assert.equal(l.ok, true);
  assert.deepEqual(montarGrafo('f1', l.palavras, l.passos, OFICIAL), g);
});

test('texto sem reserva e sem "seguir" sai como antes (sem campos novos); chip não leva modelo nem semModelo', () => {
  const p = atualizar(acrescentar([], 'mensagem'), 'p1', { texto: 'Oi' });
  assert.deepEqual(montarGrafo('f', ['x'], p, OFICIAL).nos[0], { id: 'p1', tipo: 'mensagem', sideEffect: 'envio', texto: 'Oi' });
  const c = atualizar(p, 'p1', { semModelo: 'seguir', modeloNome: 'promo', modeloIdioma: 'pt_BR' });
  assert.deepEqual(montarGrafo('f', ['x'], c, CHIP).nos[0], { id: 'p1', tipo: 'mensagem', sideEffect: 'envio', texto: 'Oi' });
});

test('o Instagram segue como antes: não abre modelo nem condição da 4.9, e o WhatsApp não abre botões', () => {
  const base = { schemaVersion: 1, id: 'f', gatilho: { tipo: 'comentario', palavras: ['q'] }, inicio: 'a', arestas: [{ de: 'a', rotulo: 'proximo', para: 'fim' }] };
  const fim = { id: 'fim', tipo: 'fim', sideEffect: 'nenhum' };
  const modeloNo = { id: 'a', tipo: 'modelo', sideEffect: 'envio', modelo: { nome: 'x', idioma: 'pt_BR', valores: [] } };
  assert.equal(lerGrafo({ ...base, nos: [modeloNo, fim] }).ok, false);
  assert.equal(lerGrafo({ ...base, nos: [modeloNo, fim] }, 'whatsapp').ok, true);
  const jan = { id: 'a', tipo: 'condicao', sideEffect: 'nenhum', se: { janela: 'aberta' } };
  const arestas = [{ de: 'a', rotulo: 'sim', para: 'fim' }, { de: 'a', rotulo: 'nao', para: 'fim' }];
  assert.equal(lerGrafo({ ...base, nos: [jan, fim], arestas }).ok, false);
  assert.equal(lerGrafo({ ...base, nos: [jan, fim], arestas }, 'whatsapp').ok, true);
  const bot = { id: 'a', tipo: 'botoes', sideEffect: 'envio', texto: 'x', opcoes: ['Sim'] };
  const l = lerGrafo({ ...base, nos: [bot, fim], arestas: [{ de: 'a', rotulo: 'Sim', para: 'fim' }] }, 'whatsapp');
  assert.equal(l.ok, false);
  assert.match(l.motivo, /WhatsApp não aceita/);
  // condição com valor fora da lista não abre
  assert.equal(lerGrafo({ ...base, nos: [{ ...jan, se: { etapa: 'XYZ' } }, fim], arestas }, 'whatsapp').ok, false);
});

test('condições novas: validação e rótulos das saídas', () => {
  const c = (m) => atualizar(acrescentar([], 'condicao'), 'p1', m)[0];
  assert.deepEqual(errosDoPasso(c({ condTipo: 'etapa', condValor: 'VENDA' }), OFICIAL), []);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'etapa', condValor: '' }), OFICIAL), ['Escolha uma etapa do funil.']);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'origem', condValor: 'ADS' }), OFICIAL), []);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'origem', condValor: 'X' }), OFICIAL), ['Escolha a origem do lead.']);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'janela' }), OFICIAL), []);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'descadastrado' }), OFICIAL), []);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'horario', horaDe: '8', horaAte: '18' }), OFICIAL), []);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'horario', horaDe: '8', horaAte: '25' }), OFICIAL), ['As horas vão de 0 a 23 (o fim pode ser 24).']);
  assert.deepEqual(errosDoPasso(c({ condTipo: 'horario', horaDe: '8', horaAte: '8' }), OFICIAL), ['A hora de início não pode ser igual à de fim.']);
  assert.match(errosDoPasso(c({ condTipo: 'janela' }), { canal: 'instagram', oficial: false, modelos: null })[0], /só existe nos fluxos do WhatsApp/);
  assert.equal(textoDoRotulo({ tipo: 'condicao', opcoes: [], condTipo: 'janela' }, 'sim'), 'Se sim');
  assert.equal(textoDoRotulo({ tipo: 'condicao', opcoes: [], condTipo: 'etiqueta' }, 'nao'), 'Se não tiver');
});

test('espera: 7 dias no WhatsApp, 24 h no Instagram', () => {
  const e = (h) => atualizar(acrescentar([], 'espera'), 'p1', { horas: h })[0];
  assert.deepEqual(errosDoPasso(e('72'), OFICIAL), []);
  assert.match(errosDoPasso(e('169'), OFICIAL)[0], /168/);
  assert.match(errosDoPasso(e('72'))[0], /24 horas/);
});

test('validarEditor no WhatsApp: não pede palavra de comentário, mas junta os erros dos passos', () => {
  const ok = atualizar(acrescentar([], 'mensagem'), 'p1', { texto: 'Oi' });
  assert.equal(validarEditor('quero', ok, OFICIAL).palavras, undefined);
  assert.ok(validarEditor('', ok, OFICIAL).palavras);
  const ruim = [...ok, ...modelo({ modeloNome: 'nao_existe' }).map((p) => ({ ...p, id: 'p9' }))];
  assert.ok(validarEditor('quero', ruim, OFICIAL).porPasso.p9.length > 0);
});

test('horário: mesma regra do motor (meia-noite e dia da faixa), em Brasília', () => {
  const brt = (iso) => Date.parse(iso) ; // iso já em UTC; BRT = UTC-3
  // 2026-12-14 é segunda; 12:00 UTC = 09:00 BRT
  assert.equal(dentroDoHorario(brt('2026-12-14T12:00:00Z'), 8, 18, [1]), true);
  assert.equal(dentroDoHorario(brt('2026-12-14T12:00:00Z'), 8, 18, [2]), false);
  assert.equal(dentroDoHorario(brt('2026-12-14T23:00:00Z'), 8, 18, []), false); // 20h BRT
  // 22h às 6h: 02:00 BRT de terça (05:00Z) vale para a faixa que começou na segunda
  assert.equal(dentroDoHorario(brt('2026-12-15T05:00:00Z'), 22, 6, [1]), true);
  assert.equal(dentroDoHorario(brt('2026-12-15T05:00:00Z'), 22, 6, [2]), false);
  const p = { horaDe: '8', horaAte: '18', dias: [1, 2, 3, 4, 5] };
  const desde = Date.parse('2026-12-12T15:00:00Z'); // sábado
  const dentro = instanteDoHorario(p, true, desde);
  const fora = instanteDoHorario(p, false, desde);
  assert.ok(dentro > desde && dentroDoHorario(dentro, 8, 18, p.dias));
  assert.ok(fora > desde && !dentroDoHorario(fora, 8, 18, p.dias));
});

test('simulação do WhatsApp: janela aberta por padrão; "janela" não e "sim" escolhem o contato; horário muda a hora do primeiro evento', () => {
  let p = acrescentar([], 'condicao');
  p = atualizar(p, 'p1', { condTipo: 'janela' });
  p = acrescentar(p, 'mensagem'); p = atualizar(p, 'p2', { texto: 'a' });
  p = acrescentar(p, 'modelo'); p = atualizar(p, 'p3', { modeloNome: 'promo', modeloIdioma: 'pt_BR' });
  p = atualizar(p, 'p1', { saidas: { sim: 'p2', nao: 'p3' } });
  const sim = cenarioParaAlvo(p, 'quero', { tipo: 'envio', nodeId: 'p2' }, OFICIAL);
  assert.ok(Date.parse(sim.contato.ultimaMensagemEm) < Date.now());
  const nao = cenarioParaAlvo(p, 'quero', { tipo: 'envio', nodeId: 'p3' }, OFICIAL);
  assert.equal(nao.contato.ultimaMensagemEm, undefined);
  // texto simples: janela aberta
  const so = atualizar(acrescentar([], 'mensagem'), 'p1', { texto: 'a' });
  assert.ok(cenarioParaAlvo(so, 'q', undefined, OFICIAL).contato.ultimaMensagemEm);
  assert.equal(cenarioParaAlvo(so, 'q').contato.ultimaMensagemEm, undefined);
  // etapa e horário
  let q = atualizar(acrescentar([], 'condicao'), 'p1', { condTipo: 'etapa', condValor: 'VENDA' });
  q = acrescentar(q, 'mensagem'); q = atualizar(q, 'p2', { texto: 'x' });
  q = atualizar(q, 'p1', { saidas: { sim: 'p2', nao: '@fim' } });
  assert.equal(cenarioParaAlvo(q, 'q', { tipo: 'envio', nodeId: 'p2' }, OFICIAL).contato.etapa, 'VENDA');
  let h = atualizar(acrescentar([], 'condicao'), 'p1', { condTipo: 'horario', horaDe: '8', horaAte: '18' });
  h = acrescentar(h, 'mensagem'); h = atualizar(h, 'p2', { texto: 'x' });
  h = atualizar(h, 'p1', { saidas: { sim: 'p2', nao: '@fim' } });
  const c = cenarioParaAlvo(h, 'q', { tipo: 'envio', nodeId: 'p2' }, OFICIAL);
  assert.ok(c.eventos[0].em);
  assert.equal(dentroDoHorario(Date.parse(c.eventos[0].em), 8, 18, []), true);
  assert.ok(Date.parse(c.contato.ultimaMensagemEm) < Date.parse(c.eventos[0].em));
});

test('erros do servidor sobre modelo e condição vão para o passo certo', () => {
  const passos = acrescentar(modelo(), 'condicao');
  assert.match(erroDoServidor('modelo "pedido_saiu" (pt_BR) em p1: modelo não aprovado na Meta (PAUSED)', passos).texto, /não pode ser usado: modelo não aprovado na Meta \(PAUSED\)/);
  assert.equal(erroDoServidor('modelo "pedido_saiu" (pt_BR) em p1: x', passos).passoId, 'p1');
  assert.match(erroDoServidor('modelo exige um número oficial escolhido no fluxo', passos).texto, /número oficial/);
  assert.equal(erroDoServidor('modelo exige um número oficial escolhido no fluxo', passos).passoId, null);
  assert.match(erroDoServidor('modelo exige AUTOMATION_WHATSAPP_TEMPLATES_ENABLED: p1', passos).texto, /Peça à agência/);
  assert.equal(erroDoServidor('variável do modelo vazia ou longa demais em p1', passos).passoId, 'p1');
  assert.equal(erroDoServidor('etapa inválida na condição de p2', passos).passoId, 'p2');
  assert.equal(erroDoServidor('horas do horário de p2 vão de 0 a 23 (fim até 24)', passos).passoId, 'p2');
  assert.match(erroDoServidor('condição exige AUTOMATION_CONDITIONS_V2_ENABLED: p2', passos).texto, /não está liberada/);
});

import {
  rotuloModeloForaDaLista, MARGEM_JANELA_MIN, TEXTO_MARGEM_JANELA, VALORES_MODELO_MAX, editorDoFluxoLigado, fraseSemEdicao, linhaDoCartao, mostraEditarFormulario, mostraEditarPassos,
  palavrasParaSalvar,
} from './passos.ts';

const base = { schemaVersion: 1, id: 'f', gatilho: { tipo: 'comentario', palavras: ['preço, prazo', 'Oi', 'oi', '  espaço  '] }, inicio: 'a', arestas: [{ de: 'a', rotulo: 'proximo', para: 'fim' }] };
const fim = { id: 'fim', tipo: 'fim', sideEffect: 'nenhum' };

test('achado 2: palavras do gatilho voltam intactas se o campo não for editado', () => {
  const l = lerGrafo({ ...base, nos: [{ id: 'a', tipo: 'mensagem', sideEffect: 'envio', texto: 'x' }, fim] }, 'whatsapp');
  assert.deepEqual(palavrasParaSalvar(l.palavras, 'preço, prazo, Oi, oi', false), ['preço, prazo', 'Oi', 'oi', '  espaço  ']);
  assert.deepEqual(montarGrafo('f', palavrasParaSalvar(l.palavras, '', false), l.passos, OFICIAL).gatilho.palavras, ['preço, prazo', 'Oi', 'oi', '  espaço  ']);
  assert.deepEqual(palavrasParaSalvar(l.palavras, 'a, A, b', true), ['a', 'b']);
});

test('achado 3: campos que a tela não edita (imagem, futuros) voltam ao salvar; chave desconhecida no modelo ou no horário não abre', () => {
  const no = { id: 'a', tipo: 'mensagem', sideEffect: 'envio', texto: 'x', imagem: 'https://x/y.png', campoFuturo: { a: 1 } };
  const l = lerGrafo({ ...base, nos: [no, fim] }, 'whatsapp');
  assert.equal(l.ok, true);
  const g = montarGrafo('f', l.palavras, atualizar(l.passos, 'a', { texto: 'novo' }), OFICIAL);
  assert.deepEqual(g.nos[0], { ...no, texto: 'novo' });
  const ig = lerGrafo({ ...base, nos: [no, fim] });
  assert.deepEqual(montarGrafo('f', ig.palavras, ig.passos).nos[0], no);
  const comModelo = { id: 'a', tipo: 'modelo', sideEffect: 'envio', modelo: { nome: 'x', idioma: 'pt_BR', valores: [], extra: 1 } };
  const r = lerGrafo({ ...base, nos: [comModelo, fim] }, 'whatsapp');
  assert.equal(r.ok, false);
  assert.match(r.motivo, /modelo com campos/);
  const hor = { id: 'a', tipo: 'condicao', sideEffect: 'nenhum', se: { horario: { de: 8, ate: 9, tz: 'x' } } };
  assert.equal(lerGrafo({ ...base, nos: [hor, fim], arestas: [{ de: 'a', rotulo: 'sim', para: 'fim' }, { de: 'a', rotulo: 'nao', para: 'fim' }] }, 'whatsapp').ok, false);
});

test('achado 4: chaves desligadas deixam o cartão como era; ligadas, o do WhatsApp muda', () => {
  const desl = { ig: false, wa: false };
  const so_ig = { ig: true, wa: false };
  const todas = { ig: true, wa: true };
  const wa = { canal: 'whatsapp', oficial: true, editavel: true, grafo: { ...base, nos: [{ id: 'a', tipo: 'mensagem', sideEffect: 'envio', texto: 'x' }, fim] } };
  const igf = { canal: null, editavel: true, grafo: wa.grafo };
  assert.equal(linhaDoCartao(wa, desl, 'Dispara no comentário'), 'Dispara no comentário');
  assert.equal(linhaDoCartao(wa, so_ig, 'Dispara no comentário'), 'Dispara no comentário');
  assert.equal(linhaDoCartao(wa, todas, 'Dispara no comentário'), 'WhatsApp, número oficial.');
  assert.equal(linhaDoCartao({ ...wa, oficial: false }, todas, 'x'), 'WhatsApp, chip.');
  assert.equal(linhaDoCartao(igf, todas, 'Dispara no comentário'), 'Dispara no comentário');
  // botão antigo "Editar": WhatsApp editável o mantém com a chave desligada
  assert.equal(mostraEditarFormulario(wa, desl), true);
  assert.equal(mostraEditarFormulario(wa, so_ig), true);
  assert.equal(mostraEditarFormulario(wa, todas), false);
  assert.equal(mostraEditarFormulario(igf, todas), true);
  assert.equal(mostraEditarFormulario(igf, desl), true);
  // "Editar passos" só com a chave do canal
  assert.equal(mostraEditarPassos(wa, so_ig), false);
  assert.equal(mostraEditarPassos(wa, todas), true);
  assert.equal(mostraEditarPassos(igf, desl), false);
  assert.equal(mostraEditarPassos(igf, so_ig), true);
  assert.equal(editorDoFluxoLigado(igf, { ig: false, wa: true }), false);
});

test('achado 3b: o cartão mostra o motivo específico quando o editor não abre o fluxo', () => {
  const graf = { ...base, nos: [{ id: 'a', tipo: 'sorteio', sideEffect: 'nenhum' }, fim] };
  const f = { canal: null, editavel: false, grafo: graf };
  assert.match(fraseSemEdicao(f, { ig: true, wa: false }), /sorteio/);
  assert.match(fraseSemEdicao(f, { ig: false, wa: false }), /montada fora da tela/);
  assert.equal(fraseSemEdicao({ canal: null, editavel: true, grafo: graf }, { ig: true, wa: false }), null);
});

test('achado 5: lista de modelos cortada não vira "modelo não aprovado"', () => {
  const p = modelo({ modeloNome: 'fora_da_lista' })[0];
  assert.match(errosDoPasso(p, OFICIAL).join(' '), /não está aprovado/);
  assert.deepEqual(errosDoPasso(p, { ...OFICIAL, truncado: true }).filter((m) => /aprovado/.test(m)), []);
});

test('achado 6: máximo de 20 variáveis (20 passa, 21 não)', () => {
  const vars = (n) => Array.from({ length: n }, (_, i) => `variável ${i + 1}`);
  const mk = (n) => ({ ...OFICIAL, modelos: [{ nome: 'grande', idioma: 'pt_BR', categoria: 'UTILITY', corpo: '', variaveis: vars(n) }] });
  const p = (n) => atualizar(acrescentar([], 'modelo'), 'p1', { modeloNome: 'grande', modeloIdioma: 'pt_BR', modeloValores: Array(n).fill('a') })[0];
  assert.equal(VALORES_MODELO_MAX, 20);
  assert.deepEqual(errosDoPasso(p(20), mk(20)), []);
  assert.match(errosDoPasso(p(21), mk(21)).join(' '), /mais de 20 variáveis/);
});

test('achado 7: a tela explica a margem de 10 minutos da janela oficial', () => {
  assert.equal(MARGEM_JANELA_MIN, 10);
  assert.match(TEXTO_MARGEM_JANELA, /10 minutos/);
  assert.match(TEXTO_MARGEM_JANELA, /23h50/);
  const p = atualizar(acrescentar([], 'mensagem'), 'p1', { texto: 'a' })[0];
  assert.match(avisosDoPasso(p, OFICIAL)[0], /10 minutos/);
});

test('achado 1: o contato de teste do WhatsApp leva nome (para {{first_name}} dos modelos) e a janela fechada não tem última mensagem', () => {
  const so = atualizar(acrescentar([], 'mensagem'), 'p1', { texto: 'a' });
  assert.equal(cenarioParaAlvo(so, 'q', undefined, OFICIAL).contato.nome, 'Contato de teste');
  assert.equal(cenarioParaAlvo(so, 'q').contato.nome, undefined);
});

test('rev2: rótulo do modelo fora da lista não diz "não aprovado" quando a lista veio cortada; contato de teste tem username', () => {
  assert.equal(rotuloModeloForaDaLista('x', 'pt_BR', false), 'x (pt_BR), não aprovado');
  assert.equal(rotuloModeloForaDaLista('x', 'pt_BR', true), 'x (pt_BR), fora da lista carregada');
  const so = atualizar(acrescentar([], 'mensagem'), 'p1', { texto: 'a' });
  assert.equal(cenarioParaAlvo(so, 'q', undefined, OFICIAL).contato.username, 'contato_teste');
});
