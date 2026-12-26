// @ts-nocheck — teste node:test (rodar: node --test src/components/automations/posts.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { corpoDoFormulario, formularioDoFluxo, formularioVazio, validarFormulario } from './automacoes.ts';
import { alternarPost, erroDosPosts, escolhaDoFluxo, escolhaNova, midiasParaEnviar, mudarModo, postAntigo, textoPosts } from './posts.ts';
import { lerGrafo, montarGrafo } from './passos.ts';

const fluxo = (midiasGrafo, midias = []) => ({
  nome: 'Guia', resposta: 'Oi', canal: 'instagram', gatilho: { tipo: 'comentario', palavras: ['quero'], midias },
  grafo: { gatilho: { tipo: 'comentario', palavras: ['quero'], ...(midiasGrafo ? { midias: midiasGrafo } : {}) } },
});
const preenchido = { nome: 'A', palavras: 'quero', resposta: 'Oi' };

test('fluxo novo começa em "Só nestes posts" e exige ao menos um', () => {
  const f = formularioVazio();
  assert.deepEqual(f.posts, { modo: 'posts', ids: [], enviar: true });
  assert.match(validarFormulario({ ...preenchido, posts: f.posts }).posts, /pelo menos um post/);
  const marcado = { ...preenchido, posts: alternarPost(f.posts, '111') };
  assert.equal(validarFormulario(marcado).posts, undefined);
  assert.deepEqual(corpoDoFormulario(marcado).midias, ['111']);
});

test('"Em qualquer post" manda lista vazia', () => {
  const posts = mudarModo(alternarPost(escolhaNova(), '111'), 'qualquer');
  assert.deepEqual(corpoDoFormulario({ ...preenchido, posts }).midias, []);
  assert.equal(erroDosPosts(posts), undefined);
});

test('fluxo antigo sem mexer no seletor não manda o campo; mexendo, manda', () => {
  const form = formularioDoFluxo(fluxo(null));
  assert.equal(form.posts.modo, 'qualquer');
  assert.equal('midias' in corpoDoFormulario(form), false);
  assert.deepEqual(corpoDoFormulario({ ...form, posts: mudarModo(form.posts, 'qualquer') }).midias, []);
});

test('fluxo com seleção reenvia a mesma, inclusive "qualquer post" explícito', () => {
  assert.deepEqual(midiasParaEnviar(escolhaDoFluxo(fluxo(['1', '2']))), ['1', '2']);
  assert.deepEqual(midiasParaEnviar(escolhaDoFluxo(fluxo(null, ['3']))), ['3']);
  assert.deepEqual(midiasParaEnviar(escolhaDoFluxo(fluxo([]))), []);
});

test('WhatsApp não tem seleção de posts', () => {
  assert.equal(formularioDoFluxo({ ...fluxo(null), canal: 'whatsapp' }).posts, undefined);
});

test('até 20 posts', () => {
  let e = escolhaNova();
  for (let i = 1; i <= 25; i += 1) e = alternarPost(e, String(i));
  assert.equal(e.ids.length, 20);
  assert.equal(alternarPost(e, '1').ids.length, 19);
});

test('texto do cartão e idade do post', () => {
  assert.deepEqual([0, 1, 3].map(textoPosts), ['Qualquer post', '1 post', '3 posts']);
  const agora = new Date('2026-12-22T12:00:00Z');
  assert.equal(postAntigo('2026-12-14T12:00:00Z', agora), true);
  assert.equal(postAntigo('2026-12-20T12:00:00Z', agora), false);
});

test('editor de passos mantém os posts no grafo; sem seleção, o grafo fica sem o campo', () => {
  const passos = lerGrafo({
    gatilho: { tipo: 'comentario', palavras: ['quero'] }, inicio: 'm',
    nos: [{ id: 'm', tipo: 'mensagem', sideEffect: 'envio', texto: 'Oi' }, { id: 'fim', tipo: 'fim', sideEffect: 'nenhum' }],
    arestas: [{ de: 'm', rotulo: 'proximo', para: 'fim' }],
  }).passos;
  assert.deepEqual(montarGrafo('f', ['quero'], passos, undefined, ['9']).gatilho.midias, ['9']);
  assert.equal('midias' in montarGrafo('f', ['quero'], passos).gatilho, false);
});
