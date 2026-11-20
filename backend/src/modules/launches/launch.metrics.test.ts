/**
 * Métricas do lançamento (puras).
 *   cd backend && node --import tsx --test src/modules/launches/launch.metrics.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { brtDayKey, lastDaysBrt, ratePct, publicLaunchLink } from "./launch.metrics.js";

test("dia em BRT: 22h de Brasília ainda é o mesmo dia", () => {
  assert.equal(brtDayKey(new Date("2026-11-21T01:30:00Z")), "2026-11-20");
  assert.equal(brtDayKey(new Date("2026-11-21T03:00:00Z")), "2026-11-21");
});

test("últimos dias com rótulo do mesmo dia do bucket", () => {
  const d = lastDaysBrt(3, new Date("2026-11-21T01:30:00Z"));
  assert.deepEqual(d, [
    { key: "2026-11-18", label: "18/11" },
    { key: "2026-11-19", label: "19/11" },
    { key: "2026-11-20", label: "20/11" },
  ]);
});

test("taxa sem base é null, não zero", () => {
  assert.equal(ratePct(0, 0), null);
  assert.equal(ratePct(0, 10), 0);
  assert.equal(ratePct(1, 8), 12.5);
});

test("link público pelo domínio configurado; localhost não vale", () => {
  assert.deepEqual(publicLaunchLink("vip", { PUBLIC_BASE_URL: "https://cliente.gfbdigital.com.br/" }), {
    publicPath: "/l/vip",
    publicLink: "https://cliente.gfbdigital.com.br/l/vip",
  });
  assert.equal(publicLaunchLink("vip", { FRONTEND_URL: "http://localhost:3000" }).publicLink, null);
});
