// @ts-nocheck — teste node:test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TEXTOS, TEXTO_MAX, mensagemDaLista, mensagemDoErro, mensagemDoServidor, pedeRecarregar, trocarSugestao, podeDecidirSugestao, rotuloTipo, sugestoesIaLigada,
  textoAtual, validarEdicao, sugestoesVisiveis, comentarioIaLigada, situacaoComentario,
} from './sugestoes.ts';

test('chave: só "1" liga', () => {
  assert.equal(sugestoesIaLigada('1'), true);
  for (const v of ['true', '', undefined, null, '0']) assert.equal(sugestoesIaLigada(v), false);
});

test('papéis: só a agência decide', () => {
  for (const r of ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'GESTOR']) assert.equal(podeDecidirSugestao(r), true);
  for (const r of ['CLIENT', 'COLLABORATOR', null, undefined, '']) assert.equal(podeDecidirSugestao(r), false);
});

test('texto vale a edição, senão o da IA; validação de edição', () => {
  assert.equal(textoAtual({ texto: 'a', textoEditado: null }), 'a');
  assert.equal(textoAtual({ texto: 'a', textoEditado: 'b' }), 'b');
  assert.ok(validarEdicao('   '));
  assert.ok(validarEdicao('x'.repeat(TEXTO_MAX + 1)));
  assert.equal(validarEdicao('Oi'), undefined);
});

test('erros e rótulos', () => {
  assert.match(mensagemDoErro(409, 'NOT_PENDING'), /já foi decidida/);
  assert.match(mensagemDoErro(409, 'CHANGED'), /texto .*mudou/);
  assert.equal(mensagemDoServidor(409, 'NOT_PENDING', 'Esta sugestão já foi rejeitada por Ana em 17/12.'), 'Esta sugestão já foi rejeitada por Ana em 17/12.');
  assert.equal(mensagemDoServidor(409, 'CHANGED', 'O texto mudou.'), 'O texto mudou.');
  assert.match(mensagemDoServidor(404, 'NOT_FOUND', 'x'), /não está mais disponível/);
  assert.equal(pedeRecarregar(409, 'CHANGED'), false);
  assert.equal(pedeRecarregar(409, 'NOT_PENDING'), true);
  assert.equal(pedeRecarregar(404), true);
  assert.equal(pedeRecarregar(500), false);
  assert.match(mensagemDaLista(404), /ainda não estão disponíveis/);
  assert.equal(rotuloTipo('WHATSAPP_REPLY'), 'Resposta no WhatsApp');
  assert.equal(rotuloTipo('X'), 'Sugestão');
});

test('texto do vazio e sem emoji nem travessão nos textos e na tela', () => {
  assert.equal(TEXTOS.vazio, 'Nenhuma sugestão esperando aprovação');
  const tela = readFileSync(new URL('./SugestoesPanel.tsx', import.meta.url), 'utf8');
  const todos = [...Object.values(TEXTOS), tela];
  for (const t of todos) {
    assert.ok(!/[\u2013\u2014]/.test(t), 'travessão');
    assert.ok(!/\p{Extended_Pictographic}/u.test(t), 'emoji');
  }
  assert.ok(!/\bfetch\(/.test(tela));
});

test('Dockerfile: ARG com 1 e ENV em linha própria', () => {
  const d = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  assert.match(d, /^ARG VITE_AI_SUGGESTIONS_REVIEW_ENABLED=1$/m);
  assert.match(d, /^ENV VITE_AI_SUGGESTIONS_REVIEW_ENABLED=\$VITE_AI_SUGGESTIONS_REVIEW_ENABLED$/m);
});

test('trocarSugestao troca só a que mudou, com a versão nova', () => {
  const a = { id: 'a', versao: 'v1', texto: 't', textoEditado: null };
  const b = { id: 'b', versao: 'v1', texto: 't', textoEditado: null };
  const r = trocarSugestao([a, b], { ...a, versao: 'v2', textoEditado: 'novo' });
  assert.equal(r[0].versao, 'v2');
  assert.equal(r[0].textoEditado, 'novo');
  assert.equal(r[1], b);
});

test('tela manda a versão na edição e na aprovação e não diz "por você"', () => {
  const tela = readFileSync(new URL('./SugestoesPanel.tsx', import.meta.url), 'utf8');
  assert.match(tela, /body: \{ texto, versao \}/);
  assert.match(tela, /body: aprovar \? \{ versao: s\.versao \} : \{\}/);
  assert.ok(!/editado por você/i.test(tela));
});

test('chave de nota desligada: sugestão de qualificação sai da lista, da contagem e do vazio; ligada, fica', () => {
  const l = [{ id: 'a', tipo: 'LEAD_QUALIFICATION' }, { id: 'b', tipo: 'CONVERSATION_SUMMARY' }];
  assert.deepEqual(sugestoesVisiveis(l, false).map((s) => s.id), ['b']);
  assert.deepEqual(sugestoesVisiveis([l[0]], false), []);
  assert.deepEqual(sugestoesVisiveis(l, true).map((s) => s.id), ['a', 'b']);
  const tela = readFileSync(new URL('./SugestoesPanel.tsx', import.meta.url), 'utf8');
  assert.match(tela, /setLista\(sugestoesVisiveis\(r\.sugestoes, qualificacaoUiLigada\(\), comentarioIaLigada\(\), whatsappIaLigada\(\)\)\)/);
});

test('6.7: chave da resposta a comentário desligada por padrão; tipo some da lista sem ela', () => {
  assert.equal(comentarioIaLigada(undefined), false);
  assert.equal(comentarioIaLigada('true'), false);
  assert.equal(comentarioIaLigada('1'), true);
  const l = [{ id: 'a', tipo: 'INSTAGRAM_COMMENT_REPLY' }, { id: 'b', tipo: 'LEAD_QUALIFICATION' }, { id: 'c', tipo: 'CONVERSATION_SUMMARY' }];
  assert.deepEqual(sugestoesVisiveis(l, true).map((s) => s.id), ['b', 'c']);
  assert.deepEqual(sugestoesVisiveis(l, true, true).map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(sugestoesVisiveis(l, false, true).map((s) => s.id), ['a', 'c']);
  const d = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  assert.match(d, /^ARG VITE_AI_COMMENT_REPLY_ENABLED=0$/m);
  assert.match(d, /^ENV VITE_AI_COMMENT_REPLY_ENABLED=\$VITE_AI_COMMENT_REPLY_ENABLED$/m);
  assert.match(readFileSync(new URL('../../vite-env.d.ts', import.meta.url), 'utf8'), /VITE_AI_COMMENT_REPLY_ENABLED\?: string/);
});

test('6.7: situação do comentário em texto, erros de publicação com a mensagem do servidor e recarga da lista', () => {
  const c = { id: '1', texto: 'oi', autor: 'ana', apagado: false, oculto: false, jaRespondido: false, respondidoPor: null };
  assert.equal(situacaoComentario(c), 'Sem resposta da página.');
  assert.match(situacaoComentario({ ...c, apagado: true }), /apagado/);
  assert.match(situacaoComentario({ ...c, oculto: true }), /oculto/);
  assert.equal(situacaoComentario({ ...c, jaRespondido: true, respondidoPor: 'meta' }), 'Já respondido pela página (no Instagram).');
  assert.match(situacaoComentario(null), /não existe mais/);
  for (const code of ['ALREADY_ANSWERED', 'META_ERRO', 'ENVIO_INCERTO', 'COMMENT_GONE', 'TOKEN_INVALIDO']) {
    assert.equal(mensagemDoServidor(409, code, 'motivo do servidor'), 'motivo do servidor', code);
  }
  for (const code of ['META_ERRO', 'ENVIO_INCERTO', 'COMMENT_GONE']) assert.equal(pedeRecarregar(409, code), true, code);
  assert.equal(pedeRecarregar(409, 'ALREADY_ANSWERED'), false);
  // Textos sem travessão nem emoji; a tela avisa que aprovar publica.
  for (const t of Object.values(TEXTOS)) assert.ok(!/\u2014|\p{Extended_Pictographic}/u.test(t), t);
  assert.match(TEXTOS.aprovarComentarioMensagem, /publicada no Instagram/);
  const tela = readFileSync(new URL('./SugestoesPanel.tsx', import.meta.url), 'utf8');
  assert.match(tela, /confirmarJaRespondido: true/);
  const acoes = readFileSync(new URL('../organic/ui/CommentActions.tsx', import.meta.url), 'utf8');
  assert.match(acoes, /comentarioIaLigada\(\)/);
  assert.match(acoes, /ctx\.userRole === 'MASTER_AGENCY'/);
});

test('envios sem confirmação: chave desligada por padrão e o que conta como resolvido', async () => {
  const { envioResolverLigado, envioResolvido } = await import('./sugestoes.ts');
  for (const v of ['true', '', undefined, null, '0']) assert.equal(envioResolverLigado(v), false);
  assert.equal(envioResolverLigado('1'), true);
  for (const r of ['enviada', 'reenviada', 'naoEnviada']) assert.equal(envioResolvido(r), true);
  for (const r of ['incerto', 'naoReenviada', 'recusada']) assert.equal(envioResolvido(r), false);
  const painel = readFileSync(new URL('./SugestoesPanel.tsx', import.meta.url), 'utf8');
  assert.match(painel, /pode && envioResolverLigado\(\) && <EnviosSemConfirmacao/);
});
