// @ts-nocheck — teste node:test (rodar: node --test src/components/whatsapp/inbox31c.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  calcularJanela,
  caixa31cLigada,
  erroPreenchimento,
  formatarHoraLimite,
  formatarRestante,
  previaCorpo,
  rotuloVariavel,
  textoJanela,
  textoLivreBloqueado,
  ultimaEntrada,
  valoresIniciais,
} from '../inbox/inboxJanela.ts';

const H = 3600_000;
const MIN = 60_000;
// 2026-12-16 15:00 em São Paulo (UTC-3)
const ENTRADA = Date.parse('2026-12-16T18:00:00Z');

test('chave da 3.1c só liga com "1" e vem desligada', () => {
  assert.equal(caixa31cLigada(undefined), false);
  assert.equal(caixa31cLigada(''), false);
  assert.equal(caixa31cLigada('true'), false);
  assert.equal(caixa31cLigada('1'), true);
});

test('calcularJanela: bordas de 23h49, 23h50 (margem do portão), 24h e sem entrada', () => {
  const a = calcularJanela(ENTRADA, ENTRADA + 23 * H + 49 * MIN);
  assert.equal(a.estado, 'aberta');
  assert.equal(a.restanteMs, 1 * MIN);
  assert.equal(calcularJanela(ENTRADA, ENTRADA + 23 * H + 50 * MIN).estado, 'fechada');
  assert.equal(calcularJanela(ENTRADA, ENTRADA + 24 * H).estado, 'fechada');
  assert.equal(calcularJanela(ENTRADA, ENTRADA + 30 * H).restanteMs, 0);
  assert.equal(calcularJanela(ENTRADA, ENTRADA).estado, 'aberta');
  for (const v of [null, undefined, '', 'lixo']) assert.equal(calcularJanela(v, ENTRADA).estado, 'sem_entrada');
});

test('calcularJanela aceita texto ISO e Date, e avisa quando falta até 1 h', () => {
  const iso = new Date(ENTRADA).toISOString();
  assert.equal(calcularJanela(iso, new Date(ENTRADA + 1 * H)).estado, 'aberta');
  assert.equal(calcularJanela(iso, ENTRADA + 1 * H).fechandoEmBreve, false);
  assert.equal(calcularJanela(iso, ENTRADA + 22 * H + 50 * MIN).fechandoEmBreve, true);
  assert.equal(calcularJanela(iso, ENTRADA + 22 * H + 49 * MIN).fechandoEmBreve, false);
});

test('formatarRestante', () => {
  assert.equal(formatarRestante(0), 'menos de 1 min');
  assert.equal(formatarRestante(59_999), 'menos de 1 min');
  assert.equal(formatarRestante(12 * MIN), '12 min');
  assert.equal(formatarRestante(5 * H), '5 h');
  assert.equal(formatarRestante(5 * H + 12 * MIN + 59_000), '5 h 12 min');
  assert.equal(formatarRestante(NaN), 'menos de 1 min');
});

test('formatarHoraLimite: hora de São Paulo, com "amanhã" quando passa da meia-noite', () => {
  const j = calcularJanela(ENTRADA, ENTRADA + 1 * H);
  assert.equal(formatarHoraLimite(j.limite, ENTRADA + 1 * H), 'amanhã 14:50');
  const tarde = calcularJanela(ENTRADA + 9 * H, ENTRADA + 9 * H); // 00:00 do dia 17 em SP
  assert.equal(formatarHoraLimite(tarde.limite, ENTRADA + 9 * H), '23:50');
});

test('textoJanela: aberta, fechando, fechada e sem entrada', () => {
  const agora = ENTRADA + 2 * H;
  const aberta = textoJanela(calcularJanela(ENTRADA, agora), agora);
  assert.equal(aberta.titulo, 'Pode responder até amanhã 14:50');
  assert.equal(aberta.detalhe, 'Faltam 21 h 50 min.');
  const fim = ENTRADA + 23 * H;
  assert.match(textoJanela(calcularJanela(ENTRADA, fim), fim).detalhe, /^Faltam 50 min\. Depois disso só sai um modelo aprovado\.$/);
  const fechada = textoJanela(calcularJanela(ENTRADA, ENTRADA + 25 * H), ENTRADA + 25 * H);
  assert.equal(fechada.titulo, 'Texto livre encerrado');
  assert.doesNotMatch(fechada.detalhe, /mais de 24 horas/);
  assert.match(fechada.detalhe, /Escolha um modelo aprovado/);
  assert.match(textoJanela(calcularJanela(null, agora), agora).titulo, /ainda não escreveu/);
});

test('textoLivreBloqueado: só conversa oficial com janela fechada; EvoGo/Evolution nunca', () => {
  const fechada = calcularJanela(ENTRADA, ENTRADA + 25 * H);
  const aberta = calcularJanela(ENTRADA, ENTRADA + 1 * H);
  const sem = calcularJanela(null, ENTRADA);
  assert.equal(textoLivreBloqueado(true, fechada), true);
  assert.equal(textoLivreBloqueado(true, sem), true);
  assert.equal(textoLivreBloqueado(true, aberta), false);
  assert.equal(textoLivreBloqueado(false, fechada), false);
  assert.equal(textoLivreBloqueado(null, fechada), false);
  assert.equal(textoLivreBloqueado(undefined, sem), false);
});

test('ultimaEntrada usa só a hora do provedor do servidor, nunca a hora de gravação das mensagens', () => {
  assert.equal(ultimaEntrada(new Date(ENTRADA).toISOString()), ENTRADA);
  assert.equal(ultimaEntrada(null), null);
  assert.equal(ultimaEntrada('lixo'), null);
});

const modelo = {
  name: 'pedido_saiu', language: 'pt_BR', category: 'UTILITY',
  corpo: 'Olá {{1}}, seu pedido {{2}} saiu.',
  variaveis: [{ componente: 'body', posicao: 1 }, { componente: 'body', posicao: 2 }],
};

test('previaCorpo troca só o que foi digitado e deixa {{n}} no resto', () => {
  assert.equal(previaCorpo(modelo, ['Ana', '123']), 'Olá Ana, seu pedido 123 saiu.');
  assert.equal(previaCorpo(modelo, ['Ana', '  ']), 'Olá Ana, seu pedido {{2}} saiu.');
  assert.equal(previaCorpo(modelo, []), 'Olá {{1}}, seu pedido {{2}} saiu.');
  const comTitulo = { ...modelo, variaveis: [{ componente: 'header', posicao: 1 }, ...modelo.variaveis] };
  assert.equal(previaCorpo(comTitulo, ['Aviso', 'Ana', '123']), 'Olá Ana, seu pedido 123 saiu.');
});

test('erroPreenchimento e valoresIniciais', () => {
  assert.equal(erroPreenchimento(undefined, []), 'Escolha um modelo aprovado.');
  assert.equal(erroPreenchimento(modelo, ['Ana', '']), 'Preencha todas as variáveis do modelo.');
  assert.equal(erroPreenchimento(modelo, ['Ana', 'x'.repeat(501)]), 'Cada variável aceita até 500 caracteres.');
  assert.equal(erroPreenchimento(modelo, ['Ana', '123']), null);
  assert.equal(erroPreenchimento({ ...modelo, variaveis: [] }, []), null);
  assert.deepEqual(valoresIniciais(modelo), ['', '']);
  assert.deepEqual(valoresIniciais(undefined), []);
});

test('rotuloVariavel', () => {
  assert.equal(rotuloVariavel({ componente: 'body', posicao: 1 }, 0), 'Variável 1 (texto)');
  assert.equal(rotuloVariavel({ componente: 'header', posicao: 1, nome: 'titulo' }, 0), 'Variável titulo (título)');
});

test('painel: chave 3.1c declarada, lida em um lugar e sem ela nada de janela é buscado', () => {
  const env = readFileSync(new URL('../../vite-env.d.ts', import.meta.url), 'utf8');
  assert.ok(env.includes('VITE_INBOX_31C_ENABLED'));
  const painel = readFileSync(new URL('../inbox/InboxPanel.tsx', import.meta.url), 'utf8');
  assert.ok(painel.includes('caixa31cLigada()'));
  assert.match(painel, /if \(!janela31c \|\| !activeConvId\) return;/);
});
