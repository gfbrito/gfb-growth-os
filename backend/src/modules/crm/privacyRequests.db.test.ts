/**
 * 0.29-s: as 4 funções de LGPD gravam o pedido em privacy_requests (Postgres real).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_029s_test node --import tsx --test src/modules/crm/privacyRequests.db.test.ts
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
  await f.limpar();
  await (await db()).$disconnect();
});

interface Linha {
  kind: string;
  organization_id: string;
  subject_ref: string | null;
  status: string;
  completed_at: Date | null;
  requested_by_user_id: string | null;
  result: Record<string, unknown>;
  segundos: number;
}

async function linhas(clientId: string): Promise<Linha[]> {
  const p = await db();
  return p.$queryRaw<Linha[]>`
    SELECT kind, organization_id, subject_ref, status, completed_at, requested_by_user_id, result,
      extract(epoch FROM due_at - requested_at)::int AS segundos
    FROM privacy_requests WHERE client_id = ${clientId} ORDER BY created_at, id`;
}

function confere(l: Linha, kind: string, org: string, subjectRef: string | null, pii: string[]): void {
  assert.equal(l.kind, kind);
  assert.equal(l.organization_id, org);
  assert.equal(l.subject_ref, subjectRef);
  assert.equal(l.status, "concluido");
  assert.ok(l.completed_at instanceof Date);
  assert.equal(l.requested_by_user_id, null);
  assert.equal(l.segundos, 15 * 86_400);
  assert.ok(Object.values(l.result).every((v) => typeof v === "number"), JSON.stringify(l.result));
  const txt = JSON.stringify(l);
  for (const x of pii) assert.ok(!txt.includes(x), `dado pessoal na linha: ${x}`);
}

test("as 4 funções gravam 1 linha cada, com prazo de 15 dias e organização certa; outro cliente sem linha", { skip }, async () => {
  const { eraseSubject, eraseSubjectByKey, exportSubject, eraseClientData } = await import("./privacy.service.js");
  const x = await f!.cliente();
  const y = await f!.cliente();
  const a = await f!.lead(x);
  const b = await f!.lead(x);
  await f!.lead(y);
  const pii = [a.email, a.phone, b.email, b.phone];

  assert.ok(await exportSubject(x.id, a.id));
  assert.ok(await eraseSubject(x.id, a.id));
  await eraseSubjectByKey(x.id, { channel: "whatsapp", key: b.phone });
  await eraseClientData(x.id);

  const ls = await linhas(x.id);
  assert.deepEqual(ls.map((l) => l.kind), ["exportar_titular", "apagar_titular", "apagar_titular", "apagar_cliente"]);
  confere(ls[0], "exportar_titular", x.organizationId, a.id, pii);
  confere(ls[1], "apagar_titular", x.organizationId, a.id, pii);
  confere(ls[2], "apagar_titular", x.organizationId, b.id, pii);
  confere(ls[3], "apagar_cliente", x.organizationId, null, pii);
  assert.equal(ls[0].result.pedidos, 0);
  assert.equal(ls[1].result.leads, 1);
  assert.equal(ls[2].result.leads, 1);
  assert.deepEqual(await linhas(y.id), []);
});

test("titular não achado não grava", { skip }, async () => {
  const { eraseSubject, exportSubject } = await import("./privacy.service.js");
  const x = await f!.cliente();
  assert.equal(await eraseSubject(x.id, `${f!.prefixo}-nao-existe`), null);
  assert.equal(await exportSubject(x.id, `${f!.prefixo}-nao-existe`), null);
  assert.deepEqual(await linhas(x.id), []);
});
