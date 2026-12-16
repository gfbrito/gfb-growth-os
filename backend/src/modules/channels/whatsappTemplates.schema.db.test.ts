/**
 * V3.14a migração: whatsapp_templates por conta oficial, único por (conta, nome, idioma),
 * conta, organização e cliente com FK RESTRICT. Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v314am${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const f = enabled ? novaFabrica() : null;

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  await prisma.$executeRaw`DELETE FROM whatsapp_templates WHERE id LIKE ${`${RUN}%`}`;
  await prisma.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  await prisma.$disconnect();
});

test("whatsapp_templates: único por conta, nome e idioma; conta, organização e cliente presos (RESTRICT)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const cli = await f!.cliente();
  const ca = `${RUN}-ca`;
  const wa = `${RUN}-wa`;
  await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${ca}, 'whatsapp', ${`${RUN}-num`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await prisma.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, updated_at) VALUES (${wa}, ${ca}, now())`;

  const base = {
    organizationId: cli.organizationId as string,
    clientId: cli.id,
    whatsappCloudAccountId: wa,
    name: "aviso_novo_lead",
    category: "UTILITY",
    status: "APPROVED",
    contentHash: "h1",
    syncedAt: new Date(),
  };
  const row = await prisma.whatsAppTemplate.create({ data: { ...base, id: `${RUN}-t1`, language: "pt_BR" } });
  assert.equal(row.version, 1);
  assert.deepEqual(row.components, []);
  assert.deepEqual(row.parameterSpec, []);
  assert.equal(row.missingSince, null);
  // mesmo nome em outro idioma entra; mesmo nome e idioma não
  await prisma.whatsAppTemplate.create({ data: { ...base, id: `${RUN}-t2`, language: "en_US" } });
  await assert.rejects(prisma.whatsAppTemplate.create({ data: { ...base, id: `${RUN}-t3`, language: "pt_BR" } }));

  const fks = await prisma.$queryRaw<Array<{ conname: string; confdeltype: string }>>`
    SELECT conname, confdeltype::text FROM pg_constraint
    WHERE conrelid = 'whatsapp_templates'::regclass AND contype = 'f' ORDER BY conname`;
  assert.deepEqual(
    fks.map((r) => [r.conname, r.confdeltype]),
    [
      ["whatsapp_templates_client_id_fkey", "r"],
      ["whatsapp_templates_organization_id_fkey", "r"],
      ["whatsapp_templates_whatsapp_cloud_account_id_fkey", "r"],
    ],
  );
  await assert.rejects(prisma.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id = ${wa}`);
});
