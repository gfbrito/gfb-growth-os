// @ts-nocheck — teste node:test (rodar: node --test src/components/direct/direct.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApiError } from '../../api.ts';
import {
  chaveDesligada, criarDirectApi, erroEnvio, estadoDoEnvio, horarioRelativo, igDmInboxUiLigada, legendaOrigem, legendaStatus,
  mesclarMensagens, pedidoParaEnvio, previaUltima, textoJanelaAberta, textoVazio, urlSegura, TXT_FORA_JANELA,
} from './direct.ts';

const cab = (o = {}) => ({
  id: 'igc_1', contato: { username: 'maria.teste', nome: 'Maria', fotoUrl: null, contatoId: null },
  janela: { aberta: true, fechaEm: '2026-12-23T14:02:00.000Z' }, automacoes: { optOut: { ativo: false }, pausa: { ativa: false, ate: null, tipo: null, podeAlterar: true } },
  podeEnviar: true, motivoNaoEnvia: null, ...o,
});

test('chave: só "1" liga', () => {
  assert.equal(igDmInboxUiLigada('1'), true);
  for (const v of [undefined, null, '', '0', 'true']) assert.equal(igDmInboxUiLigada(v), false);
});

test('janela aberta: botão liberado e "Janela aberta até HH:MM"', () => {
  const agora = new Date('2026-12-22T15:00:00');
  const e = estadoDoEnvio(cab({ janela: { aberta: true, fechaEm: new Date('2026-12-22T20:30:00').toISOString() } }), agora);
  assert.equal(e.podeEnviar, true);
  assert.equal(e.janelaAberta, 'Janela aberta até 20:30');
  assert.equal(e.aviso, null);
});

test('janela aberta noutro dia mostra a data', () => {
  const t = textoJanelaAberta(new Date('2026-12-23T08:05:00').toISOString(), new Date('2026-12-22T15:00:00'));
  assert.equal(t, 'Janela aberta até 23/12 08:05');
  assert.equal(textoJanelaAberta(null), null);
});

test('janela fechada: sem envio e com o aviso', () => {
  const e = estadoDoEnvio(cab({ podeEnviar: false, janela: { aberta: false, fechaEm: null }, motivoNaoEnvia: null }));
  assert.equal(e.podeEnviar, false);
  assert.equal(e.foraDaJanela, true);
  assert.equal(e.aviso, TXT_FORA_JANELA);
  assert.equal(e.janelaAberta, null);
});

test('janela aberta mas servidor não libera (envio pausado): usa o motivo do servidor', () => {
  const e = estadoDoEnvio(cab({ podeEnviar: false, motivoNaoEnvia: 'Envios do Instagram pausados pela agência' }));
  assert.equal(e.podeEnviar, false);
  assert.equal(e.aviso, 'Envios do Instagram pausados pela agência');
});

test('podeEnviar do servidor manda, mesmo com janela.aberta false', () => {
  assert.equal(estadoDoEnvio(cab({ janela: { aberta: false, fechaEm: null }, podeEnviar: true })).podeEnviar, true);
  assert.equal(estadoDoEnvio(cab({ podeEnviar: false })).podeEnviar, false);
});

test('erros do envio: 409, 422, 502 e rede', () => {
  assert.equal(erroEnvio(new ApiError('x', 409, 'JANELA_FECHADA')), TXT_FORA_JANELA);
  assert.equal(erroEnvio(new ApiError('Envio desligado', 409, 'ENVIO_DESLIGADO')), 'Envio desligado');
  assert.match(erroEnvio(new ApiError('Envios pausados', 409, 'ENVIOS_PAUSADOS')), /pausados/);
  assert.match(erroEnvio(new ApiError('Não foi possível concluir o pedido.', 422, 'TEXTO_INVALIDO')), /1 a 1000/);
  assert.match(erroEnvio(new ApiError('Token expirado', 502, 'META_RECUSOU')), /Instagram não aceitou.*Token expirado/);
  assert.match(erroEnvio(new ApiError('Sem conexão', 0, 'NETWORK')), /Sem conexão/);
  assert.match(erroEnvio(new Error('boom')), /Não foi possível enviar/);
});

test('pedidoId: repetir o mesmo texto reaproveita; texto novo gera outro', () => {
  let n = 0; const novo = () => `id${++n}`;
  const a = pedidoParaEnvio(null, 'Oi', novo);
  const b = pedidoParaEnvio(a, 'Oi', novo);
  const c = pedidoParaEnvio(b, 'Oi, tudo bem?', novo);
  assert.equal(a.id, b.id);
  assert.notEqual(b.id, c.id);
});

test('legendas de origem e status', () => {
  assert.equal(legendaOrigem({ direcao: 'in', origem: 'contato', enviadaPor: null }), null);
  assert.equal(legendaOrigem({ direcao: 'out', origem: 'equipe', enviadaPor: { nome: 'Ana' } }), 'Enviada por Ana');
  assert.equal(legendaOrigem({ direcao: 'out', origem: 'automacao', enviadaPor: null }), 'Automação');
  assert.equal(legendaStatus({ status: 'enviada', erro: null }), null);
  assert.equal(legendaStatus({ status: 'nao_confirmada', erro: null }), 'Envio não confirmado; confira no Instagram');
  assert.match(legendaStatus({ status: 'falhou', erro: 'Fora da janela' }), /Não foi enviada: Fora da janela/);
});

test('prévia por tipo', () => {
  const m = (tipo, texto = null, direcao = 'in') => ({ tipo, texto, direcao, em: '2026-12-22T10:00:00Z' });
  assert.equal(previaUltima(m('texto', 'Oi')), 'Oi');
  assert.equal(previaUltima(m('texto', 'Olá', 'out')), 'Você: Olá');
  assert.equal(previaUltima(m('resposta_story', 'Lindo')), 'Respondeu ao seu story: Lindo');
  assert.equal(previaUltima(m('nao_suportada')), 'Mensagem não suportada');
  assert.equal(previaUltima(null), 'Sem mensagens');
});

test('horário relativo', () => {
  const agora = new Date('2026-12-22T15:00:00');
  assert.equal(horarioRelativo(new Date('2026-12-22T14:59:40').toISOString(), agora), 'agora');
  assert.equal(horarioRelativo(new Date('2026-12-22T14:30:00').toISOString(), agora), '30 min');
  assert.equal(horarioRelativo(new Date('2026-12-22T11:00:00').toISOString(), agora), '4 h');
  assert.equal(horarioRelativo(new Date('2026-12-21T11:00:00').toISOString(), agora), 'ontem');
  assert.equal(horarioRelativo(new Date('2026-12-10T11:00:00').toISOString(), agora), '10/12');
});

test('texto do estado vazio usa a conta', () => {
  assert.equal(textoVazio('contateste'), 'Nenhuma conversa ainda. Quando alguém mandar um Direct para @contateste, ela aparece aqui.');
  assert.match(textoVazio(null), /para sua conta,/);
});

test('só links https', () => {
  assert.equal(urlSegura('https://x/y.jpg'), 'https://x/y.jpg');
  for (const u of ['javascript:alert(1)', 'data:text/html,x', 'http://x', '', null]) assert.equal(urlSegura(u), null);
});

test('mesclar mensagens: substitui por id e ordena', () => {
  const m = (id, em, status = 'enviada') => ({ id, em, status });
  const r = mesclarMensagens([m('a', '2026-01-01T10:00:00Z', 'nao_confirmada'), m('c', '2026-01-01T12:00:00Z')], [m('a', '2026-01-01T10:00:00Z', 'enviada'), m('b', '2026-01-01T11:00:00Z')]);
  assert.deepEqual(r.map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(r[0].status, 'enviada');
});

test('cliente da API com mock: URLs, métodos e corpo seguem o contrato', async () => {
  const chamadas = [];
  const mock = async (url, opts = {}) => {
    chamadas.push({ url, method: opts.method ?? 'GET', body: opts.body });
    if (url.includes('/messages') && opts.method === 'POST') return { mensagem: { id: 'igm_9', status: 'nao_confirmada' } };
    return {};
  };
  const api = criarDirectApi('cli 1', mock);
  await api.status();
  await api.conversas();
  await api.conversa('igc_1');
  await api.mensagens('igc_1', { depois: 'abc' });
  const env = await api.enviar('igc_1', 'Oi', 'uuid-1');
  await api.marcarLida('igc_1');
  await api.pausar('igc_1', true);
  await api.desfazerOptOut('igc_1', 'Pediu para voltar');
  await api.sincronizar();
  const base = '/api/automations/direct';
  assert.deepEqual(chamadas.map((c) => `${c.method} ${c.url.split('?')[0]}`), [
    `GET ${base}/status`, `GET ${base}/conversations`, `GET ${base}/conversations/igc_1`, `GET ${base}/conversations/igc_1/messages`,
    `POST ${base}/conversations/igc_1/messages`, `POST ${base}/conversations/igc_1/read`, `POST ${base}/conversations/igc_1/automations/pause`,
    `POST ${base}/conversations/igc_1/optout/revoke`, `POST ${base}/sync`,
  ]);
  for (const c of chamadas) assert.ok(c.url.includes('clientId=cli+1'), c.url);
  assert.ok(chamadas[3].url.includes('depois=abc'));
  assert.deepEqual(chamadas[4].body, { texto: 'Oi', pedidoId: 'uuid-1' });
  assert.deepEqual(chamadas[6].body, { pausar: true });
  assert.deepEqual(chamadas[7].body, { motivo: 'Pediu para voltar' });
  assert.equal(env.httpStatus, 202);
});

test('404 IG_DM_OFF = chave desligada', () => {
  assert.equal(chaveDesligada(new ApiError('x', 404, 'IG_DM_OFF')), true);
  assert.equal(chaveDesligada(new ApiError('x', 404, 'OUTRO')), false);
  assert.equal(chaveDesligada(new ApiError('x', 500, 'IG_DM_OFF')), false);
});

test('a tela não menciona token, page id nem IGSID e não usa travessão', () => {
  const ler = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const f of ['./DirectInbox.tsx', './direct.ts']) {
    const src = ler(f);
    assert.ok(!/igsid|pageId|page_id|access_?token/i.test(src.replace(/Respondeu|erro/g, '')), `${f} cita dado sensível`);
    assert.ok(!src.includes('\u2014'), `${f} tem travessão`);
  }
});

test('Dockerfile registra a chave desligada por padrão', () => {
  const d = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  assert.match(d, /ARG VITE_IG_DM_INBOX_UI_ENABLED=0/);
});
