/**
 * Unit tests of the lead pipeline rules (pure functions, no DB, no network).
 *   cd backend && node --import tsx --test src/modules/traffic/traffic.pipeline.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// services/prisma.ts → config/env.ts validates env at import time; the client never connects here.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const p = await import("./traffic.pipeline.js");
const { LEAD_STAGES } = await import("./traffic.stages.js");
type Estado = import("./traffic.pipeline.js").LeadEtapaEstado;

const novo: Estado = { stage: "NOVO", disqualifyReason: null, disqualifyNote: null, saleValue: null, saleCurrency: null };
const ctx = { userId: "u1", moeda: "BRL", agora: new Date("2026-11-14T12:00:00Z") };
const ok = <T>(r: { ok: true; value: T } | { ok: false; campo: string; error: string }): T => {
  assert.equal(r.ok, true, r.ok ? "" : `${r.campo}: ${r.error}`);
  return (r as { ok: true; value: T }).value;
};

// ---------------------------------------------------------------------------
// Validação do corpo
// ---------------------------------------------------------------------------
test("validarEtapa: etapa fora da lista → erro em etapa", () => {
  for (const b of [{}, { etapa: "GANHO" }, { etapa: "novo" }, { etapa: 1 }, null, [], "VENDA"]) {
    const r = p.validarEtapa(b, { lote: false });
    assert.equal(r.ok, false);
  }
  const r = p.validarEtapa({ etapa: "X" }, { lote: false });
  assert.equal(!r.ok && r.campo, "etapa");
});

test("validarEtapa: Desqualificado exige motivo; Outro exige nota (até 300)", () => {
  const r1 = p.validarEtapa({ etapa: "DESQUALIFICADO" }, { lote: false });
  assert.equal(!r1.ok && r1.campo, "motivo");
  const r2 = p.validarEtapa({ etapa: "DESQUALIFICADO", motivo: "QUALQUER" }, { lote: false });
  assert.equal(!r2.ok && r2.campo, "motivo");
  const r3 = p.validarEtapa({ etapa: "DESQUALIFICADO", motivo: "OUTRO", nota: "   " }, { lote: false });
  assert.equal(!r3.ok && r3.campo, "nota");
  const r4 = p.validarEtapa({ etapa: "DESQUALIFICADO", motivo: "OUTRO", nota: "a".repeat(301) }, { lote: false });
  assert.equal(!r4.ok && r4.campo, "nota");
  const v = ok(p.validarEtapa({ etapa: "DESQUALIFICADO", motivo: "OUTRO", nota: "  mora\n longe  " }, { lote: false }));
  assert.deepEqual(v, { etapa: "DESQUALIFICADO", motivo: "OUTRO", nota: "mora longe", valor: undefined });
  const v2 = ok(p.validarEtapa({ etapa: "DESQUALIFICADO", motivo: "SEM_PERFIL" }, { lote: true }));
  assert.equal(v2.motivo, "SEM_PERFIL");
  // lote também exige motivo
  assert.equal(p.validarEtapa({ etapa: "DESQUALIFICADO" }, { lote: true }).ok, false);
});

test("validarEtapa: motivo/nota fora de Desqualificado → erro", () => {
  assert.equal(p.validarEtapa({ etapa: "CONTATO", motivo: "SEM_PERFIL" }, { lote: false }).ok, false);
  assert.equal(p.validarEtapa({ etapa: "CONTATO", nota: "x" }, { lote: false }).ok, false);
  assert.equal(p.validarEtapa({ etapa: "CONTATO", motivo: null, nota: "" }, { lote: false }).ok, true);
});

test("validarEtapa: valor só com Venda, ≥ 0, até 2 casas, com teto", () => {
  const neg = p.validarEtapa({ etapa: "VENDA", valor: -1 }, { lote: false });
  assert.equal(!neg.ok && neg.campo, "valor");
  assert.equal(p.validarEtapa({ etapa: "VENDA", valor: 10.123 }, { lote: false }).ok, false);
  assert.equal(p.validarEtapa({ etapa: "VENDA", valor: p.VALOR_MAX + 1 }, { lote: false }).ok, false);
  assert.equal(p.validarEtapa({ etapa: "VENDA", valor: Number.NaN }, { lote: false }).ok, false);
  assert.equal(p.validarEtapa({ etapa: "VENDA", valor: "abc" }, { lote: false }).ok, false);
  assert.equal(p.validarEtapa({ etapa: "VENDA", valor: true }, { lote: false }).ok, false);
  assert.equal(p.validarEtapa({ etapa: "QUALIFICADO", valor: 10 }, { lote: false }).ok, false);
  assert.equal(ok(p.validarEtapa({ etapa: "VENDA", valor: 0 }, { lote: false })).valor, 0);
  assert.equal(ok(p.validarEtapa({ etapa: "VENDA", valor: 1500.5 }, { lote: false })).valor, 1500.5);
  assert.equal(ok(p.validarEtapa({ etapa: "VENDA", valor: "1500,50" }, { lote: false })).valor, 1500.5);
  assert.equal(ok(p.validarEtapa({ etapa: "VENDA", valor: 0.1 + 0.2 }, { lote: false })).valor, 0.3); // ruído de ponto flutuante
  assert.equal(ok(p.validarEtapa({ etapa: "VENDA", valor: null }, { lote: false })).valor, null);
  assert.equal(ok(p.validarEtapa({ etapa: "VENDA" }, { lote: false })).valor, undefined);
});

test("validarEtapa: lote não aceita valor, mas aceita Venda sem valor", () => {
  assert.equal(p.validarEtapa({ etapa: "VENDA", valor: 100 }, { lote: true }).ok, false);
  assert.equal(ok(p.validarEtapa({ etapa: "VENDA" }, { lote: true })).valor, undefined);
});

test("validarIdsLote: 1..100 ids numéricos, sem duplicados", () => {
  assert.equal(p.validarIdsLote([]).ok, false);
  assert.equal(p.validarIdsLote("1").ok, false);
  assert.equal(p.validarIdsLote(["1", "abc"]).ok, false);
  assert.equal(p.validarIdsLote(Array.from({ length: 101 }, (_, i) => String(i + 1))).ok, false);
  assert.deepEqual(ok(p.validarIdsLote(["12", "12", 34])), ["12", "34"]);
  assert.equal(ok(p.validarIdsLote(Array.from({ length: 100 }, (_, i) => String(i + 1)))).length, 100);
});

// ---------------------------------------------------------------------------
// Transições
// ---------------------------------------------------------------------------
function pedidoPara(etapa: (typeof LEAD_STAGES)[number]) {
  return ok(p.validarEtapa(etapa === "DESQUALIFICADO" ? { etapa, motivo: "SEM_PERFIL" } : { etapa }, { lote: false }));
}

test("todas as combinações: etapa diferente grava; mesma etapa não grava nada", () => {
  for (const de of LEAD_STAGES) {
    for (const para of LEAD_STAGES) {
      const atual: Estado = {
        stage: de,
        disqualifyReason: de === "DESQUALIFICADO" ? "SEM_PERFIL" : null,
        disqualifyNote: null,
        saleValue: de === "VENDA" ? 100 : null,
        saleCurrency: de === "VENDA" ? "BRL" : null,
      };
      const plano = p.planejarMudanca(atual, pedidoPara(para), ctx);
      assert.equal(plano.from, de);
      assert.equal(plano.to, para);
      if (de === para) {
        assert.equal(plano.changed, false, `${de} → ${para} não deveria gravar`);
      } else {
        assert.equal(plano.changed, true, `${de} → ${para}`);
        assert.equal(plano.correcao, false);
        assert.equal(plano.lead.stage, para);
        assert.equal(plano.lead.stageChangedAt, ctx.agora);
        assert.equal(plano.lead.stageChangedBy, "u1");
        // nada velho: motivo só em Desqualificado, valor só em Venda
        if (para !== "DESQUALIFICADO") assert.equal(plano.lead.disqualifyReason, null);
        if (para !== "VENDA") {
          assert.equal(plano.lead.saleValue, null);
          assert.equal(plano.lead.saleCurrency, null);
        }
      }
    }
  }
});

test("Venda: guarda valor e moeda da conta; sem valor → sem valor nem moeda", () => {
  const com = p.planejarMudanca(novo, ok(p.validarEtapa({ etapa: "VENDA", valor: 1500 }, { lote: false })), { ...ctx, moeda: "USD" });
  assert.deepEqual([com.lead.saleValue, com.lead.saleCurrency, com.evento.value, com.evento.currency], [1500, "USD", 1500, "USD"]);
  const sem = p.planejarMudanca(novo, ok(p.validarEtapa({ etapa: "VENDA" }, { lote: false })), ctx);
  assert.deepEqual([sem.lead.saleValue, sem.lead.saleCurrency, sem.evento.value, sem.evento.currency], [null, null, null, null]);
});

test("Venda → Venda com outro valor = correção (sem stageChangedAt); mesmo valor ou sem valor = nada", () => {
  const venda: Estado = { ...novo, stage: "VENDA", saleValue: 100, saleCurrency: "BRL" };
  const c = p.planejarMudanca(venda, ok(p.validarEtapa({ etapa: "VENDA", valor: 150 }, { lote: false })), ctx);
  assert.equal(c.changed, true);
  assert.equal(c.correcao, true);
  assert.equal(c.lead.saleValue, 150);
  assert.equal(c.lead.stageChangedAt, undefined);
  const limpa = p.planejarMudanca(venda, ok(p.validarEtapa({ etapa: "VENDA", valor: null }, { lote: false })), ctx);
  assert.equal(limpa.correcao, true);
  assert.equal(limpa.lead.saleValue, null);
  assert.equal(p.planejarMudanca(venda, ok(p.validarEtapa({ etapa: "VENDA", valor: 100 }, { lote: false })), ctx).changed, false);
  const semValor = p.planejarMudanca(venda, ok(p.validarEtapa({ etapa: "VENDA" }, { lote: false })), ctx);
  assert.equal(semValor.changed, false);
  assert.equal(semValor.lead.saleValue, 100); // se fosse gravar, mantém
  // em lote nunca há correção
  assert.equal(p.planejarMudanca(venda, ok(p.validarEtapa({ etapa: "VENDA" }, { lote: true })), { ...ctx, lote: true }).changed, false);
});

test("Desqualificado → Desqualificado com outro motivo = correção; sair limpa motivo e nota", () => {
  const desq: Estado = { ...novo, stage: "DESQUALIFICADO", disqualifyReason: "OUTRO", disqualifyNote: "x" };
  const c = p.planejarMudanca(desq, ok(p.validarEtapa({ etapa: "DESQUALIFICADO", motivo: "DUPLICADO" }, { lote: false })), ctx);
  assert.equal(c.correcao, true);
  assert.deepEqual([c.lead.disqualifyReason, c.lead.disqualifyNote], ["DUPLICADO", null]);
  const lote = p.planejarMudanca(desq, ok(p.validarEtapa({ etapa: "DESQUALIFICADO", motivo: "DUPLICADO" }, { lote: true })), { ...ctx, lote: true });
  assert.equal(lote.changed, false);
  const volta = p.planejarMudanca(desq, pedidoPara("CONTATO"), ctx);
  assert.deepEqual([volta.lead.disqualifyReason, volta.lead.disqualifyNote, volta.evento.reason], [null, null, null]);
});

test("Venda → Qualificado (voltar) limpa valor e moeda do lead", () => {
  const venda: Estado = { ...novo, stage: "VENDA", saleValue: 100, saleCurrency: "BRL" };
  const r = p.planejarMudanca(venda, pedidoPara("QUALIFICADO"), ctx);
  assert.deepEqual([r.changed, r.lead.saleValue, r.lead.saleCurrency], [true, null, null]);
});

test("etapa desconhecida gravada no banco é tratada como Novo", () => {
  const r = p.planejarMudanca({ ...novo, stage: "LIXO" }, pedidoPara("NOVO"), ctx);
  assert.equal(r.from, "NOVO");
  assert.equal(r.changed, false);
});

test("podeMover: qualquer usuário autenticado que chegou à área de Tráfego", () => {
  assert.equal(p.podeMover({ id: "u" }), true);
  assert.equal(p.podeMover(undefined), false);
  assert.equal(p.podeMover({}), false);
});

// ---------------------------------------------------------------------------
// A sincronização de leads (jobLeads) nunca escreve nas colunas do funil.
// O teste lê o código-fonte: a gravação de ads_leads em jobLeads passa só por upsertLeadRows -> bulkUpsert.
// O UPDATE do upsert é montado só a partir de `cols` (bulkUpsert), então basta conferir que `cols`
// de ads_leads não tem nenhuma coluna de etapa e que o bulkUpsert só atualiza as colunas passadas.
// ---------------------------------------------------------------------------
test("jobLeads: upsert de ads_leads não toca etapa, motivo nem valor", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, "traffic.sync.ts"), "utf8");
  const start = src.indexOf("async function jobLeads(");
  assert.ok(start > 0, "jobLeads não encontrado");
  const end = src.indexOf("\n}\n", start);
  const body = src.slice(start, end);
  assert.match(body, /deps\.upsertRows\(clientId, cols, data\)/);
  // FIX-lead-cliente r4: upsertLeadRows → writeLeadRows (mesma gravação, numa transação que trava a época)
  const ul = src.slice(src.indexOf("function upsertLeadRows("), src.indexOf("\n}\n", src.indexOf("function upsertLeadRows(")));
  assert.match(ul, /writeLeadRows\(clientId, cols, rows\)/);
  const wl = src.slice(src.indexOf("function writeLeadRows("), src.indexOf("\n}\n", src.indexOf("function writeLeadRows(")));
  assert.match(wl, /bulkUpsert\("ads_leads", cols, rows, \["client_id", "id"\], \[\], tx\)/);
  // nenhuma escrita direta em adsLead dentro do job (só leitura)
  assert.doesNotMatch(body, /\b(prisma|db)\.adsLead\.(update|upsert|updateMany|create|createMany)\b/);
  // colunas do INSERT/UPDATE
  // colunas e linha saíram para LEAD_COLS e leadRowFromGraph (V2a/b), usadas também pelo webhook
  assert.match(body, /const cols = LEAD_COLS;/);
  const colsStart = src.indexOf("export const LEAD_COLS: Col[] = [");
  assert.ok(colsStart > 0, "LEAD_COLS não encontrado");
  const colsSrc = src.slice(colsStart, src.indexOf("];", colsStart));
  const rowStart = src.indexOf("export function leadRowFromGraph(");
  const rowSrc = src.slice(rowStart, src.indexOf("\n}\n", rowStart));
  for (const c of ["stage", "disqualify_reason", "sale_value"]) assert.ok(!rowSrc.includes(`"${c}"`), `leadRowFromGraph cita ${c}`);
  const names = [...colsSrc.matchAll(/name: "([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(names.includes("field_data") && names.includes("synced_at"), "lista de colunas não reconhecida");
  const STAGE_COLS = ["stage", "stage_changed_at", "stage_changed_by", "disqualify_reason", "disqualify_note", "sale_value", "sale_currency"];
  for (const c of STAGE_COLS) assert.ok(!names.includes(c), `jobLeads escreve ${c}`);
  for (const c of STAGE_COLS) assert.ok(!body.includes(`"${c}"`), `jobLeads cita ${c}`);
  // bulkUpsert: o UPDATE SET é derivado só das colunas recebidas
  const bu = src.slice(src.indexOf("async function bulkUpsert("), src.indexOf("\n}\n", src.indexOf("async function bulkUpsert(")));
  assert.match(bu, /const upd = cols\.filter\(/);
  assert.match(bu, /UPDATE SET \$\{upd\.join\(", "\)\}/);
});

test("precisaSincronizarCrm: só venda com valor ou saída de venda mexem no CRM", () => {
  assert.equal(p.precisaSincronizarCrm({ from: "QUALIFICADO", to: "VENDA", correcao: false, value: 100 }), true);
  assert.equal(p.precisaSincronizarCrm({ from: "QUALIFICADO", to: "VENDA", correcao: false, value: null }), false);
  assert.equal(p.precisaSincronizarCrm({ from: "VENDA", to: "CONTATO", correcao: false, value: null }), true);
  assert.equal(p.precisaSincronizarCrm({ from: "NOVO", to: "CONTATO", correcao: false, value: null }), false);
});
