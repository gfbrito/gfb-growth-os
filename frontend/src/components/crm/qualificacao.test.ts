// @ts-nocheck — teste node:test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACAO_MAX, MOTIVO_MAX, TEXTOS_QUALIFICACAO, edicaoDe, lerQualificacao, mensagemDoErroLote, mensagemDoLote, podeQualificar, qualificacaoUiLigada,
  resumoNaLista, textoDaEdicao, textoDoResumo, textoNota, validarEdicaoQualificacao,
} from './qualificacao.ts';

test('chave: só "1" liga; papéis iguais aos de quem aprova', () => {
  assert.equal(qualificacaoUiLigada('1'), true);
  for (const v of ['true', '', undefined, null, '0']) assert.equal(qualificacaoUiLigada(v), false);
  for (const r of ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'GESTOR']) assert.equal(podeQualificar(r), true);
  for (const r of ['CLIENT', 'COLLABORATOR', null, undefined]) assert.equal(podeQualificar(r), false);
});

test('formatação da nota e do resumo da lista', () => {
  assert.equal(textoNota(4), '4 de 5 (Alta)');
  assert.equal(textoNota(1), '1 de 5 (Muito baixa)');
  const r = resumoNaLista({ nota: 5, motivo: 'm', proximaAcao: 'a', aprovadaEm: '2026-12-18T15:00:00.000Z', editada: false });
  assert.equal(r, 'Nota 5 de 5 (Muito alta), aprovada em 18/12/2026');
});

test('lerQualificacao: aceita só o formato certo; JSON cru nunca é aceito fora dele', () => {
  const ok = lerQualificacao('{"nota":3,"motivo":" Veio do anúncio ","proxima_acao":"Ligar hoje"}');
  assert.deepEqual(ok, { nota: 3, motivo: 'Veio do anúncio', proxima_acao: 'Ligar hoje' });
  assert.deepEqual(lerQualificacao('```json\n{"nota":1,"motivo":"a","proxima_acao":"b"}\n```'), { nota: 1, motivo: 'a', proxima_acao: 'b' });
  for (const ruim of ['', null, 'texto livre', '[]', '{"nota":6,"motivo":"a","proxima_acao":"b"}', '{"nota":2.5,"motivo":"a","proxima_acao":"b"}', '{"nota":"3","motivo":"a","proxima_acao":"b"}', '{"nota":3,"motivo":" ","proxima_acao":"b"}', '{"nota":3,"motivo":"a"}', '{quebrado}']) {
    assert.equal(lerQualificacao(ruim), null, String(ruim));
  }
});

test('validação da edição: nota, motivo e próxima ação com teto', () => {
  const certo = { nota: '4', motivo: 'bom', proximaAcao: 'ligar' };
  assert.deepEqual(validarEdicaoQualificacao(certo), {});
  for (const n of ['0', '6', '', '2.5', 'a']) assert.ok(validarEdicaoQualificacao({ ...certo, nota: n }).nota, n);
  assert.ok(validarEdicaoQualificacao({ ...certo, motivo: '  ' }).motivo);
  assert.ok(validarEdicaoQualificacao({ ...certo, motivo: 'x'.repeat(MOTIVO_MAX + 1) }).motivo);
  assert.equal(validarEdicaoQualificacao({ ...certo, motivo: 'x'.repeat(MOTIVO_MAX) }).motivo, undefined);
  assert.ok(validarEdicaoQualificacao({ ...certo, proximaAcao: '' }).proximaAcao);
  assert.ok(validarEdicaoQualificacao({ ...certo, proximaAcao: 'x'.repeat(ACAO_MAX + 1) }).proximaAcao);
});

test('texto da edição é o JSON que a IA grava, e volta igual', () => {
  const t = textoDaEdicao({ nota: '2', motivo: ' m ', proximaAcao: ' a ' });
  assert.deepEqual(JSON.parse(t), { nota: 2, motivo: 'm', proxima_acao: 'a' });
  assert.deepEqual(edicaoDe(lerQualificacao(t)), { nota: '2', motivo: 'm', proximaAcao: 'a' });
});

test('mensagens do lote e do erro', () => {
  assert.match(mensagemDoLote({ enfileirados: 0, ignorados: 0 }), /Nenhum lead entrou/);
  assert.match(mensagemDoLote({ enfileirados: 1, ignorados: 0 }), /^1 lead entrou/);
  assert.match(mensagemDoLote({ enfileirados: 3, ignorados: 2 }), /3 leads entraram.*2 ficaram de fora/);
  assert.match(mensagemDoErroLote(409, 'DISABLED'), /ainda não está ligada/);
  assert.match(mensagemDoErroLote(403), /Só a agência/);
  assert.equal(mensagemDoErroLote(400, 'LOTE_GRANDE', 'Refine o filtro.'), 'Refine o filtro.');
  assert.match(textoDoResumo({ total: 3, estados: { feito: 2, na_fila: 1 }, concluido: false }), /em andamento: 2 prontos para aprovar, 1 em andamento/);
  assert.match(textoDoResumo({ total: 1, estados: { falhou: 1 }, concluido: true }), /concluído: 1 com falha/);
});

test('textos: sugestão da IA revisada pela agência; sem emoji nem travessão', () => {
  assert.match(TEXTOS_QUALIFICACAO.aviso, /Sugestão da IA, revisada pela agência/);
  const tela = readFileSync(new URL('./QualificacaoLead.tsx', import.meta.url), 'utf8');
  for (const t of [...Object.values(TEXTOS_QUALIFICACAO), tela]) {
    assert.ok(!/[\u2013\u2014]/.test(t), 'travessão');
    assert.ok(!/\p{Extended_Pictographic}/u.test(t), 'emoji');
  }
  assert.ok(!/\bfetch\(/.test(tela));
});

test('a lista mostra pendente só como aguardando, e a ficha só mostra nota aprovada', () => {
  const tela = readFileSync(new URL('./QualificacaoLead.tsx', import.meta.url), 'utf8');
  assert.match(tela, /lead\.qualificacao\) return/);
  assert.match(tela, /qualificacaoPendente\) return <div[^>]*>\{T\.aguardando\}/);
});

test('Dockerfile: ARG com 1 e ENV em linha própria; chave declarada em vite-env.d.ts', () => {
  const d = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  assert.match(d, /^ARG VITE_AI_QUALIFY_UI_ENABLED=1$/m);
  assert.match(d, /^ENV VITE_AI_QUALIFY_UI_ENABLED=\$VITE_AI_QUALIFY_UI_ENABLED$/m);
  assert.match(readFileSync(new URL('../../vite-env.d.ts', import.meta.url), 'utf8'), /VITE_AI_QUALIFY_UI_ENABLED\?: string/);
});
