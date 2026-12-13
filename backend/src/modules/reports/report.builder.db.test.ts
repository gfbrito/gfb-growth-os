/**
 * Integração do builder com um banco de verdade. Roda no CI por `npm run test:db`.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) ou sem DATABASE_URL fica vermelho.
 *   cd backend && ALLOW_DB_TESTS=1 DATABASE_URL=postgres://...@localhost/algo_test \
 *     JWT_ACCESS_SECRET=... JWT_REFRESH_SECRET=... COOKIE_SECRET=... \
 *     node --import tsx --test src/modules/reports/report.builder.db.test.ts
 * JWT_ACCESS_SECRET, JWT_REFRESH_SECRET e COOKIE_SECRET são obrigatórias: a cadeia de imports carrega a
 * config do servidor (config/env.ts), que recusa subir sem elas: valores de teste servem, com no mínimo
 * 32 caracteres nos dois JWT_* e 16 no COOKIE_SECRET (nada é assinado aqui).
 * Só leitura: monta o relatório do mês atual e do anterior do primeiro cliente e confere forma e tempo.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";

test("buildReportData monta o relatório em menos de 2 s", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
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

test("buildReportData recusa mês inválido e futuro", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { buildReportData, ReportInputError } = await import("./report.builder.js");
  await assert.rejects(buildReportData("x", "2026-13"), ReportInputError);
  await assert.rejects(buildReportData("x", "2999-01"), ReportInputError);
});
