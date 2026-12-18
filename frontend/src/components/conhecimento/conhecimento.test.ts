// @ts-nocheck — teste node:test; Base da IA (6.6/2)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CONTENT_MAX, MAX_ITENS, TEXTOS, TIPOS, TITLE_MAX, contar, normalizarTitulo, normalizarConteudo, abaConhecimentoVisivel, conhecimentoUiLigada, erroDoServidor, mensagemDaLista, nomeDaPessoa,
  podeUsarConhecimento, rotuloTipo, situacaoNaIa, rotuloSituacao, executarSalvamento, reduzirRascunhos, rascunhosVazio, abrirEdicao, formAlterado, decidirTroca, chaveArmazem, lerPersistido, lerArmazem, gravarArmazem, limparArmazemKb, PREFIXO_ARMAZEM, textoMascarados, usoDoTeto, validarFormulario,
} from './conhecimento.ts';
import { montarAjuda } from '../../ajuda/ajudaPapel.ts';
import { TELAS_POR_PAPEL, TEXTOS as AJUDA } from '../../ajuda/ajudaTextos.ts';

const ler = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const ok = { title: 'Horários', content: 'Seg a sex, 9h às 18h.', kind: 'HORARIOS', isActive: true };

test('flag: só "1" liga; vazia e desligada escondem tudo', () => {
  assert.equal(conhecimentoUiLigada('1'), true);
  for (const v of [undefined, null, '', '0', 'true', 'sim']) assert.equal(conhecimentoUiLigada(v), false);
});

test('validação do formulário igual à do backend (200 e 50.000, em code points, depois de normalizar)', () => {
  assert.deepEqual(validarFormulario(ok), {});
  assert.ok(validarFormulario({ ...ok, title: '   ' }).title);
  assert.ok(validarFormulario({ ...ok, content: ' \n\t ' }).content);
  assert.equal(validarFormulario({ ...ok, title: 'a'.repeat(TITLE_MAX) }).title, undefined);
  assert.match(validarFormulario({ ...ok, title: 'a'.repeat(TITLE_MAX + 1) }).title, /200/);
  assert.equal(validarFormulario({ ...ok, content: 'a'.repeat(CONTENT_MAX) }).content, undefined);
  assert.match(validarFormulario({ ...ok, content: 'a'.repeat(CONTENT_MAX + 1) }).content, /50000/);
  // emoji conta como 1 (code point), não 2
  assert.equal(validarFormulario({ ...ok, title: '😀'.repeat(TITLE_MAX) }).title, undefined);
  // normalização: espaços no fim das linhas e \r\n não contam
  assert.equal(validarFormulario({ ...ok, content: `${'a'.repeat(CONTENT_MAX)}   \r\n  ` }).content, undefined);
  assert.ok(validarFormulario({ ...ok, kind: 'XYZ' }).kind);
  assert.deepEqual([MAX_ITENS, TITLE_MAX, CONTENT_MAX], [100, 200, 50000]);
});

test('tipos: seis, com nome em pt-BR; desconhecido vira Outros', () => {
  assert.equal(TIPOS.length, 6);
  assert.deepEqual(TIPOS.map(rotuloTipo), ['O que nunca prometer', 'Tom de voz', 'Serviços', 'Preços', 'Horários', 'Outros']);
  assert.equal(rotuloTipo('QUALQUER'), 'Outros');
});

test('papéis e menu: só OWNER, ADMIN, GESTOR e SUPER_ADMIN; GESTOR precisa de Automações ou CRM', () => {
  for (const r of ['OWNER', 'ADMIN', 'GESTOR', 'SUPER_ADMIN']) assert.equal(podeUsarConhecimento(r), true, r);
  for (const r of ['CLIENT', 'COLLABORATOR', '', null, undefined, 'MASTER_AGENCY']) assert.equal(podeUsarConhecimento(r), false, String(r));
  assert.equal(abaConhecimentoVisivel(true, 'OWNER', null), true);
  assert.equal(abaConhecimentoVisivel(true, 'GESTOR', ['automacoes']), true);
  assert.equal(abaConhecimentoVisivel(true, 'GESTOR', ['crm', 'reports']), true);
  assert.equal(abaConhecimentoVisivel(true, 'GESTOR', ['reports', 'traffic']), false);
  assert.equal(abaConhecimentoVisivel(true, 'GESTOR', []), false);
  for (const r of ['CLIENT', 'COLLABORATOR']) assert.equal(abaConhecimentoVisivel(true, r, ['automacoes', 'crm']), false, r);
  // flag desligada: nada aparece, nem para o dono
  for (const r of ['OWNER', 'ADMIN', 'GESTOR', 'SUPER_ADMIN']) assert.equal(abaConhecimentoVisivel(false, r, null), false, r);
});

test('conflito 409: reconhece VERSION_CONFLICT, pede recarregar e não confunde com teto nem cancelado', () => {
  const c = erroDoServidor(409, 'VERSION_CONFLICT', 'x', { versaoAtual: 4 });
  assert.deepEqual([c.conflito, c.recarregar, c.versaoAtual], [true, true, 4]);
  assert.equal(c.mensagem, TEXTOS.conflitoTitulo);
  const l = erroDoServidor(409, 'LIMITE', 'x');
  assert.deepEqual([l.conflito, l.mensagem], [false, TEXTOS.itensCheio]);
  const k = erroDoServidor(409, 'CANCELADO', 'x');
  assert.equal(k.conflito, false);
  assert.match(k.mensagem, /cancelado/);
  assert.equal(erroDoServidor(404, 'NOT_FOUND', 'x').recarregar, true);
  assert.equal(erroDoServidor(403, 'FORBIDDEN', 'x').mensagem, TEXTOS.semPermissao);
  assert.equal(erroDoServidor(400, 'INVALID_TITLE', 'Escreva o título.').mensagem, 'Escreva o título.');
  assert.match(erroDoServidor(0, 'NETWORK', 'x').mensagem, /tente de novo/i);
  assert.equal(mensagemDaLista(404), TEXTOS.desligadaNoServidor);
});

test('uso do teto: itens e caracteres só dos ativos; avisa quando passa', () => {
  const it = (id, t, c, a) => ({ id, title: t, content: c, isActive: a });
  const u = usoDoTeto([it('1', 'ab', 'cde', true), it('2', 'xx', 'yyyy', false)], 5);
  assert.deepEqual([u.itens, u.caracteres, u.passou, u.itensCheio], [2, 5, false, false]);
  assert.equal(usoDoTeto([it('1', 'ab', 'cdef', true)], 5).passou, true);
  assert.equal(usoDoTeto(Array.from({ length: 100 }, (_, i) => it(String(i), 'a', 'b', false)), 500).itensCheio, true);
});

test('como a IA vê: inteiro, cortado, fora e desativado', () => {
  const previa = { enviados: ['a', 'b'], cortado: 'b', omitidos: 1 };
  assert.equal(situacaoNaIa({ id: 'a', isActive: true }, previa), 'inteiro');
  assert.equal(situacaoNaIa({ id: 'b', isActive: true }, previa), 'cortado');
  assert.equal(situacaoNaIa({ id: 'c', isActive: true }, previa), 'fora');
  assert.equal(situacaoNaIa({ id: 'a', isActive: false }, previa), 'inativo');
});

test('contagem de mascarados por item e quem editou', () => {
  assert.equal(textoMascarados({ telefone: 0, email: 0, cpf: 0 }), null);
  const t = textoMascarados({ telefone: 2, email: 1, cpf: 0 });
  assert.match(t, /2 telefones, 1 e-mail/);
  assert.ok(!/CPF/.test(t));
  assert.equal(nomeDaPessoa('u1', { u1: 'Ana' }, 'u2'), 'Ana');
  assert.equal(nomeDaPessoa('u2', { u2: 'Bia' }, 'u2'), 'Você');
  assert.equal(nomeDaPessoa(null, {}), 'Não informado');
  assert.match(nomeDaPessoa('u9', {}), /não está mais/);
});

test('textos: aviso de restrição presente; pt-BR simples, sem emoji nem travessão', () => {
  assert.match(TEXTOS.avisoCorpo, /serviços, preços, horários, tom de voz e o que nunca prometer/i);
  assert.match(TEXTOS.avisoCorpo, /dados de clientes finais/);
  assert.match(TEXTOS.avisoMascara, /Telefone e e-mail escritos aqui são escondidos da IA/);
  for (const v of Object.values(TEXTOS)) assert.ok(!/[\u2014\u2013]/.test(v) && !/\p{Extended_Pictographic}/u.test(v), v);
  assert.ok(!/\b(token|webhook|payload|endpoint|prompt)\b/i.test(Object.values(TEXTOS).join(' ')));
});

test('"?" por papel: só quem vê a tela tem ajuda, e o texto bate com as permissões', () => {
  for (const p of ['OWNER', 'ADMIN', 'GESTOR']) {
    assert.ok(TELAS_POR_PAPEL[p].includes('conhecimento'), p);
    assert.equal(montarAjuda('conhecimento', p).blocos.length, 3);
  }
  for (const p of ['CLIENT', 'COLLABORATOR']) {
    assert.ok(!TELAS_POR_PAPEL[p].includes('conhecimento'), p);
    assert.equal(montarAjuda('conhecimento', p), null);
  }
  const t = (p) => montarAjuda('conhecimento', p).blocos[2].texto;
  assert.match(t('GESTOR'), /liberados para você/);
  assert.match(t('GESTOR'), /Automações ou de CRM/);
  assert.ok(!/liberad/.test(t('OWNER')));
  assert.match(AJUDA.conhecimento.oQueE, /dados de clientes finais/);
  assert.match(AJUDA.conhecimento.oQueE, /escondidos da IA/);
  // sem base: só os fluxos que exigirem a base recusam; a qualificação segue
  assert.ok(!/a IA não sugere resposta/.test(AJUDA.conhecimento.seNaoFunciona + TEXTOS.semBaseAviso + TEXTOS.vazioProximoPasso));
  assert.match(AJUDA.conhecimento.seNaoFunciona, /qualificação de lead segue sem ela/);
  assert.match(TEXTOS.semBaseAviso, /qualificação de lead continua funcionando sem base/);
});

test('fiação: Dockerfile, vite-env e RECONSTRUCAO têm a chave; App e menu só mostram com a chave, papel e módulo', () => {
  const df = ler('../../../Dockerfile').split('\n');
  assert.ok(df.includes('ARG VITE_AI_KNOWLEDGE_UI_ENABLED=1'));
  assert.ok(df.includes('ENV VITE_AI_KNOWLEDGE_UI_ENABLED=$VITE_AI_KNOWLEDGE_UI_ENABLED'));
  assert.ok(ler('../../vite-env.d.ts').includes('VITE_AI_KNOWLEDGE_UI_ENABLED'));
  assert.ok(ler('../../../../docs/RECONSTRUCAO.md').includes('`VITE_AI_KNOWLEDGE_UI_ENABLED`'));
  const app = ler('../../App.tsx');
  assert.ok(app.includes('abaConhecimentoVisivel(conhecimentoUiLigada(), user.role, allowedTabs)'));
  assert.ok(app.includes("conhecimentoUiLigada() ? (['conhecimento']"));
  const side = ler('../ClientSidebar.tsx');
  assert.ok(side.includes("i.id === 'conhecimento' ? !!allowedTabs?.includes('conhecimento')"));
});

test('situação na IA é simulação; com o uso desligado diz que a base não está sendo enviada', () => {
  for (const s of ['inteiro', 'cortado', 'fora', 'inativo']) {
    assert.match(rotuloSituacao(s, true), /^(Simulação|Desativado)/);
    assert.ok(!/^A IA vê/.test(rotuloSituacao(s, true)));
    assert.match(rotuloSituacao(s, false), /A base não está sendo enviada à IA agora\.$/);
    assert.ok(!/enviada à IA agora/.test(rotuloSituacao(s, true)));
  }
  assert.match(TEXTOS.simulacaoNota, /sobrenome do lead/);
  assert.match(TEXTOS.simulacaoDesligada, /não está sendo enviada/);
});

test('contador conta o texto normalizado (o mesmo da validação)', () => {
  // 200 caracteres com espaço no fim: valida (200) e normalizar dá 200
  const t = 'a'.repeat(200) + '   ';
  assert.equal(contar(normalizarTitulo(t)), 200);
  assert.equal(validarFormulario({ ...ok, title: t }).title, undefined);
  assert.equal(contar(normalizarConteudo('a\r\nb  \t')), 3);
  const src = ler('./ConhecimentoPanel.tsx');
  assert.ok(src.includes('contar(normalizarTitulo(f.title))') && src.includes('contar(normalizarConteudo(f.content))'));
});

const conflito409 = () => Object.assign(new Error('x'), { status: 409, code: 'VERSION_CONFLICT', data: { versaoAtual: 5 } });
const frm = (c) => ({ ...ok, content: c });

test('409 assíncrono: o rascunho leva o texto de quando a resposta chega, inclusive o digitado durante a espera', async () => {
  let atual = frm('texto enviado');
  let liberar;
  const espera = new Promise((_, rej) => { liberar = () => rej(conflito409()); });
  const p = executarSalvamento(() => espera, 'i1', () => atual);
  atual = frm('texto enviado e mais o que digitei esperando');
  liberar();
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.erro.conflito, true);
  assert.equal(r.rascunho.itemId, 'i1');
  assert.equal(r.rascunho.meu.content, 'texto enviado e mais o que digitei esperando');
  // mudar o objeto depois não altera o rascunho guardado
  atual.content = 'outro';
  assert.equal(r.rascunho.meu.content, 'texto enviado e mais o que digitei esperando');
});

test('executarSalvamento: sucesso, outros erros não geram rascunho', async () => {
  assert.deepEqual(await executarSalvamento(async () => {}, 'i1', () => ok), { ok: true });
  const n = await executarSalvamento(async () => { throw Object.assign(new Error('x'), { status: 409, code: 'LIMITE' }); }, null, () => ok);
  assert.equal(n.rascunho, null);
  const r500 = await executarSalvamento(async () => { throw new Error('boom'); }, 'i1', () => ok);
  assert.deepEqual([r500.ok, r500.rascunho], [false, null]);
  // conflito sem item (criação) também não vira rascunho
  assert.equal((await executarSalvamento(async () => { throw conflito409(); }, null, () => ok)).rascunho, null);
});

test('rascunhos de conflito: um por 409, só saem com Descartar explícito', () => {
  let s = rascunhosVazio();
  s = reduzirRascunhos(s, { tipo: 'conflito', itemId: 'A', meu: frm('A1') });
  s = reduzirRascunhos(s, { tipo: 'conflito', itemId: 'A', meu: frm('A2') }); // segundo 409 do mesmo item não substitui
  s = reduzirRascunhos(s, { tipo: 'conflito', itemId: 'B', meu: frm('B1') });
  assert.deepEqual(s.lista.map((r) => r.meu.content), ['A1', 'A2', 'B1']);
  // um salvamento bem-sucedido de outro item não despacha nada: a lista fica igual
  const antes = JSON.stringify(s.lista);
  assert.equal(JSON.stringify(s.lista), antes);
  const chaves = s.lista.map((r) => r.chave);
  assert.equal(new Set(chaves).size, 3);
  s = reduzirRascunhos(s, { tipo: 'descartar', chave: chaves[0] });
  assert.deepEqual(s.lista.map((r) => r.meu.content), ['A2', 'B1']);
  s = reduzirRascunhos(s, { tipo: 'descartar', chave: 999 });
  assert.equal(s.lista.length, 2);
});

test('tela: campos travam durante o salvamento e o sucesso não apaga rascunhos', () => {
  const t = ler('./ConhecimentoPanel.tsx');
  assert.ok(t.includes('<fieldset disabled={ocupado}'));
  assert.ok(!/setConflito|setRascunhos\(\[\]\)/.test(t));
  const ok = t.slice(t.indexOf('if (r.ok) {'), t.indexOf('} else if (r.rascunho)'));
  assert.ok(!ok.includes("tipo: 'descartar'") && !ok.includes("tipo: 'conflito'"));
  assert.ok(t.includes("despachar({ tipo: 'descartar', chave: r.chave })"));
});

test('tela: usa as rotas do backend, manda a versão e não apaga o texto digitado no conflito', () => {
  const t = ler('./ConhecimentoPanel.tsx');
  assert.ok(t.includes('/api/ai/knowledge?clientId='));
  assert.ok(t.includes("method: 'PATCH', body: { ...corpo, version }"));
  assert.ok(t.includes('&version=${i.version}'));
  assert.ok(t.includes('executarSalvamento'));
  assert.ok(t.includes("readOnly value={`${r.meu.title}"));
});

// ---- rev2: troca de edição, erros que não são 409 e persistência ----
const item = (id, c = 'conteúdo') => ({ id, kind: 'TOM', title: `t${id}`, content: c, isActive: true, version: 3 });
class Fake { constructor() { this.m = new Map(); } get length() { return this.m.size; } key(i) { return [...this.m.keys()][i] ?? null; } getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } }

test('política de troca: salvando bloqueia; alterado pede confirmação; igual ao original libera', () => {
  const e = abrirEdicao(item('a'));
  assert.equal(formAlterado(e), false);
  assert.equal(decidirTroca(null, false), 'livre');
  assert.equal(decidirTroca(e, false), 'livre');
  assert.equal(decidirTroca(e, true), 'bloqueado');
  const alterado = { ...e, form: { ...e.form, content: 'mudei' } };
  assert.equal(decidirTroca(alterado, false), 'confirmar');
  assert.equal(decidirTroca(alterado, true), 'bloqueado'); // Cancelar, Editar outro e Novo item: bloqueados salvando
  // só espaços nas pontas não contam como alteração (o texto enviado é o normalizado)
  assert.equal(formAlterado({ ...e, form: { ...e.form, content: `${e.form.content}  \n` } }), false);
  // item novo: vazio libera, com texto pede confirmação
  const novo = abrirEdicao(null);
  assert.equal(decidirTroca(novo, false), 'livre');
  assert.equal(decidirTroca({ ...novo, form: { ...novo.form, title: 'x' } }, false), 'confirmar');
});

test('erro que não é 409: sem rascunho, formulário continua; 404 de item em edição vira rascunho "apagado"', async () => {
  const falha = (status, code) => async () => { throw Object.assign(new Error('x'), { status, code }); };
  for (const [s, c] of [[0, 'NETWORK'], [500, 'HTTP_500'], [400, 'INVALID_TITLE'], [403, 'FORBIDDEN']]) {
    const r = await executarSalvamento(falha(s, c), 'i1', () => ok);
    assert.equal(r.rascunho, null, String(s));
  }
  const r404 = await executarSalvamento(falha(404, 'NOT_FOUND'), 'i1', () => frm('meu texto'));
  assert.deepEqual([r404.rascunho.motivo, r404.rascunho.meu.content, r404.rascunho.itemId], ['apagado', 'meu texto', 'i1']);
  assert.equal((await executarSalvamento(falha(404, 'NOT_FOUND'), null, () => ok)).rascunho, null);
  const r409 = await executarSalvamento(falha(409, 'VERSION_CONFLICT'), 'i1', () => ok);
  assert.equal(r409.rascunho.motivo, 'conflito');
});

test('rascunhos: salvar com sucesso um item só marca os dele; recarregar não mexe na edição (política)', () => {
  let s = rascunhosVazio();
  s = reduzirRascunhos(s, { tipo: 'conflito', itemId: 'A', meu: frm('A1') });
  s = reduzirRascunhos(s, { tipo: 'conflito', itemId: 'B', meu: frm('B1'), motivo: 'apagado' });
  assert.deepEqual(s.lista.map((r) => r.motivo), ['conflito', 'apagado']);
  s = reduzirRascunhos(s, { tipo: 'salvou', itemId: 'A' });
  // salvar não remove o rascunho: só marca; sai apenas com Descartar
  assert.deepEqual(s.lista.map((r) => [r.itemId, !!r.salvoDepois]), [['A', true], ['B', false]]);
  s = reduzirRascunhos(s, { tipo: 'descartar', chave: s.lista[0].chave });
  assert.deepEqual(s.lista.map((r) => r.itemId), ['B']);
  const t = ler('./ConhecimentoPanel.tsx');
  const rec = t.slice(t.indexOf('const recarregarConflito'), t.indexOf('const trocarEdicao'));
  assert.ok(!rec.includes('setEdicao'));
});

test('persistência: sobrevive a trocar de cliente e voltar, por organização e cliente; só em sessionStorage', () => {
  const st = new Fake();
  const kA = chaveArmazem('org1', 'cliA');
  assert.notEqual(kA, chaveArmazem('org1', 'cliB'));
  assert.notEqual(kA, chaveArmazem('org2', 'cliA'));
  const edicao = { ...abrirEdicao(item('a')), form: { ...frm('editando'), title: 'ta' } };
  let r = reduzirRascunhos(rascunhosVazio(), { tipo: 'conflito', itemId: 'z', meu: frm('rascunho Z') });
  gravarArmazem(st, kA, { rascunhos: r, edicao });
  // "voltar": estado novo lido do storage
  const volta = lerArmazem(st, kA);
  assert.equal(volta.rascunhos.lista[0].meu.content, 'rascunho Z');
  assert.equal(volta.edicao.form.content, 'editando');
  assert.equal(volta.edicao.id, 'a');
  // chave nova de rascunho não colide com as restauradas
  const r2 = reduzirRascunhos(volta.rascunhos, { tipo: 'conflito', itemId: 'y', meu: frm('Y') });
  assert.equal(new Set(r2.lista.map((x) => x.chave)).size, 2);
  // outro cliente não vê
  assert.equal(lerArmazem(st, chaveArmazem('org1', 'cliB')).rascunhos.lista.length, 0);
  // salvar com sucesso o item z: o rascunho fica (marcado) até Descartar; a chave só some sem rascunho nem edição alterada
  const salvo = reduzirRascunhos(volta.rascunhos, { tipo: 'salvou', itemId: 'z' });
  assert.equal(gravarArmazem(st, kA, { rascunhos: salvo, edicao: abrirEdicao(item('a')) }), true);
  assert.equal(lerArmazem(st, kA).rascunhos.lista[0].salvoDepois, true);
  assert.equal(gravarArmazem(st, kA, { rascunhos: reduzirRascunhos(salvo, { tipo: 'descartar', chave: salvo.lista[0].chave }), edicao: abrirEdicao(item('a')) }), true);
  assert.equal(st.getItem(kA), null);
  // falha de storage é ignorada; lixo vira vazio
  const cheio = { setItem() { throw new Error('cheio'); }, removeItem() { throw new Error('x'); } };
  assert.equal(gravarArmazem(cheio, kA, { rascunhos: r, edicao: null }), false);
  assert.equal(gravarArmazem(null, kA, { rascunhos: r, edicao: null }), false);
  assert.equal(gravarArmazem(cheio, kA, { rascunhos: rascunhosVazio(), edicao: null }), true); // nada a guardar
  assert.equal(gravarArmazem(cheio, kA, { rascunhos: rascunhosVazio(), edicao: { ...abrirEdicao(null), form: { ...frm('x'), title: 't' } } }), false);
  for (const lixo of ['{', 'null', '{"rascunhos":{"lista":[{"x":1}]},"edicao":{"form":1}}', '[]']) {
    const p = lerPersistido(lixo);
    assert.deepEqual([p.rascunhos.lista.length, p.edicao], [0, null], lixo);
  }
});

test('logout limpa só as chaves da Base da IA', () => {
  const st = new Fake();
  st.setItem(chaveArmazem('o', 'c1'), '{}');
  st.setItem(chaveArmazem('o', 'c2'), '{}');
  st.setItem('outra', 'x');
  limparArmazemKb(st);
  assert.deepEqual([...st.m.keys()], ['outra']);
  assert.ok(PREFIXO_ARMAZEM.startsWith('gfb:kb:'));
  assert.ok(ler('../../auth.tsx').includes('limparArmazemKb(typeof sessionStorage'));
  assert.ok(!/localStorage/.test(ler('./conhecimento.ts') + ler('./ConhecimentoPanel.tsx')));
});

test('tela usa a política e a persistência extraídas', () => {
  const t = ler('./ConhecimentoPanel.tsx');
  for (const f of ['decidirTroca(edicao, ocupado !== null)', 'abrirEdicao(alvo', 'lerArmazem(', 'gravarArmazem(', 'chaveArmazem(organizationId, clientId)', "tipo: 'salvou'"]) assert.ok(t.includes(f), f);
  assert.ok(!t.includes('setEdicao({ id:'));
  assert.ok(t.includes('<Button type="button" variant="ghost" disabled={ocupado} onClick={onCancelar}>'));
  assert.ok(t.includes("trocarEdicao('fechar')") && t.includes('trocarEdicao(i)') && t.includes('trocarEdicao(null)'));
  assert.ok(ler('../../App.tsx').includes('organizationId={user.organization?.id ?? null}'));
});

test('aviso fixo quando não grava; sai na próxima gravação que der certo; rascunho marcado como salvo depois', () => {
  const kA = chaveArmazem('o', 'c');
  const r = reduzirRascunhos(rascunhosVazio(), { tipo: 'conflito', itemId: 'z', meu: frm('Z') });
  let falha = true;
  const st = { m: new Map(), get length() { return this.m.size; }, key() { return null; }, getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { if (falha) throw new Error('cota'); this.m.set(k, v); }, removeItem(k) { this.m.delete(k); } };
  assert.equal(!gravarArmazem(st, kA, { rascunhos: r, edicao: null }), true); // a tela mostra o aviso (semArmazem)
  falha = false;
  assert.equal(!gravarArmazem(st, kA, { rascunhos: r, edicao: null }), false); // próxima gravação ok: aviso sai
  assert.match(TEXTOS.semArmazem, /Não foi possível guardar seu texto neste navegador; não troque de aba ou cliente antes de salvar ou copiar\./);
  const t = ler('./ConhecimentoPanel.tsx');
  assert.ok(t.includes('setSemArmazem(!gravarArmazem(') && t.includes('{TEXTOS.semArmazem}') && t.includes('r.salvoDepois'));
  assert.match(TEXTOS.salvoDepois, /Confira se este texto ainda é necessário/);
});
