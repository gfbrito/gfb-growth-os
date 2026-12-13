// @ts-nocheck — teste node:test (rodar: cd backend && node --import tsx --test ../frontend/src/components/reports/builder/layoutOps.test.ts (fora do npm test do frontend: import sem extensão))
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inserirBloco, moverBloco, moverPor, redimensionarBloco, duplicarBloco, removerBloco, atualizarBloco,
  layoutPadrao, validarLayout, criarHistorico, registrar, desfazer, refazer, MAX_BLOCOS, layoutVazio, normalizarLayout,
} from './layoutOps.ts';
import { construirCatalogo, catalogoEstatico, agruparCatalogo, filtrarCatalogo, rotuloDoBloco } from './catalog.ts';

const seq = () => { let n = 0; return () => `id${++n}`; };
const L = (...ids) => ({ versao: 1, blocos: ids.map((id) => ({ id, tipo: 'destaques', largura: 4 })) });
const ids = (l) => l.blocos.map((b) => b.id).join(',');

test('inserir na posição, no fim e com índice fora da faixa', () => {
  const g = seq();
  let l = layoutVazio();
  l = inserirBloco(l, { tipo: 'funil', largura: 4 }, 0, g).layout;
  l = inserirBloco(l, { tipo: 'metas', largura: 2 }, 99, g).layout;
  l = inserirBloco(l, { tipo: 'entregas', largura: 9 }, -3, g).layout;
  assert.equal(ids(l), 'id3,id1,id2');
  assert.equal(l.blocos[0].largura, 4); // largura limitada a 4
});

test('inserir respeita o máximo de blocos', () => {
  const l = { versao: 1, blocos: Array.from({ length: MAX_BLOCOS }, (_, i) => ({ id: `x${i}`, tipo: 'funil', largura: 1 })) };
  const r = inserirBloco(l, { tipo: 'funil', largura: 1 }, 0, seq());
  assert.equal(r.id, null);
  assert.equal(r.layout, l);
});

test('mover usa índice de inserção anterior à remoção', () => {
  const l = L('A', 'B', 'C');
  assert.equal(ids(moverBloco(l, 'A', 2)), 'B,A,C');
  assert.equal(ids(moverBloco(l, 'A', 3)), 'B,C,A');
  assert.equal(ids(moverBloco(l, 'C', 0)), 'C,A,B');
  assert.equal(moverBloco(l, 'B', 1), l); // mesma posição: mesmo objeto
  assert.equal(moverBloco(l, 'B', 2), l);
  assert.equal(moverBloco(l, 'Z', 0), l);
});

test('moverPor anda uma posição e para nas pontas', () => {
  const l = L('A', 'B', 'C');
  assert.equal(ids(moverPor(l, 'A', 1)), 'B,A,C');
  assert.equal(ids(moverPor(l, 'C', -1)), 'A,C,B');
  assert.equal(moverPor(l, 'A', -1), l);
  assert.equal(moverPor(l, 'C', 1), l);
});

test('redimensionar, duplicar, remover e atualizar', () => {
  const l = L('A', 'B');
  assert.equal(redimensionarBloco(l, 'A', 2).blocos[0].largura, 2);
  assert.equal(redimensionarBloco(l, 'A', 7).blocos[0].largura, 4);
  assert.equal(redimensionarBloco(l, 'A', 4), l);
  const d = duplicarBloco(l, 'A', () => 'A2');
  assert.equal(ids(d.layout), 'A,A2,B');
  assert.equal(d.id, 'A2');
  assert.equal(ids(removerBloco(l, 'A')), 'B');
  const u = atualizarBloco(l, 'B', { titulo: 'Oi' });
  assert.equal(u.blocos[1].titulo, 'Oi');
  assert.equal('titulo' in atualizarBloco(u, 'B', { titulo: '' }).blocos[1], false);
  assert.equal(atualizarBloco(u, 'B', { titulo: 'Oi' }), u);
  assert.equal(l.blocos.length, 2); // entrada intacta
});

test('duplicar nunca repete id mesmo com gerador repetido', () => {
  const l = L('A', 'B');
  const d = duplicarBloco(l, 'A', () => 'A');
  assert.equal(new Set(d.layout.blocos.map((b) => b.id)).size, 3);
});

test('layout padrão segue a ordem das seções e é válido', () => {
  const l = layoutPadrao(['trafego', 'resumo'], seq());
  assert.deepEqual(l.blocos.map((b) => `${b.tipo}:${b.ref}`), ['nota:geral', 'secao:resumo', 'secao:trafego']);
  assert.deepEqual(validarLayout(l), []);
});

test('validação acusa tipo, ref, largura, texto e id repetido', () => {
  const erros = validarLayout({ versao: 1, blocos: [
    { id: 'a', tipo: 'nada', largura: 4 },
    { id: 'b', tipo: 'grafico', ref: 'x.y', largura: 4 },
    { id: 'c', tipo: 'texto', texto: 'x'.repeat(2001), largura: 5 },
    { id: 'c', tipo: 'metrica', ref: 'trafego.ctr', largura: 1 },
    { id: 'd', tipo: 'titulo', texto: '  ', largura: 4 },
  ] });
  const msgs = erros.map((e) => e.mensagem).join('|');
  assert.match(msgs, /tipo desconhecido/);
  assert.match(msgs, /referência inválida/);
  assert.match(msgs, /largura/);
  assert.match(msgs, /2000/);
  assert.match(msgs, /repetido/);
  assert.match(msgs, /escreva o texto/);
  assert.deepEqual(validarLayout(null).length, 1);
});

test('normalizar aceita null e limpa campos', () => {
  assert.equal(normalizarLayout(null), null);
  assert.deepEqual(normalizarLayout({ versao: 1, blocos: [{ id: 1, tipo: 'funil', largura: '2', ref: '' }] }), { versao: 1, blocos: [{ id: '1', tipo: 'funil', largura: 2 }] });
});

test('histórico: desfazer, refazer e agrupar digitação', () => {
  let h = criarHistorico('a');
  h = registrar(h, 'b');
  h = registrar(h, 'c', 'texto:1');
  h = registrar(h, 'cd', 'texto:1');
  h = registrar(h, 'cde', 'texto:1');
  assert.equal(h.passado.length, 2);
  h = desfazer(h);
  assert.equal(h.presente, 'b');
  h = desfazer(h);
  assert.equal(h.presente, 'a');
  assert.equal(desfazer(h), h);
  h = refazer(h);
  assert.equal(h.presente, 'b');
  h = registrar(h, 'z');
  assert.equal(h.futuro.length, 0);
  assert.equal(registrar(h, h.presente), h);
});

// ---------- catálogo ----------

const payload = (over = {}) => ({
  versao: 1, cliente: { id: 'c', nome: 'C', logo_url: null }, mes: '2026-10', rotulo_mes: 'outubro de 2026',
  periodo: { inicio: '2026-10-01', fim: '2026-10-31' }, parcial: false, emitido_em: '',
  resumo: { metricas: [{ chave: 'invest', rotulo: 'Investido' }], destaques: [] },
  metas: { itens: [] }, vendas: null,
  trafego: { contas: [], tipo_resultado: 'Leads', metricas: [{ chave: 'cpl', rotulo: 'CPL' }], diario: [], campanhas: [], criativos: [], aviso_reprocessamento: null },
  funil: null, instagram: { contas: [{ id: 'ig1', username: 'loja', boletim: null, seguidores_diario: [] }] },
  linha_do_tempo: [], entregas: [], secoes_visiveis: [], notas: {}, pode_editar: true, layout: null, ...over,
});

test('catálogo com payload oferece só o que existe', () => {
  const c = construirCatalogo(payload());
  const refs = c.map((i) => i.chave);
  assert.ok(refs.includes('metrica:resumo.invest'));
  assert.ok(refs.includes('metrica:trafego.cpl'));
  assert.ok(refs.includes('instagram:ig1'));
  assert.ok(!refs.some((r) => r.includes('vendas')));
  assert.ok(!refs.includes('funil:'));
  assert.ok(!refs.includes('destaques:'));
  // nenhum item repetido
  assert.equal(new Set(refs).size, refs.length);
});

test('catálogo com incluirSemDados marca o que falta', () => {
  const c = construirCatalogo(payload(), { incluirSemDados: true });
  const v = c.find((i) => i.chave === 'secao:vendas');
  assert.equal(v.semDados, true);
  assert.equal(c.find((i) => i.chave === 'metrica:resumo.invest').semDados, undefined);
  // agrupamento segue a ordem dos grupos
  assert.deepEqual(agruparCatalogo(c).map((g) => g.grupo).slice(0, 3), ['Resumo', 'Metas', 'Vendas']);
});

test('catálogo estático é completo, válido e filtrável', () => {
  const c = catalogoEstatico();
  assert.equal(agruparCatalogo(c).length, 8);
  let l = layoutVazio();
  for (const it of c) l = inserirBloco(l, it.bloco, l.blocos.length, seq()).layout;
  assert.deepEqual(validarLayout(l), []);
  assert.ok(filtrarCatalogo(c, 'TRAFEGO').length > 0);
  assert.equal(rotuloDoBloco({ tipo: 'metrica', ref: 'trafego.ctr' }), 'CTR');
  assert.equal(rotuloDoBloco({ tipo: 'instagram', ref: 'ig1' }, payload()), 'Instagram @loja');
});

// ---------- arrastar e soltar ----------
import { calcularAlvo, larguraPorArraste } from './dnd.ts';

test('alvo de soltura em grade e em uma coluna', () => {
  const R = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b });
  const bl = [
    { id: 'A', rect: R(0, 0, 100, 50) }, { id: 'B', rect: R(110, 0, 210, 50) },
    { id: 'C', rect: R(0, 60, 100, 110) },
  ];
  assert.deepEqual(calcularAlvo([], 5, 5, false), { index: 0, alvoId: null, lado: 'antes' });
  assert.deepEqual(calcularAlvo(bl, 10, 10, false), { index: 0, alvoId: 'A', lado: 'antes' });
  assert.deepEqual(calcularAlvo(bl, 90, 10, false), { index: 1, alvoId: 'A', lado: 'depois' });
  assert.deepEqual(calcularAlvo(bl, 300, 80, false), { index: 3, alvoId: 'C', lado: 'depois' }); // à direita do último
  assert.deepEqual(calcularAlvo(bl, 150, 500, false), { index: 3, alvoId: 'C', lado: 'depois' }); // abaixo de tudo
  assert.deepEqual(calcularAlvo(bl, 90, 10, true), { index: 0, alvoId: 'A', lado: 'antes' }); // uma coluna: metade vertical
  assert.deepEqual(calcularAlvo(bl, 90, 40, true), { index: 1, alvoId: 'A', lado: 'depois' });
});

test('largura por arraste arredonda e limita', () => {
  assert.equal(larguraPorArraste(2, 0, 100), 2);
  assert.equal(larguraPorArraste(2, 140, 100), 3);
  assert.equal(larguraPorArraste(2, -400, 100), 1);
  assert.equal(larguraPorArraste(3, 900, 100), 4);
  assert.equal(larguraPorArraste(3, 900, 0), 3);
});
