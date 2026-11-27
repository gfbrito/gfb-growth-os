/**
 * Período personalizado (tráfego e orgânico).
 *   cd backend && npx tsx --test src/modules/periodo-personalizado.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolvePeriodo, resolveLeadsPeriodo, isPeriodKey as isTrafficKey } from "./traffic/traffic.metrics.js";
import { resolvePeriod, isPeriodKey as isOrganicKey } from "./organic/organic.metrics.js";

const now = Date.parse("2026-11-27T15:00:00Z"); // 12h BRT de 27/11

test("tráfego: validação da chave personalizada", () => {
  assert.ok(isTrafficKey("2026-11-01~2026-11-20", now));
  assert.ok(isTrafficKey("2026-11-27~2026-11-27", now));
  assert.ok(!isTrafficKey("2026-11-20~2026-11-01", now), "início depois do fim");
  assert.ok(!isTrafficKey("2026-11-01~2026-11-28", now), "termina depois de hoje");
  assert.ok(!isTrafficKey("2026-02-30~2026-03-01", now), "data inexistente");
  assert.ok(!isTrafficKey("2023-01-01~2026-11-01", now), "longo demais");
  assert.ok(!isTrafficKey("x~y", now));
  assert.ok(isTrafficKey("30d", now));
});

test("tráfego: personalizado no passado compara com a janela anterior de mesmo tamanho", () => {
  const p = resolvePeriodo("2026-11-01~2026-11-10", now);
  assert.deepEqual([p.inicio, p.fim, p.inclui_hoje], ["2026-11-01", "2026-11-10", false]);
  assert.deepEqual([p.comparacao!.inicio, p.comparacao!.fim], ["2026-10-22", "2026-10-31"]);
  assert.match(p.label, /^Personalizado \(01\/11\/2026 a 10\/11\/2026\)$/);
  assert.deepEqual(resolveLeadsPeriodo("2026-11-01~2026-11-10", now), { inicio: "2026-11-01", fim: "2026-11-10", inclui_hoje: false });
});

test("tráfego: personalizado até hoje inclui hoje e compara até ontem", () => {
  const p = resolvePeriodo("2026-11-20~2026-11-27", now);
  assert.deepEqual([p.inicio, p.fim, p.inclui_hoje, p.hora_corte], ["2026-11-20", "2026-11-27", true, null]);
  assert.deepEqual([p.comparacao!.inicio, p.comparacao!.fim], ["2026-11-13", "2026-11-19"]);
  const h = resolvePeriodo("2026-11-27~2026-11-27", now);
  assert.deepEqual([h.inicio, h.fim, h.inclui_hoje, h.hora_corte], ["2026-11-27", "2026-11-27", true, 12]);
});

test("orgânico: personalizado", () => {
  assert.ok(isOrganicKey("2026-11-01~2026-11-20", "2026-11-27"));
  assert.ok(!isOrganicKey("2026-11-01~2026-11-28", "2026-11-27"));
  const r = resolvePeriod("2026-11-01~2026-11-10", null, "2026-11-27");
  assert.deepEqual([r.from, r.to, r.days], ["2026-11-01", "2026-11-10", 10]);
  assert.deepEqual(r.prev, { from: "2026-10-22", to: "2026-10-31" });
});
