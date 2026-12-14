/**
 * Cadência de leads por cliente (puro, sem banco nem rede).
 *   cd backend && node --import tsx --test src/modules/traffic/traffic.scheduler.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const sched = await import("./traffic.scheduler.js");
const bh = { days: [1, 6] as [number, number], hours: [7, 20] as [number, number] };
const at = (s: string) => new Date(s);

test("leadsCadenceFromEnv: padrão 5, faixa 1 a 15, lista de clientes", () => {
  const d = sched.leadsCadenceFromEnv({});
  assert.equal(d.everyMin, 5);
  assert.equal(d.clients.size, 0);
  assert.equal(sched.leadsCadenceFromEnv({ TRAFFIC_LEADS_EVERY_MIN: "1" }).everyMin, 1);
  assert.equal(sched.leadsCadenceFromEnv({ TRAFFIC_LEADS_EVERY_MIN: "15" }).everyMin, 15);
  for (const v of ["0", "16", "2.5", "x", ""]) assert.equal(sched.leadsCadenceFromEnv({ TRAFFIC_LEADS_EVERY_MIN: v }).everyMin, 5, v);
  assert.deepEqual([...sched.leadsCadenceFromEnv({ TRAFFIC_LEADS_FAST_CLIENTS: " c1, c2 ," }).clients].sort(), ["c1", "c2"]);
  assert.equal(sched.leadsCadenceFromEnv({ TRAFFIC_LEADS_FAST_CLIENTS: "" }).clients.size, 0);
});

test("leadsEveryMs: everyMin só vale no horário comercial", () => {
  assert.equal(sched.leadsEveryMs(at("2026-11-14T13:00:00Z"), bh, 1), 60_000); // sábado 10:00
  assert.equal(sched.leadsEveryMs(at("2026-11-15T13:00:00Z"), bh, 1), 15 * 60_000); // domingo 10:00
  assert.equal(sched.leadsEveryMs(at("2026-11-14T13:00:00Z"), bh), 5 * 60_000);
  assert.equal(sched.leadsEveryMs(at("2026-11-14T13:00:00Z")), 5 * 60_000);
});

test("leadsDue: folga de 10 s abaixo de 5 min, 60 s de 5 em diante", () => {
  const now = at("2026-11-14T13:00:00Z");
  assert.equal(sched.leadsDue(new Date(now.getTime() - 50_000), now, bh, 1), true);
  assert.equal(sched.leadsDue(new Date(now.getTime() - 30_000), now, bh, 1), false);
  assert.equal(sched.leadsDue(new Date(now.getTime() - (4 * 60_000 + 1000)), now, bh, 5), true);
  assert.equal(sched.leadsDue(new Date(now.getTime() - 3.9 * 60_000), now, bh), false);
  assert.equal(sched.leadsDue(null, now, bh, 1), true);
});

test("leadsTickMs: só encurta o laço com clientes e everyMin abaixo de 5", () => {
  const m = 60_000;
  assert.equal(sched.leadsTickMs({ everyMin: 1, clients: new Set() }), 5 * m);
  assert.equal(sched.leadsTickMs({ everyMin: 1, clients: new Set(["c1"]) }), m);
  assert.equal(sched.leadsTickMs({ everyMin: 10, clients: new Set(["c1"]) }), 5 * m);
});
