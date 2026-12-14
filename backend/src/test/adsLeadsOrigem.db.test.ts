/**
 * V2b: ads_leads.received_via, webhook_received_at e kick_arm (anuláveis, sem default, CHECK NOT VALID).
 * Só SQL cru: o cliente Prisma gerado é compartilhado e pode não ter as colunas.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import type { Col } from "../modules/traffic/traffic.sync.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = enabled ? novaFabrica() : null;
after(async () => {
  if (!f) return;
  const { prisma } = await import("../services/db.js");
  await prisma.$executeRaw`DELETE FROM ads_leads WHERE id LIKE ${f.prefixo + "%"}`;
  await f.limpar();
  await prisma.$disconnect();
});

test("as três colunas existem, anuláveis e sem default", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const linhas = await prisma.$queryRaw<Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>>`
    SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ads_leads'
      AND column_name IN ('received_via', 'webhook_received_at', 'kick_arm')
    ORDER BY column_name`;
  assert.deepEqual(linhas, [
    { column_name: "kick_arm", data_type: "text", is_nullable: "YES", column_default: null },
    { column_name: "received_via", data_type: "text", is_nullable: "YES", column_default: null },
    { column_name: "webhook_received_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
  ]);
});

test("CHECK aceita webhook/busca e A/B; recusa outros valores", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const cli = await f!.cliente();
  const ok = `${f!.prefixo}-ok`;

  await prisma.$executeRaw`
    INSERT INTO ads_leads (client_id, id, form_id, created_time, received_via, webhook_received_at, kick_arm)
    VALUES (${cli.id}, ${ok}, 'form-teste', now(), 'webhook', now(), 'A'),
           (${cli.id}, ${ok + "-b"}, 'form-teste', now(), 'busca', NULL, 'B')`;
  const lidas = await prisma.$queryRaw<Array<{ received_via: string; kick_arm: string }>>`
    SELECT received_via, kick_arm FROM ads_leads WHERE client_id = ${cli.id} AND id IN (${ok}, ${ok + "-b"}) ORDER BY id`;
  assert.deepEqual(lidas, [
    { received_via: "webhook", kick_arm: "A" },
    { received_via: "busca", kick_arm: "B" },
  ]);

  await assert.rejects(
    prisma.$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, received_via)
      VALUES (${cli.id}, ${f!.prefixo + "-via"}, 'form-teste', now(), 'outro')`,
    /ads_leads_received_via_chk/,
  );
  await assert.rejects(
    prisma.$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, kick_arm)
      VALUES (${cli.id}, ${f!.prefixo + "-arm"}, 'form-teste', now(), 'C')`,
    /ads_leads_kick_arm_chk/,
  );
  await assert.rejects(
    prisma.$executeRaw`UPDATE ads_leads SET kick_arm = 'C' WHERE client_id = ${cli.id} AND id = ${ok}`,
    /ads_leads_kick_arm_chk/,
  );
});

test("as duas CHECK entram NOT VALID", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const linhas = await prisma.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT k.conname, k.convalidated FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relname = 'ads_leads' AND k.conname IN ('ads_leads_kick_arm_chk', 'ads_leads_received_via_chk')
    ORDER BY k.conname`;
  assert.deepEqual(linhas, [
    { conname: "ads_leads_kick_arm_chk", convalidated: false },
    { conname: "ads_leads_received_via_chk", convalidated: false },
  ]);
});

test("lead gravado por upsertLeadRows (caminho de hoje) fica com as três nulas", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const { upsertLeadRows } = await import("../modules/traffic/traffic.sync.js");
  const cli = await f!.cliente();
  const id = `${f!.prefixo}-busca`;
  const cols: Col[] = [{ name: "client_id" }, { name: "id" }, { name: "form_id" }, { name: "created_time", cast: "timestamptz" }];

  await upsertLeadRows(cli.id, cols, [[cli.id, id, "form-teste", new Date("2026-01-01T10:00:00Z")]]);
  await upsertLeadRows(cli.id, cols, [[cli.id, id, "form-teste", new Date("2026-01-01T10:00:00Z")]]);

  const lidas = await prisma.$queryRaw<Array<{ received_via: string | null; webhook_received_at: Date | null; kick_arm: string | null }>>`
    SELECT received_via, webhook_received_at, kick_arm FROM ads_leads WHERE client_id = ${cli.id} AND id = ${id}`;
  assert.deepEqual(lidas, [{ received_via: null, webhook_received_at: null, kick_arm: null }]);
});
