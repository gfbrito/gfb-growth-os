/**
 * 1.24 sem banco: a chave desligada não toca no banco; ligada, o QR só sai com o aceite da versão vigente.
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { QrRiskDb } from "./qrRiskAcceptance.js";

// access.ts → auth.ts → env: valores falsos, sem banco nem rede
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { QR_RISCO_TEXTO, QR_RISCO_VERSAO, qrRiskHandlers } = await import("./qrRiskAcceptance.js");

const ORIGINAL = process.env.WHATSAPP_QR_RISK_GATE_ENABLED;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.WHATSAPP_QR_RISK_GATE_ENABLED;
  else process.env.WHATSAPP_QR_RISK_GATE_ENABLED = ORIGINAL;
});

/** Banco falso: chips por chave e aceites gravados como { target, versao }. */
function bancoFalso(p: { chips?: Record<string, { org: string; clientId: string | null }>; aceites?: Array<{ target: string; versao: string }> } = {}) {
  const chips = p.chips ?? {};
  const aceites = p.aceites ?? [];
  const consultas: string[] = [];
  const db = {
    async $queryRaw(strings: TemplateStringsArray, ...v: unknown[]) {
      const sql = strings.join("?");
      consultas.push(sql);
      if (sql.includes("FROM whatsapp_instances")) {
        const c = chips[v[0] as string];
        return c && c.org === v[1] ? [{ client_id: c.clientId, org: c.org }] : [];
      }
      if (sql.includes("SELECT created_at FROM governance_events")) {
        return aceites.some((a) => a.target === v[0] && a.versao === v[1]) ? [{ created_at: new Date("2026-12-15T10:00:00Z") }] : [];
      }
      if (sql.includes("INSERT INTO governance_events")) {
        aceites.push({ target: v[3] as string, versao: JSON.parse(v[4] as string).versao });
        return [{ created_at: new Date("2026-12-15T11:00:00Z") }];
      }
      return [];
    },
    async $transaction(fn: (tx: unknown) => Promise<unknown>) {
      return fn(db);
    },
  };
  return { db: db as unknown as QrRiskDb, consultas, aceites };
}

function chamar(h: (req: never, res: never, next: () => void) => Promise<void>, req: Record<string, unknown>) {
  const out = { status: 200, body: undefined as any, next: false };
  const res = {
    status(c: number) { out.status = c; return res; },
    json(b: unknown) { out.body = b; return res; },
  };
  return h(req as never, res as never, () => { out.next = true; }).then(() => out);
}

const dono = { id: "u1", role: "OWNER", organizationId: "org1", access: null };
const admin = { ...dono, role: "ADMIN" };
const CHIPS = { k1: { org: "org1", clientId: "c1" }, k2: { org: "org1", clientId: "c1" }, kOutra: { org: "org2", clientId: "c9" } };

test("chave ausente: next() sem consultar o banco", async () => {
  delete process.env.WHATSAPP_QR_RISK_GATE_ENABLED;
  const b = bancoFalso({ chips: CHIPS });
  const h = qrRiskHandlers(b.db);
  const out = await chamar(h.requireQrRiskAccepted, { params: { instanceKey: "k1" }, user: dono });
  assert.equal(out.next, true);
  assert.equal(b.consultas.length, 0);
});

test("chave diferente de \"1\" também deixa passar", async () => {
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "true";
  const b = bancoFalso({ chips: CHIPS });
  const out = await chamar(qrRiskHandlers(b.db).requireQrRiskAccepted, { params: { instanceKey: "k1" }, user: dono });
  assert.equal(out.next, true);
});

test("chave \"1\" sem aceite: 409 com versão e texto", async () => {
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "1";
  const b = bancoFalso({ chips: CHIPS });
  const out = await chamar(qrRiskHandlers(b.db).requireQrRiskAccepted, { params: { instanceKey: "k1" }, user: dono });
  assert.equal(out.next, false);
  assert.equal(out.status, 409);
  assert.equal(out.body.code, "QR_RISCO_SEM_ACEITE");
  assert.equal(out.body.versao, QR_RISCO_VERSAO);
  assert.equal(out.body.texto, QR_RISCO_TEXTO);
});

test("chave \"1\" com aceite da versão vigente: next()", async () => {
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "1";
  const b = bancoFalso({ chips: CHIPS, aceites: [{ target: "qr_risco:k1", versao: QR_RISCO_VERSAO }] });
  const out = await chamar(qrRiskHandlers(b.db).requireQrRiskAccepted, { params: { instanceKey: "k1" }, user: admin });
  assert.equal(out.next, true);
});

test("aceite de versão antiga não vale", async () => {
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "1";
  const b = bancoFalso({ chips: CHIPS, aceites: [{ target: "qr_risco:k1", versao: "2026-01-01" }] });
  const out = await chamar(qrRiskHandlers(b.db).requireQrRiskAccepted, { params: { instanceKey: "k1" }, user: dono });
  assert.equal(out.status, 409);
  assert.equal(out.next, false);
});

test("sem instanceKey: 400 QR_RISCO_SEM_NUMERO", async () => {
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "1";
  const b = bancoFalso({ chips: CHIPS });
  const out = await chamar(qrRiskHandlers(b.db).requireQrRiskAccepted, { params: {}, user: dono });
  assert.equal(out.status, 400);
  assert.equal(out.body.code, "QR_RISCO_SEM_NUMERO");
  assert.equal(out.next, false);
});

test("chip de outra organização ou cliente fora do access: 404", async () => {
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "1";
  const b = bancoFalso({ chips: CHIPS });
  const h = qrRiskHandlers(b.db);
  assert.equal((await chamar(h.requireQrRiskAccepted, { params: { instanceKey: "kOutra" }, user: dono })).status, 404);
  const restrito = { ...admin, role: "GESTOR", access: { c2: ["whatsapp"] } };
  assert.equal((await chamar(h.getQrRisk, { params: { instanceKey: "k1" }, user: restrito })).status, 404);
});

test("POST de ADMIN dá 403 e não grava", async () => {
  const b = bancoFalso({ chips: CHIPS });
  const out = await chamar(qrRiskHandlers(b.db).postQrRisk, { params: { instanceKey: "k1" }, user: admin, body: { versao: QR_RISCO_VERSAO } });
  assert.equal(out.status, 403);
  assert.equal(b.aceites.length, 0);
});

test("POST do OWNER: versão diferente dá 409; a vigente grava uma vez e libera só aquele número", async () => {
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "1";
  const b = bancoFalso({ chips: CHIPS });
  const h = qrRiskHandlers(b.db);
  const velha = await chamar(h.postQrRisk, { params: { instanceKey: "k1" }, user: dono, body: { versao: "x" } });
  assert.equal(velha.status, 409);
  assert.equal(velha.body.code, "QR_RISCO_VERSAO_ANTIGA");

  const ok = await chamar(h.postQrRisk, { params: { instanceKey: "k1" }, user: dono, body: { versao: QR_RISCO_VERSAO } });
  assert.equal(ok.status, 201);
  const de_novo = await chamar(h.postQrRisk, { params: { instanceKey: "k1" }, user: dono, body: { versao: QR_RISCO_VERSAO } });
  assert.equal(de_novo.status, 200);
  assert.deepEqual(b.aceites, [{ target: "qr_risco:k1", versao: QR_RISCO_VERSAO }]);

  assert.equal((await chamar(h.requireQrRiskAccepted, { params: { instanceKey: "k1" }, user: dono })).next, true);
  assert.equal((await chamar(h.requireQrRiskAccepted, { params: { instanceKey: "k2" }, user: dono })).status, 409);
});

test("GET mostra aceito e podeAceitar só para o OWNER", async () => {
  const b = bancoFalso({ chips: CHIPS, aceites: [{ target: "qr_risco:k1", versao: QR_RISCO_VERSAO }] });
  const h = qrRiskHandlers(b.db);
  const d = await chamar(h.getQrRisk, { params: { instanceKey: "k1" }, user: dono });
  assert.equal(d.body.aceito, true);
  assert.equal(d.body.podeAceitar, true);
  assert.equal(typeof d.body.aceitoEm, "string");
  const a = await chamar(h.getQrRisk, { params: { instanceKey: "k2" }, user: admin });
  assert.deepEqual([a.body.aceito, a.body.aceitoEm, a.body.podeAceitar], [false, null, false]);
});
