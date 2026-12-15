/**
 * V3.3-b: lerChipConta lê as colunas da V3.2 de verdade (SQL cru; fora do cliente gerado).
 * As verificações olham só as linhas com o prefixo da fábrica.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { lerChipConta } from "./chipGateway.js";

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
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM whatsapp_instances WHERE id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${like}`;
  await f.limpar();
  await p.$disconnect();
});

test("lerChipConta: conta ativa, conta released, chip sem conta e chip que não existe", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const pre = f!.prefixo;

  const conta = async (id: string, status: string) =>
    p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, released_at, meta_app_key, login_type)
      VALUES (${id}, 'whatsapp', ${id}, ${cli.id}, ${org.id}, 'CLIENT', ${status}, ${status === "released" ? new Date() : null}, 'nenhum', 'evolution')`;
  const chip = async (id: string, contaId: string | null, provider: string | null, orgId: string | null) =>
    p.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, provider, organization_id, channel_account_id)
      VALUES (${id}, ${cli.id}, ${id}, ${id}, ${provider}, ${orgId}, ${contaId})`;

  await conta(`${pre}-ca-ativa`, "active");
  await conta(`${pre}-ca-solta`, "released");
  await chip(`${pre}-chip-ativa`, `${pre}-ca-ativa`, "evolution", org.id);
  await chip(`${pre}-chip-solta`, `${pre}-ca-solta`, "evogo", null);
  await chip(`${pre}-chip-sem`, null, null, null);

  assert.deepEqual(await lerChipConta(p, `${pre}-chip-ativa`), {
    client_id: cli.id, provider: "evolution", organization_id: org.id, channel_account_id: `${pre}-ca-ativa`, conta_org: org.id, conta_status: "active",
  });
  assert.deepEqual(await lerChipConta(p, `${pre}-chip-solta`), {
    client_id: cli.id, provider: "evogo", organization_id: null, channel_account_id: `${pre}-ca-solta`, conta_org: org.id, conta_status: "released",
  });
  assert.deepEqual(await lerChipConta(p, `${pre}-chip-sem`), {
    client_id: cli.id, provider: null, organization_id: null, channel_account_id: null, conta_org: null, conta_status: null,
  });
  assert.equal(await lerChipConta(p, `${pre}-chip-nao-existe`), null);
});
