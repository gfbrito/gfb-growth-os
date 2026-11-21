/**
 * Integração do builder com um banco de verdade (pulado sem ALLOW_DB_TESTS=1 e DATABASE_URL).
 *   cd backend && ALLOW_DB_TESTS=1 DATABASE_URL=postgres://... node --import tsx --test src/modules/reports/report.builder.db.test.ts
 * Só leitura: monta o relatório do mês atual e do anterior do primeiro cliente e confere forma e tempo.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const enabled = process.env.ALLOW_DB_TESTS === "1" && !!process.env.DATABASE_URL;

test("buildReportData monta o relatório em menos de 2 s", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1/DATABASE_URL" }, async () => {
  const { prisma } = await import("../../services/db.js");
  const { buildReportData } = await import("./report.builder.js");
  const { brtDay } = await import("../dashboard/dashboard.metrics.js");
  const { prevMonthOf } = await import("./report.metrics.js");
  const c = await prisma.client.findFirst({ select: { id: true } });
  if (!c) return;
  const mes = brtDay(new Date()).month;
  for (const m of [mes, prevMonthOf(mes)]) {
    const t0 = Date.now();
    const r = await buildReportData(c.id, m);
    const ms = Date.now() - t0;
    assert.equal(r.versao, 1);
    assert.equal(r.mes, m);
    assert.ok(r.resumo.destaques.length <= 6);
    for (const x of r.resumo.metricas) assert.ok(x.valor === null || Number.isFinite(x.valor), x.chave);
    assert.ok(ms < 2000, `${m}: ${ms} ms`);
  }
  await prisma.$disconnect();
});

test("buildReportData recusa mês inválido e futuro", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1/DATABASE_URL" }, async () => {
  const { buildReportData, ReportInputError } = await import("./report.builder.js");
  await assert.rejects(buildReportData("x", "2026-13"), ReportInputError);
  await assert.rejects(buildReportData("x", "2999-01"), ReportInputError);
});
