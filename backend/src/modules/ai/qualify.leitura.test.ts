import { test } from "node:test";
import assert from "node:assert/strict";
import { montarQualificacoes, podeVerQualificacao } from "./qualify.leitura.js";
import { validarQualificacaoEditada, qualifyUiEnabled, MOTIVO_MAX, ACAO_MAX } from "./qualify.js";

const J = (nota: unknown, motivo = "Veio de anúncio", acao = "Ligar hoje") => JSON.stringify({ nota, motivo, proxima_acao: acao });
const d = (s: string) => new Date(s);
const linha = (o: Partial<Parameters<typeof montarQualificacoes>[0][number]>) =>
  ({ leadId: "l1", status: "APPROVED", output: J(4), editedOutput: null, reviewedAt: d("2026-12-10T12:00:00Z"), createdAt: d("2026-12-09T12:00:00Z"), ...o });

test("chave de UI: só '1' liga", () => {
  assert.equal(qualifyUiEnabled({ AI_LEAD_QUALIFY_UI_ENABLED: "1" } as never), true);
  for (const v of [undefined, "", "0", "true"]) assert.equal(qualifyUiEnabled({ AI_LEAD_QUALIFY_UI_ENABLED: v } as never), false);
});

test("papéis que veem a nota: os que aprovam", () => {
  for (const r of ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"]) assert.equal(podeVerQualificacao(r), true);
  for (const r of ["CLIENT", "COLLABORATOR", undefined, null]) assert.equal(podeVerQualificacao(r), false);
});

test("só aprovada vira dado; pendente e rejeitada nunca", () => {
  const m = montarQualificacoes([linha({ status: "PENDING", output: J(5), reviewedAt: null }), linha({ leadId: "l2", status: "REJECTED" })], ["l1", "l2", "l3"]);
  assert.deepEqual(m.get("l1"), { aprovada: null, aguardandoAprovacao: true });
  assert.deepEqual(m.get("l2"), { aprovada: null, aguardandoAprovacao: false });
  assert.deepEqual(m.get("l3"), { aprovada: null, aguardandoAprovacao: false });
});

test("aprovada com edição vale o texto editado; a mais recente vence; pendente ao lado não apaga a aprovada", () => {
  const velha = linha({ output: J(2), reviewedAt: d("2026-12-01T00:00:00Z") });
  const nova = linha({ status: "EDITED", editedOutput: J(5, "Editado", "Visita"), reviewedAt: d("2026-12-15T00:00:00Z") });
  const pend = linha({ status: "PENDING", reviewedAt: null });
  const q = montarQualificacoes([pend, velha, nova], ["l1"]).get("l1")!;
  assert.equal(q.aguardandoAprovacao, true);
  assert.deepEqual(q.aprovada, { nota: 5, motivo: "Editado", proximaAcao: "Visita", aprovadaEm: "2026-12-15T00:00:00.000Z", editada: true });
});

test("texto aprovado fora do formato é ignorado, nunca mostrado cru", () => {
  const m = montarQualificacoes([linha({ output: "texto solto" }), linha({ leadId: "x", output: J(9) })], ["l1", "x"]);
  assert.equal(m.get("l1")!.aprovada, null);
  assert.equal(m.get("x")!.aprovada, null);
});

test("edição: valida o formato e devolve o JSON normalizado; não corta em silêncio", () => {
  const ok = validarQualificacaoEditada(` {"nota":3,"motivo":" m ","proxima_acao":" a "} `);
  assert.ok(ok.ok && ok.json === J(3, "m", "a"));
  const ruins: Array<[string, RegExp]> = [
    ["oi", /nota, motivo e próxima ação/],
    [J(0), /1 a 5/], [J(6), /1 a 5/], [J(2.5), /1 a 5/], [J("3"), /1 a 5/],
    [J(3, " "), /motivo/], [J(3, "x".repeat(MOTIVO_MAX + 1)), /passa de 280/],
    [J(3, "m", ""), /próxima ação/], [J(3, "m", "x".repeat(ACAO_MAX + 1)), /passa de 140/],
    ["[1]", /nota, motivo/],
  ];
  for (const [t, re] of ruins) {
    const r = validarQualificacaoEditada(t);
    assert.ok(!r.ok && re.test(r.error), `${t.slice(0, 30)} -> ${JSON.stringify(r)}`);
  }
});

test("edição: a máscara alonga o texto, então o tamanho é conferido depois dela e nunca corta", () => {
  const motivo = `${"x".repeat(273)} a@b.co`; // 280 antes da máscara, mais que 280 depois ([email] é maior que a@b.co)
  const r = validarQualificacaoEditada(J(3, motivo));
  assert.ok(!r.ok && /passa de 280/.test(r.error), JSON.stringify(r));
  const acao = validarQualificacaoEditada(J(3, "m", `${"y".repeat(133)} a@b.co`));
  assert.ok(!acao.ok && /passa de 140/.test(acao.error));
  const cabe = validarQualificacaoEditada(J(3, `${"x".repeat(200)} a@b.co`));
  assert.ok(cabe.ok && cabe.valor.motivo.includes("[email]") && !cabe.valor.motivo.includes("…"));
});
