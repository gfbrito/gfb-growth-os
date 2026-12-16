/**
 * 1.24 com banco: aceite de risco do QR em governance_events, por número e sem duplicar.
 * governance_events não deixa apagar: as linhas ficam, com target de prefixo único.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/whatsapp/qrRiskAcceptance.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM whatsapp_instances WHERE id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

const { QR_RISCO_VERSAO, postQrRisk, getQrRisk, requireQrRiskAccepted } = await import("./qrRiskAcceptance.js");

let n = 0;
async function chip(clientId: string | null, organizationId: string | null): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-qr-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, organization_id, scope)
    VALUES (${id}, ${clientId}, ${id}, ${id}, ${organizationId}, ${clientId ? "CLIENT" : "AGENCY_SHARED"})`;
  return id;
}

async function chamar(h: (req: never, res: never, next: () => void) => Promise<void>, req: Record<string, unknown>) {
  const out = { status: 200, body: undefined as any, next: false };
  const res = {
    status(c: number) { out.status = c; return res; },
    json(b: unknown) { out.body = b; return res; },
  };
  await h(req as never, res as never, () => { out.next = true; });
  return out;
}

async function linhas(instanceKey: string) {
  const p = await db();
  return p.$queryRaw<Array<{ kind: string; target: string; actor_user_id: string; organization_id: string; client_id: string | null; versao: string; motivo: string; approval_via: string }>>`
    SELECT kind, target, actor_user_id, organization_id, client_id, after->>'versao' AS versao, motivo, approval_via
      FROM governance_events WHERE target = ${`qr_risco:${instanceKey}`}`;
}

test("aceite grava uma linha, repetido não duplica, chip A não libera o B, outra organização dá 404", { skip }, async () => {
  const orgA = await f!.organizacao();
  const orgB = await f!.organizacao();
  const cliA = await f!.cliente(orgA);
  const cliB = await f!.cliente(orgB);
  const chipA = await chip(cliA.id, null);
  const chipA2 = await chip(null, orgA.id);
  const chipB = await chip(cliB.id, null);
  const dono = { id: `${f!.prefixo}-dono`, role: "OWNER", organizationId: orgA.id, access: null };
  const corpo = { versao: QR_RISCO_VERSAO };

  const r1 = await chamar(postQrRisk, { params: { instanceKey: chipA }, user: dono, body: corpo });
  assert.equal(r1.status, 201);
  const r2 = await chamar(postQrRisk, { params: { instanceKey: chipA }, user: dono, body: corpo });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.aceitoEm, r1.body.aceitoEm);

  assert.deepEqual(await linhas(chipA), [{
    kind: "aprovacao",
    target: `qr_risco:${chipA}`,
    actor_user_id: dono.id,
    organization_id: orgA.id,
    client_id: cliA.id,
    versao: QR_RISCO_VERSAO,
    motivo: "Aceite de risco da conexão por QR",
    approval_via: "atestado_admin",
  }]);

  const antes = process.env.WHATSAPP_QR_RISK_GATE_ENABLED;
  process.env.WHATSAPP_QR_RISK_GATE_ENABLED = "1";
  try {
    assert.equal((await chamar(requireQrRiskAccepted, { params: { instanceKey: chipA }, user: dono })).next, true);
    const semAceite = await chamar(requireQrRiskAccepted, { params: { instanceKey: chipA2 }, user: dono });
    assert.equal(semAceite.status, 409);
    assert.equal(semAceite.next, false);
    assert.equal((await chamar(requireQrRiskAccepted, { params: { instanceKey: chipB }, user: dono })).status, 404);
  } finally {
    if (antes === undefined) delete process.env.WHATSAPP_QR_RISK_GATE_ENABLED;
    else process.env.WHATSAPP_QR_RISK_GATE_ENABLED = antes;
  }

  const outra = await chamar(postQrRisk, { params: { instanceKey: chipB }, user: dono, body: corpo });
  assert.equal(outra.status, 404);
  assert.deepEqual(await linhas(chipB), []);
  assert.equal((await chamar(getQrRisk, { params: { instanceKey: chipB }, user: dono })).status, 404);

  const g = await chamar(getQrRisk, { params: { instanceKey: chipA2 }, user: dono });
  assert.deepEqual([g.body.aceito, g.body.podeAceitar], [false, true]);
});

test("dois aceites juntos do mesmo número gravam uma linha só", { skip }, async () => {
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const k = await chip(cli.id, null);
  const dono = { id: `${f!.prefixo}-dono2`, role: "OWNER", organizationId: org.id, access: null };
  const rs = await Promise.all([1, 2, 3].map(() => chamar(postQrRisk, { params: { instanceKey: k }, user: dono, body: { versao: QR_RISCO_VERSAO } })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal((await linhas(k)).length, 1);
});
