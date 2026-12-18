/**
 * IG.8/a: testes HTTP das rotas (sem banco) — chave ligada/desligada, papéis (só OWNER/ADMIN ativam),
 * orgScope e 409 sem simular.
 *   cd backend && node --import tsx --test src/routes/automations.routes.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { UserRole } from "@prisma/client";
import { grafoGuia } from "../modules/automations/cenarios.js";
import { hashGrafo } from "../modules/automations/hash.js";
import type { SqlSimulacao } from "../modules/automations/fluxoSimulacao.js";

// Importar os handlers carrega services/db (sem conectar): valores falsos para env.ts
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { requireRole } = await import("../middlewares/scope.js");
const { activateFlowHandler, publishFlowHandler, simulateFlowHandler } = await import("./automations.routes.js");

const CHAVE = "AUTOMATIONS_SIMULATOR_ENABLED";
const T0 = new Date("2026-12-16T12:00:00Z");

function makeDb() {
  const h = hashGrafo(grafoGuia);
  const state = {
    flow: {
      id: "fl-1",
      client_id: "cli-1",
      organization_id: "org-1",
      channel_account_id: "ca-1",
      name: "Fluxo Guia",
      status: "rascunho",
      draft_version_id: "v-1" as string | null,
      current_version_id: "v-1" as string | null,
    },
    version: {
      id: "v-1",
      flow_id: "fl-1",
      client_id: "cli-1",
      organization_id: "org-1",
      version: 1,
      schema_version: 1,
      graph: grafoGuia,
      graph_hash: h,
      published_at: T0,
      published_by_user_id: "u-owner",
    },
    gov: [] as Array<{ client_id: string; kind: string; target: string; after: any; motivo: string }>,
  };

  const exec = async (q: TemplateStringsArray, values: unknown[]) => {
    const sql = q.join(" ? ").replace(/\s+/g, " ").trim();
    if (sql.includes("FROM automation_flows f")) {
      const flowId = String(values[0]);
      const orgId = values[1] as string | null;
      const clientIds = values[3] as string[] | null;
      if (flowId !== state.flow.id) return [];
      if (orgId !== null && orgId !== state.flow.organization_id) return [];
      if (clientIds !== null && !clientIds.includes(state.flow.client_id)) return [];
      return [state.flow];
    }
    if (sql.startsWith("SELECT id, flow_id, client_id")) {
      return values[0] === state.version.id && values[1] === state.flow.id ? [state.version] : [];
    }
    if (sql.includes("FROM governance_events")) {
      return state.gov.filter(
        (e) =>
          e.client_id === values[0] &&
          e.target === values[1] &&
          e.after?.acao === "simulacao_ok" &&
          e.after?.graphHash === values[2],
      );
    }
    if (sql.startsWith("INSERT INTO governance_events")) {
      state.gov.push({
        client_id: String(values[1]),
        kind: String(values[3]),
        target: String(values[4]),
        after: JSON.parse(String(values[6])),
        motivo: String(values[7]),
      });
      return 1;
    }
    // Conta do fluxo (simulação detecta WhatsApp, IG.7b/1): aqui é do Instagram.
    if (sql.startsWith("SELECT channel, scope FROM channel_accounts")) {
      return values[1] === state.flow.client_id && values[2] === state.flow.organization_id ? [{ channel: "instagram", scope: "CLIENT" }] : [];
    }
    if (sql.startsWith("UPDATE automation_flows SET status")) {
      state.flow.status = String(values[0]);
      state.flow.current_version_id = String(values[1]);
      if (state.flow.draft_version_id === String(values[1])) state.flow.draft_version_id = null;
      return 1;
    }
    throw new Error(`SQL inesperado: ${sql}`);
  };

  const db: SqlSimulacao = {
    $queryRaw: (q, ...v) => exec(q, v) as any,
    $executeRaw: (q, ...v) => exec(q, v) as any,
  };
  return { db, state };
}

function makeServer(db: SqlSimulacao) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers["x-role"] || "OWNER") as UserRole;
    const org = req.headers["x-org"] === "none" ? null : String(req.headers["x-org"] || "org-1");
    const growthRole =
      role === "OWNER" || role === "SUPER_ADMIN"
        ? "MASTER_AGENCY"
        : role === "ADMIN" || role === "GESTOR"
          ? "AGENCY_OPERATOR"
          : role === "CLIENT"
            ? "CLIENT_OWNER"
            : "CLIENT_ATTENDANT";
    const scoped = role === "GESTOR" || role === "CLIENT" || role === "COLLABORATOR";
    req.user = {
      id: `u-${role.toLowerCase()}`,
      name: role,
      role,
      growthRole,
      organizationId: org,
      clientId: "cli-1",
      access: scoped ? { "cli-1": ["automacoes"] } : null,
    } as any;
    next();
  });
  const deps = { db, now: () => T0 };
  app.post("/api/automations/flows/:id/publish", requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), publishFlowHandler(deps));
  app.post("/api/automations/flows/:id/simulate", requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), simulateFlowHandler(deps));
  app.post("/api/automations/flows/:id/activate", requireRole(UserRole.OWNER, UserRole.ADMIN), activateFlowHandler(deps));
  return app;
}

const valorOriginal = process.env[CHAVE];
after(() => {
  if (valorOriginal === undefined) delete process.env[CHAVE];
  else process.env[CHAVE] = valorOriginal;
});

test("chave desligada: simulate, publish e activate dão 404 sem alterar o fluxo", async () => {
  delete process.env[CHAVE];
  const { db, state } = makeDb();
  const server = makeServer(db).listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const sim = await fetch(`${base}/api/automations/flows/fl-1/simulate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-role": "OWNER" },
      body: JSON.stringify({ texto: "QUERO" }),
    });
    assert.equal(sim.status, 404);

    const pub = await fetch(`${base}/api/automations/flows/fl-1/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-role": "OWNER" },
      body: JSON.stringify({ grafo: grafoGuia }),
    });
    assert.equal(pub.status, 404);

    const act = await fetch(`${base}/api/automations/flows/fl-1/activate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-role": "OWNER" },
      body: JSON.stringify({}),
    });
    assert.equal(act.status, 404);
    assert.equal(state.flow.status, "rascunho");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("chave ligada: só OWNER/ADMIN ativam, outro tenant dá 404, sem simular dá 409 e depois de simular dá 200", async () => {
  process.env[CHAVE] = "1";
  const { db } = makeDb();
  const server = makeServer(db).listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, role: string, body: object, org = "org-1") =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-role": role, "x-org": org },
      body: JSON.stringify(body),
    });

  try {
    // GESTOR, CLIENT, COLLABORATOR não podem ativar (403)
    for (const role of ["GESTOR", "CLIENT", "COLLABORATOR"]) {
      const r = await post("/api/automations/flows/fl-1/activate", role, {});
      assert.equal(r.status, 403, role);
    }

    // Outra organização recebe 404 em simulate e activate
    assert.equal((await post("/api/automations/flows/fl-1/simulate", "OWNER", { texto: "QUERO" }, "org-2")).status, 404);
    assert.equal((await post("/api/automations/flows/fl-1/activate", "OWNER", {}, "org-2")).status, 404);

    // Sem organização recebe 401
    assert.equal((await post("/api/automations/flows/fl-1/activate", "OWNER", {}, "none")).status, 401);

    // CLIENT e COLLABORATOR não simulam (403); apenas OWNER/ADMIN/GESTOR
    for (const role of ["CLIENT", "COLLABORATOR"]) {
      assert.equal((await post("/api/automations/flows/fl-1/simulate", role, { texto: "QUERO" })).status, 403, role);
    }

    // OWNER tentando ativar sem simular -> 409
    const r409 = await post("/api/automations/flows/fl-1/activate", "OWNER", {});
    assert.equal(r409.status, 409);
    const b409 = (await r409.json()) as any;
    assert.equal(b409.code, "SIMULATION_REQUIRED");
    assert.match(b409.error, /simulad/i);

    // GESTOR simula com sucesso -> 200
    const sim = await post("/api/automations/flows/fl-1/simulate", "GESTOR", { texto: "QUERO" });
    assert.equal(sim.status, 200);
    const bSim = (await sim.json()) as any;
    assert.equal(bSim.modo, "simulacao");
    assert.equal(bSim.sucesso, true);
    assert.equal(bSim.liberadoParaAtivar, true);

    // ADMIN ativa após simulação -> 200
    const r200 = await post("/api/automations/flows/fl-1/activate", "ADMIN", {});
    assert.equal(r200.status, 200);
    const b200 = (await r200.json()) as any;
    assert.equal(b200.status, "no_ar");
    assert.equal(b200.exigiuSimulacao, true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("4.8: tetoDiario na publicação (chave ligada): GESTOR recebe 403 e valor fora de 1 a 1000 recebe 400, antes do banco", async () => {
  process.env[CHAVE] = "1";
  const capsAntes = process.env.AUTOMATION_DAILY_CAPS_ENABLED;
  process.env.AUTOMATION_DAILY_CAPS_ENABLED = "1";
  const { db, state } = makeDb();
  const server = makeServer(db).listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const pub = (role: string, tetoDiario: unknown) =>
    fetch(`${base}/api/automations/flows/fl-1/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-role": role },
      body: JSON.stringify({ grafo: grafoGuia, tetoDiario }),
    });
  try {
    const g = await pub("GESTOR", 10);
    assert.equal(g.status, 403);
    assert.equal(((await g.json()) as { code: string }).code, "FLOW_CAP_FORBIDDEN");
    for (const v of [0, 1001, "dez", 2.5]) {
      const r = await pub("OWNER", v);
      assert.equal(r.status, 400, String(v));
      const j = (await r.json()) as { code: string; error: string };
      assert.equal(j.code, "FLOW_CAP_INVALID");
      assert.equal(j.error, "O limite por dia da automação vai de 1 a 1000 mensagens.");
    }
    assert.equal(state.gov.length, 0);
  } finally {
    if (capsAntes === undefined) delete process.env.AUTOMATION_DAILY_CAPS_ENABLED;
    else process.env.AUTOMATION_DAILY_CAPS_ENABLED = capsAntes;
    server.closeAllConnections();
    server.close();
  }
});
