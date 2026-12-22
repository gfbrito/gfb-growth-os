// @ts-nocheck — teste node:test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TEXTOS_IA, WA_TEXTO_MAX, avisoAprovacao, textoViaModelo, detalheEnvio, mensagemErroIa, motivoSemBotao, pendenteDe, recarregaDepois, rotuloEstado, textoDaSugestao,
  ultimaComEnvio, validarTextoIa,
} from './sugestaoIa.ts';
import { TEXTOS, TIPO_WHATSAPP, mensagemDoServidor, podeDecidirSugestao, sugestoesVisiveis, whatsappIaLigada } from '../automations/sugestoes.ts';

const sug = (o = {}) => ({ id: 's1', estado: 'PENDING', texto: 'Oi!', textoEditado: null, criadaEm: '', revisadaEm: null, envio: null, versao: 'v1', ...o });
const est = (o = {}) => ({ podeSugerir: true, faltando: [], sugestoes: [], ...o });

test('6.8/2: chave desligada por padrão; Dockerfile com ARG e ENV em linhas próprias; vite-env', () => {
  assert.equal(whatsappIaLigada(undefined), false);
  for (const v of ['true', '', null, '0']) assert.equal(whatsappIaLigada(v), false);
  assert.equal(whatsappIaLigada('1'), true);
  const d = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  assert.match(d, /^ARG VITE_AI_WHATSAPP_SUGGEST_ENABLED=0$/m);
  assert.match(d, /^ENV VITE_AI_WHATSAPP_SUGGEST_ENABLED=\$VITE_AI_WHATSAPP_SUGGEST_ENABLED$/m);
  assert.match(readFileSync(new URL('../../vite-env.d.ts', import.meta.url), 'utf8'), /VITE_AI_WHATSAPP_SUGGEST_ENABLED\?: string/);
});

test('6.8/2: só a agência vê o painel; a caixa monta com a chave e o papel; resposta da IA aparece como nossa', () => {
  for (const r of ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'GESTOR']) assert.equal(podeDecidirSugestao(r), true);
  for (const r of ['CLIENT', 'COLLABORATOR', null, undefined]) assert.equal(podeDecidirSugestao(r), false);
  const caixa = readFileSync(new URL('./InboxPanel.tsx', import.meta.url), 'utf8');
  assert.match(caixa, /const iaLigada = whatsappIaLigada\(\) && podeDecidirSugestao\(currentUserRole\);/);
  assert.match(caixa, /\{iaLigada && \(\s*<SugestaoIa /);
  assert.match(caixa, /const isAgent = msg\.sender === 'AGENT' \|\| isIa;/);
  assert.match(caixa, /Resposta da IA aprovada/);
});

test('6.8/2: tela de aprovação esconde a resposta no WhatsApp sem a chave e confirma o envio com texto próprio', () => {
  const l = [{ id: 'a', tipo: TIPO_WHATSAPP }, { id: 'b', tipo: 'LEAD_QUALIFICATION' }];
  assert.deepEqual(sugestoesVisiveis(l, true).map((s) => s.id), ['b']);
  assert.deepEqual(sugestoesVisiveis(l, true, false, true).map((s) => s.id), ['a', 'b']);
  assert.equal(TEXTOS.aprovarWhatsappTitulo, 'Aprovar e enviar no WhatsApp?');
  assert.match(TEXTOS.aprovarWhatsappMensagem, /uma vez só/);
  // motivo do portão vem do servidor, em texto simples
  for (const code of ['DESCADASTRADO', 'SAIR_PENDENTE', 'FORA_DA_JANELA', 'NUMERO_PROTEGIDO']) {
    assert.equal(mensagemDoServidor(409, code, 'motivo do servidor'), 'motivo do servidor');
  }
  const tela = readFileSync(new URL('../automations/SugestoesPanel.tsx', import.meta.url), 'utf8');
  assert.match(tela, /TEXTOS\.aprovarWhatsappTitulo/);
});

test('6.8/2: estados legíveis: pendente, enviando, enviada, não enviada, envio incerto, rejeitada', () => {
  assert.equal(rotuloEstado(sug()), 'Pendente');
  assert.equal(rotuloEstado(sug({ estado: 'APPROVED', envio: { estado: 'enviando', motivo: null } })), 'Enviando');
  assert.equal(rotuloEstado(sug({ estado: 'EDITED', envio: { estado: 'enviada', motivo: null } })), 'Enviada');
  assert.equal(rotuloEstado(sug({ estado: 'APPROVED', envio: { estado: 'falhou', motivo: 'não enviado: descadastrado' } })), 'Não enviada');
  assert.equal(rotuloEstado(sug({ estado: 'APPROVED', envio: { estado: 'incerto', motivo: 'x' } })), 'Envio incerto');
  assert.equal(rotuloEstado(sug({ estado: 'REJECTED' })), 'Rejeitada');
  assert.match(detalheEnvio(sug({ estado: 'APPROVED', envio: { estado: 'incerto', motivo: 'x' } })), /Confira no celular/);
  assert.equal(detalheEnvio(sug({ estado: 'APPROVED', envio: { estado: 'falhou', motivo: 'não enviado: descadastrado' } })), 'Motivo: não enviado: descadastrado');
  assert.equal(detalheEnvio(sug()), null);
});

test('6.8/2: motivo do botão desligado: pendente, envio em curso e o portão com o texto do servidor', () => {
  assert.equal(motivoSemBotao(null), null);
  assert.equal(motivoSemBotao(est()), null);
  assert.match(motivoSemBotao(est({ sugestoes: [sug()] })), /esperando aprovação/);
  assert.match(motivoSemBotao(est({ sugestoes: [sug({ estado: 'APPROVED', envio: { estado: 'enviando', motivo: null } })] })), /sendo enviada/);
  assert.equal(motivoSemBotao(est({ podeSugerir: false, code: 'FORA_DA_JANELA', motivo: 'Passaram 24 h desde a última mensagem do contato.' })), 'Passaram 24 h desde a última mensagem do contato.');
  assert.match(motivoSemBotao(est({ podeSugerir: false })), /não pode sugerir/);
  const e = est({ sugestoes: [sug(), sug({ id: 's0', estado: 'APPROVED', envio: { estado: 'enviada', motivo: null } })] });
  assert.equal(pendenteDe(e).id, 's1');
  assert.equal(ultimaComEnvio(e).id, 's0');
  assert.equal(textoDaSugestao(sug({ textoEditado: 'Olá!' })), 'Olá!');
});

test('6.8/2: edição validada (vazio, linha só, teto) e erros com o texto do servidor', () => {
  assert.match(validarTextoIa('  '), /Escreva/);
  assert.match(validarTextoIa('a\nb'), /linha só/);
  assert.match(validarTextoIa('a'.repeat(WA_TEXTO_MAX + 1)), /1000 caracteres/);
  assert.equal(validarTextoIa('Oi! Tudo bem?'), undefined);
  assert.equal(mensagemErroIa(409, 'DESCADASTRADO', 'O contato pediu para não receber. Nada foi enviado e a sugestão continua pendente.'), 'O contato pediu para não receber. Nada foi enviado e a sugestão continua pendente.');
  assert.match(mensagemErroIa(409, 'NOT_PENDING', ''), /já foi decidida/);
  assert.match(mensagemErroIa(429, 'RATE_LIMIT', 'x'), /Espere um minuto/);
  assert.equal(mensagemErroIa(429, 'LIMITE', 'Esta conversa já teve 5 sugestões.'), 'Esta conversa já teve 5 sugestões.');
  assert.match(mensagemErroIa(0, null, ''), /Sem conexão/);
  assert.equal(recarregaDepois(409, 'FORA_DA_JANELA'), true);
  assert.equal(recarregaDepois(400, 'INVALID_FORMAT'), false);
  assert.equal(TEXTOS_IA.botao, 'Sugerir resposta com IA');
  assert.match(TEXTOS_IA.aviso, /Nada é enviado sem a sua aprovação/);
});

test('6.8/3: fora da janela: "precisa de modelo" em texto, aviso do modelo e aviso depois de aprovar', () => {
  const marcada = sug({ estado: 'APPROVED', envio: { estado: 'precisaModelo', motivo: 'não enviado: fora da janela: precisa de modelo' } });
  assert.equal(rotuloEstado(marcada), 'Precisa de modelo');
  assert.match(detalheEnvio(marcada), /só sai modelo aprovado\. Nada foi enviado/);
  // Marcada não segura o botão (nada está na fila).
  assert.equal(motivoSemBotao(est({ sugestoes: [marcada] })), null);
  assert.equal(textoViaModelo('resposta_ia'), 'Fora da janela de 24 horas: a resposta sai dentro do modelo aprovado resposta_ia.');
  assert.deepEqual(avisoAprovacao({ fila: { estado: 'enviando' } }), { tipo: 'ok', texto: TEXTOS_IA.naFila });
  assert.deepEqual(avisoAprovacao({ fila: { estado: 'enviando', modelo: 'resposta_ia' } }), { tipo: 'ok', texto: `Resposta aprovada e na fila. ${textoViaModelo('resposta_ia')}` });
  // B3 da revisão: sem modelo, a aprovação é recusada (409) e a tela mostra o motivo do servidor; a sugestão continua pendente.
  const semModelo = 'Fora da janela de 24 horas: precisa de modelo aprovado (o modelo resposta_ia não está aprovado). Nada foi enviado e a sugestão continua pendente.';
  assert.equal(mensagemErroIa(409, 'FORA_DA_JANELA', semModelo), semModelo);
  assert.equal(recarregaDepois(409, 'FORA_DA_JANELA'), true);
  assert.deepEqual(avisoAprovacao(null), { tipo: 'ok', texto: TEXTOS_IA.naFila });
  // O painel da conversa e a tela de aprovação usam o mesmo aviso.
  assert.match(readFileSync(new URL('./SugestaoIa.tsx', import.meta.url), 'utf8'), /avisoAprovacao\(r\)/);
  assert.match(readFileSync(new URL('../automations/SugestoesPanel.tsx', import.meta.url), 'utf8'), /avisoAprovacao\(resposta/);
});
