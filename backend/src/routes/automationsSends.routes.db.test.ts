/**
 * IG.9d com banco real: estado dos envios, pausar e retomar, papéis e isolamento por organização.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/automationsSends.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import type { UserRole } from "@prisma/client";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const CHAVES = ["AUTOMATIONS_SIMULATOR_ENABLED", "AUTOMATIONS_UI_ENABLED", "AUTOMATIONS_SENDS_UI_ENABLED"] as const;
const originais = CHAVES.map((c) => process.env[c]);
let f: ReturnType<typeof novaFabrica> | undefined;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  CHAVES.forEach((c, i) => (originais[i] === undefined ? delete process.env[c] : (process.env[c] = originais[i])));
  if (!enabled || !f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM app_settings WHERE key LIKE ${`automations.sends.pause:${f.prefixo}%`}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

async function montarApp() {
  await import("../app.js");
  const { clientResourceGuard } = await import("../middlewares/clientResourceGuard.js");
  const { enforceAccess } = await import("../middlewares/access.js");
  const { automationsSendsRoutes } = await import("./automationsSends.routes.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers["x-role"] || "OWNER") as UserRole;
    const orgId = String(req.headers["x-org"] || "");
    const cliId = String(req.headers["x-client"] || "");
    const scoped = role === "GESTOR" || role === "CLIENT" || role === "COLLABORATOR";
    req.user = {
      id: `u-${role.toLowerCase()}-${orgId}`, name: role, role,
      growthRole: role === "CLIENT" ? "CLIENT_OWNER" : "AGENCY_OPERATOR",
      organizationId: orgId || null, clientId: cliId || null,
      access: scoped && cliId ? { [cliId]: ["automacoes"] } : scoped ? {} : null,
    } as any;
    next();
  });
  app.use(clientResourceGuard);
  app.use(enforceAccess);
  app.use(automationsSendsRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const req = async (method: string, path: string, o: { role?: string; orgId: string; clientId?: string; body?: object }) => {
    const r = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", "x-role": o.role ?? "OWNER", "x-org": o.orgId, ...(o.clientId ? { "x-client": o.clientId } : {}) },
      body: method === "GET" ? undefined : JSON.stringify(o.body ?? {}),
    });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  return { server, req };
}

test("IG.9d estado, pausar com motivo, retomar, papéis e isolamento", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const b: any = await f.cliente();
  const orgA = a.organizationId as string;
  const { server, req } = await montarApp();
  const estado = (cli = a, role = "OWNER", org = orgA) => req("GET", `/api/automations/sends?clientId=${cli.id}`, { role, orgId: org, clientId: role === "OWNER" || role === "ADMIN" ? undefined : cli.id });
  try {
    for (const c of CHAVES) delete process.env[c];
    assert.equal((await estado()).status, 404);
    assert.equal((await req("PUT", "/api/automations/sends/pause", { role: "CLIENT", orgId: orgA, clientId: a.id, body: { clientId: a.id, paused: true, motivo: "x" } })).status, 404);
    process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
    process.env.AUTOMATIONS_UI_ENABLED = "1";
    process.env.AUTOMATIONS_SENDS_UI_ENABLED = "1";

    const inicial = await estado();
    assert.equal(inicial.status, 200, JSON.stringify(inicial.json));
    assert.equal(inicial.json.camadas.find((c: any) => c.camada === "cliente").segura, false);

    // papéis: só OWNER e ADMIN pausam
    for (const role of ["CLIENT", "COLLABORATOR", "GESTOR"]) {
      assert.equal((await req("PUT", "/api/automations/sends/pause", { role, orgId: orgA, clientId: a.id, body: { clientId: a.id, paused: true, motivo: "x" } })).status, 403, role);
    }
    assert.equal((await req("PUT", "/api/automations/sends/pause", { role: "ADMIN", orgId: orgA, body: { clientId: a.id, paused: true } })).status, 400);
    const pausa = await req("PUT", "/api/automations/sends/pause", { role: "ADMIN", orgId: orgA, body: { clientId: a.id, paused: true, motivo: "revisar o texto" } });
    assert.equal(pausa.status, 200, JSON.stringify(pausa.json));
    const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM clients WHERE id = ${a.id} AND whatsapp_sends_paused_at IS NOT NULL`;
    assert.equal(n, 1);
    // o envio respeita a mesma coluna
    const { sendAllowed } = await import("../modules/channels/sendAllowed.js");
    assert.deepEqual(await sendAllowed({ channel: "instagram", clientId: a.id }), { ok: false, motivo: "CLIENTE_PAUSADO" });
    const dep = await estado(a, "CLIENT");
    assert.equal(dep.status, 200);
    assert.equal(dep.json.estado, "pausado");
    const cam = dep.json.camadas.find((c: any) => c.camada === "cliente");
    assert.equal(cam.motivo, "revisar o texto");

    // isolamento: outra organização não vê nem mexe
    const orgB = b.organizationId as string;
    if (orgB !== orgA) {
      assert.equal((await estado(a, "OWNER", orgB)).status, 404);
      assert.equal((await req("PUT", "/api/automations/sends/pause", { role: "OWNER", orgId: orgB, body: { clientId: a.id, paused: false } })).status, 404);
      const [{ n: ainda }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM clients WHERE id = ${a.id} AND whatsapp_sends_paused_at IS NOT NULL`;
      assert.equal(ainda, 1);
    }

    // freio de emergência sobrepõe a pausa da tela: a tela não retoma
    await p.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = now(), whatsapp_sends_paused_by = 'outra-pessoa' WHERE id = ${a.id}`;
    const emerg = await estado();
    assert.equal(emerg.json.camadas.find((c: any) => c.camada === "cliente").origem, "emergencia");
    const nega = await req("PUT", "/api/automations/sends/pause", { role: "OWNER", orgId: orgA, body: { clientId: a.id, paused: false } });
    assert.equal(nega.status, 409);
    assert.equal(nega.json.code, "PAUSA_DE_EMERGENCIA");
    assert.deepEqual(await sendAllowed({ channel: "instagram", clientId: a.id }), { ok: false, motivo: "CLIENTE_PAUSADO" });
    await p.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = NULL WHERE id = ${a.id}`;
    assert.equal((await req("PUT", "/api/automations/sends/pause", { role: "OWNER", orgId: orgA, body: { clientId: a.id, paused: true, motivo: "de novo" } })).status, 200);
    const volta = await req("PUT", "/api/automations/sends/pause", { role: "OWNER", orgId: orgA, body: { clientId: a.id, paused: false } });
    assert.equal(volta.status, 200);
    assert.equal((await estado()).json.camadas.find((c: any) => c.camada === "cliente").segura, false);
    assert.deepEqual(await sendAllowed({ channel: "instagram", clientId: a.id }), { ok: true });
  } finally {
    server.close();
  }
});
