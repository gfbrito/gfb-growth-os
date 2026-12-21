/**
 * 1C.3 sem banco: código, hash, leitura do corpo, papéis, conferência do debug_token, portas e limites das rotas.
 *   cd backend && node --import tsx --test src/modules/whatsapp/connectionStart.test.ts
 */
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  ESCOPOS_EXIGIDOS, conferirAutorizacao, gerarCodigo, hashCodigo, lerCodigo, lerCodigoMeta, lerIdMeta, podeConectar,
} from "./connectionStart.js";
import { MetaNaoConfigurada, portaFalsa, portaMeta, portaNaoConfigurada, usarPortaMeta, type TrocaMeta } from "./conexaoMeta.porta.js";

test("código: 43 caracteres base64url, aleatório, e o hash é o SHA-256 em hex", () => {
  const vistos = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const { codigo, hash } = gerarCodigo();
    assert.match(codigo, /^[A-Za-z0-9_-]{43}$/);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(hash, createHash("sha256").update(codigo).digest("hex"));
    assert.notEqual(hash, codigo);
    assert.ok(!vistos.has(codigo));
    vistos.add(codigo);
  }
  assert.equal(hashCodigo("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("leitura do corpo: código, ids da Meta e código da Meta", () => {
  const { codigo } = gerarCodigo();
  assert.equal(lerCodigo(codigo), codigo);
  for (const ruim of [undefined, null, 1, "", codigo.slice(1), `${codigo}x`, `${codigo.slice(1)}=`, `${codigo.slice(1)} `]) {
    assert.equal(lerCodigo(ruim), null, String(ruim));
  }
  assert.equal(lerIdMeta("123456"), "123456");
  assert.equal(lerIdMeta(" 42 "), "42");
  assert.equal(lerIdMeta(42), "42");
  for (const ruim of ["", "12a", "-1", "1".repeat(33), 0, 1.5, null, {}]) assert.equal(lerIdMeta(ruim), null, String(ruim));
  assert.equal(lerCodigoMeta("AQB-x_1"), "AQB-x_1");
  for (const ruim of ["", "a b", "x".repeat(2049), 5, null]) assert.equal(lerCodigoMeta(ruim), null, String(ruim));
});

test("papéis (D13 provisória): só OWNER, ADMIN e SUPER_ADMIN sem lista de clientes", () => {
  assert.equal(podeConectar({ role: "OWNER", access: null }), true);
  assert.equal(podeConectar({ role: "ADMIN", access: null }), true);
  assert.equal(podeConectar({ role: "SUPER_ADMIN", access: null }), true);
  for (const role of ["GESTOR", "CLIENT", "COLLABORATOR"]) {
    assert.equal(podeConectar({ role, access: { c1: ["whatsapp"] } }), false, role);
    assert.equal(podeConectar({ role, access: null }), false, `${role} sem access`);
  }
  assert.equal(podeConectar({ role: "OWNER", access: { c1: [] } }), false, "OWNER restrito não conecta");
  assert.equal(podeConectar(undefined), false);
});

const troca = (o: Partial<TrocaMeta["debug"]> = {}, token = "tok"): TrocaMeta => ({
  accessToken: token,
  debug: {
    appId: "app-1",
    isValid: true,
    granularScopes: ESCOPOS_EXIGIDOS.map((scope) => ({ scope, targetIds: ["111"] })),
    ...o,
  },
});

test("debug_token: válido, do app e com a WABA nos dois escopos", () => {
  assert.equal(conferirAutorizacao(troca(), "app-1", "111"), null);
  assert.equal(conferirAutorizacao(troca({ isValid: false }), "app-1", "111"), "TOKEN_INVALIDO");
  assert.equal(conferirAutorizacao(troca({}, ""), "app-1", "111"), "TOKEN_INVALIDO");
  assert.equal(conferirAutorizacao(troca({ appId: "outro" }), "app-1", "111"), "APP_DIFERENTE");
  assert.equal(conferirAutorizacao(troca(), "", "111"), "APP_DIFERENTE", "porta sem app nunca aceita");
  assert.equal(conferirAutorizacao(troca(), "app-1", "222"), "ESCOPO_SEM_WABA");
  const soUm = troca({ granularScopes: [{ scope: "whatsapp_business_management", targetIds: ["111"] }] });
  assert.equal(conferirAutorizacao(soUm, "app-1", "111"), "ESCOPO_SEM_WABA", "falta whatsapp_business_messaging");
  const misturado = troca({ granularScopes: [
    { scope: "whatsapp_business_management", targetIds: ["111"] },
    { scope: "whatsapp_business_messaging", targetIds: ["222"] },
  ] });
  assert.equal(conferirAutorizacao(misturado, "app-1", "111"), "ESCOPO_SEM_WABA");
});

test("porta: padrão recusa sem chamar a Meta; a falsa responde pelo mapa; usarPortaMeta troca e devolve a anterior", async () => {
  assert.equal(portaMeta(), portaNaoConfigurada);
  await assert.rejects(portaNaoConfigurada.trocarCodigo("x"), MetaNaoConfigurada);
  await assert.rejects(portaNaoConfigurada.numerosDaWaba("t", "1"), MetaNaoConfigurada);
  const falsa = portaFalsa({ trocas: { ok: troca() }, numeros: { "111": ["999"] } });
  assert.deepEqual(await falsa.trocarCodigo("ok"), troca());
  await assert.rejects(falsa.trocarCodigo("ruim"));
  assert.deepEqual(await falsa.numerosDaWaba("tok", "111"), ["999"]);
  await assert.rejects(falsa.numerosDaWaba("tok", "222"));
  assert.deepEqual(falsa.chamadas, ["trocar:ok", "trocar:ruim", "numeros:111", "numeros:222"]);
  const antes = usarPortaMeta(falsa);
  try {
    assert.equal(antes, portaNaoConfigurada);
    assert.equal(portaMeta(), falsa);
  } finally {
    usarPortaMeta(antes);
  }
});

test("rotas: papel antes do limite e 429 por usuário, sem tocar no banco", async () => {
  const { whatsappConnectionRouter } = await import("../../routes/whatsappConnection.routes.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers["x-role"] ?? "OWNER");
    (req as any).user = { id: `u-${role}`, role, organizationId: "org-1", access: role === "GESTOR" ? { c1: ["whatsapp"] } : null };
    (req as any).log = { info() {}, warn() {}, error() {} };
    next();
  });
  app.use(whatsappConnectionRouter({
    startPorUsuario: 2, startPorOrganizacao: 100, startPorIp: 100,
    completePorUsuario: 2, completePorOrganizacao: 100, completePorIp: 100,
  }));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, role = "OWNER") => {
      const r = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json", "x-role": role }, body: "{}" });
      return { status: r.status, code: ((await r.json()) as { code?: string }).code };
    };
    for (const path of ["/api/whatsapp/connection/start", "/api/whatsapp/connection/complete"]) {
      for (let i = 0; i < 4; i++) assert.deepEqual(await post(path, "GESTOR"), { status: 403, code: "FORBIDDEN_ROLE" });
      const esperado = path.endsWith("start") ? "MISSING_CLIENT" : "CODIGO_INVALIDO";
      assert.deepEqual(await post(path), { status: 400, code: esperado });
      assert.deepEqual(await post(path), { status: 400, code: esperado });
      assert.deepEqual(await post(path), { status: 429, code: "RATE_LIMIT" });
      assert.deepEqual(await post(path, "ADMIN"), { status: 400, code: esperado }, "outro usuário tem a própria cota");
    }
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
});
