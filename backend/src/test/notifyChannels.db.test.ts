/**
 * 0.12c: ads_leads.notify_channels (jsonb anulável, sem default). Só SQL cru:
 * o cliente Prisma gerado é compartilhado e pode não ter a coluna.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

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

test("ads_leads.notify_channels é jsonb, anulável e sem default", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const linhas = await prisma.$queryRaw<Array<{ data_type: string; is_nullable: string; column_default: string | null }>>`
    SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ads_leads' AND column_name = 'notify_channels'`;
  assert.equal(linhas.length, 1, "coluna ads_leads.notify_channels não existe");
  assert.deepEqual(linhas[0], { data_type: "jsonb", is_nullable: "YES", column_default: null });
});

test("grava e lê o estado por destino; lead sem estado lê null", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const cli = await f!.cliente();
  const comEstado = `${f!.prefixo}-lead-1`;
  const semEstado = `${f!.prefixo}-lead-2`;
  const estado = { whatsapp: { status: "SENT", em: "2026-12-13T10:00:00Z" } };

  await prisma.$executeRaw`
    INSERT INTO ads_leads (client_id, id, form_id, created_time)
    VALUES (${cli.id}, ${comEstado}, 'form-teste', now()), (${cli.id}, ${semEstado}, 'form-teste', now())`;
  await prisma.$executeRaw`
    UPDATE ads_leads SET notify_channels = ${JSON.stringify(estado)}::jsonb
    WHERE client_id = ${cli.id} AND id = ${comEstado}`;

  const lidas = await prisma.$queryRaw<Array<{ id: string; notify_channels: unknown }>>`
    SELECT id, notify_channels FROM ads_leads WHERE client_id = ${cli.id} ORDER BY id`;
  assert.deepEqual(lidas, [
    { id: comEstado, notify_channels: estado },
    { id: semEstado, notify_channels: null },
  ]);
});
