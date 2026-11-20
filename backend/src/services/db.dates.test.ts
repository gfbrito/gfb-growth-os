import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { isoOrNull, toDateOrNull } = await import("./db.js");

test("isoOrNull: Date vira ISO UTC; null/undefined viram null", () => {
  assert.equal(isoOrNull(new Date("2026-11-20T13:45:00.123Z")), "2026-11-20T13:45:00.123Z");
  assert.equal(isoOrNull(null), null);
  assert.equal(isoOrNull(undefined), null);
});

test("toDateOrNull: aceita ISO e Date, devolve null para vazio e inválido", () => {
  const d = toDateOrNull("2026-11-20T13:45:00.123Z");
  assert.ok(d instanceof Date);
  assert.equal(d!.toISOString(), "2026-11-20T13:45:00.123Z");
  // Offset explícito é respeitado (BRT → UTC)
  assert.equal(toDateOrNull("2026-11-20T10:45:00-03:00")!.toISOString(), "2026-11-20T13:45:00.000Z");
  const same = new Date();
  assert.equal(toDateOrNull(same), same);
  assert.equal(toDateOrNull(""), null);
  assert.equal(toDateOrNull(null), null);
  assert.equal(toDateOrNull(undefined), null);
  assert.equal(toDateOrNull("não é data"), null);
  assert.equal(toDateOrNull(new Date("x")), null);
});

test("ida e volta ISO → Date → ISO preserva o valor gravado antes do DB-10", () => {
  const iso = "2026-11-11T19:58:39.146Z";
  assert.equal(isoOrNull(toDateOrNull(iso)), iso);
});
