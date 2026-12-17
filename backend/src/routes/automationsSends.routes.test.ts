/**
 * IG.9d: chaves das rotas do controle de envios (sem banco).
 *   cd backend && node --import tsx --test src/routes/automationsSends.routes.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { automationsSendsEnabled, getSendsHandler, pauseSendsHandler } = await import("./automationsSends.routes.js");

const CHAVES = ["AUTOMATIONS_SENDS_UI_ENABLED", "AUTOMATIONS_UI_ENABLED", "AUTOMATIONS_SIMULATOR_ENABLED"] as const;
const originais = CHAVES.map((c) => process.env[c]);
after(() => CHAVES.forEach((c, i) => (originais[i] === undefined ? delete process.env[c] : (process.env[c] = originais[i]))));

const res = () => {
  const r: any = { code: 0, body: null };
  r.status = (c: number) => { r.code = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  return r;
};

test("a chave nova exige as da IG.9a; desligada, as duas rotas dão 404", async () => {
  for (const c of CHAVES) delete process.env[c];
  assert.equal(automationsSendsEnabled(), false);
  process.env.AUTOMATIONS_SENDS_UI_ENABLED = "1";
  assert.equal(automationsSendsEnabled(), false);
  process.env.AUTOMATIONS_UI_ENABLED = "1";
  assert.equal(automationsSendsEnabled(), false);
  process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
  assert.equal(automationsSendsEnabled(), true);
  delete process.env.AUTOMATIONS_SENDS_UI_ENABLED;
  const deps: any = { db: {} };
  for (const h of [getSendsHandler(deps), pauseSendsHandler(deps)]) {
    const r = res();
    await h({ user: { role: "OWNER", organizationId: "o" }, query: {}, body: {} } as any, r);
    assert.equal(r.code, 404);
  }
});

test("ligada: sem cliente 400; pausa sem boolean 400", async () => {
  for (const c of CHAVES) process.env[c] = "1";
  const deps: any = { db: {} };
  const r1 = res();
  await getSendsHandler(deps)({ user: { role: "OWNER", organizationId: "o" }, query: {} } as any, r1);
  assert.equal(r1.code, 400);
  const r2 = res();
  await pauseSendsHandler(deps)({ user: { id: "u", role: "OWNER", organizationId: "o" }, body: { clientId: "c" } } as any, r2);
  assert.equal(r2.code, 400);
});
