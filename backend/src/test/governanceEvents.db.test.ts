/**
 * E-GOV: governance_events é só de inserção (gatilho recusa UPDATE, DELETE e TRUNCATE) e tem CHECKs.
 * Só SQL cru. As linhas ficam no banco de teste (a tabela não deixa apagar): target com prefixo único.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const PREFIXO = `egov${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const MSG = /governance_events é só de inserção/;

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../services/db.js");
  await prisma.$disconnect();
});

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

async function inserir(campos: { kind: string; motivo: string; approvalVia?: string | null; target: string }) {
  const prisma = await db();
  const linhas = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO governance_events (kind, target, motivo, approval_via, before, after)
    VALUES (${campos.kind}, ${campos.target}, ${campos.motivo}, ${campos.approvalVia ?? null},
            '{"desligado":false}'::jsonb, '{"desligado":true}'::jsonb)
    RETURNING id`;
  return linhas[0].id;
}

test("INSERT funciona e devolve o id; UPDATE, DELETE e TRUNCATE falham e a linha fica", { skip }, async () => {
  const prisma = await db();
  const target = `${PREFIXO}-sends.all`;
  const id = await inserir({ kind: "switch", target, motivo: "teste" });
  assert.equal(typeof id, "bigint");

  await assert.rejects(prisma.$executeRaw`UPDATE governance_events SET motivo = 'mudou' WHERE id = ${id}`, MSG);
  await assert.rejects(prisma.$executeRaw`DELETE FROM governance_events WHERE id = ${id}`, MSG);
  await assert.rejects(prisma.$executeRawUnsafe("TRUNCATE governance_events"), MSG);

  const lidas = await prisma.$queryRaw<Array<{ kind: string; target: string; motivo: string; client_id: string | null }>>`
    SELECT kind, target, motivo, client_id FROM governance_events WHERE id = ${id}`;
  assert.deepEqual(lidas, [{ kind: "switch", target, motivo: "teste", client_id: null }]);
});

test("aceita approval_via dos 3 valores e recusa motivo vazio, kind e approval_via fora da lista", { skip }, async () => {
  for (const via of ["cliente_na_tela", "atestado_admin", "autoaprovado_master"]) {
    await inserir({ kind: "aprovacao", target: `${PREFIXO}-ok-${via}`, motivo: "ok", approvalVia: via });
  }
  await assert.rejects(inserir({ kind: "switch", target: `${PREFIXO}-x1`, motivo: "  " }), /governance_events_motivo_v2_chk/);
  await assert.rejects(inserir({ kind: "outro", target: `${PREFIXO}-x2`, motivo: "teste" }), /governance_events_kind_v2_chk/);
  await assert.rejects(
    inserir({ kind: "switch", target: `${PREFIXO}-x3`, motivo: "teste", approvalVia: "qualquer" }),
    /governance_events_approval_via_chk/,
  );
});

test("pg_trigger tem os dois gatilhos e não há FK para clients", { skip }, async () => {
  const prisma = await db();
  const gatilhos = await prisma.$queryRaw<Array<{ tgname: string }>>`
    SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relname = 'governance_events' AND NOT t.tgisinternal ORDER BY t.tgname`;
  assert.deepEqual(gatilhos.map((g) => g.tgname), ["governance_events_no_truncate", "governance_events_no_update_delete"]);

  const fks = await prisma.$queryRaw<Array<{ conname: string }>>`
    SELECT k.conname FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relname = 'governance_events' AND k.contype = 'f'`;
  assert.deepEqual(fks, []);
});
