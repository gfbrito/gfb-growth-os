/**
 * V3.11a: conta oficial ganha token (só enc:v3) e situação. Só SQL cru.
 * Ids e waba_id são falsos de propósito; nenhum token real.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v311a${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const COLUNAS = ["access_token", "token_updated_at", "status", "status_reason"];
const CHECKS = ["whatsapp_cloud_accounts_status_chk", "whatsapp_cloud_accounts_token_v3_chk"];

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}
const f = enabled ? novaFabrica() : null;

after(async () => {
  if (!enabled) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  await p.$disconnect();
});

let n = 0;
async function insere(token: string | null, status: string | null = null): Promise<void> {
  const p = await db();
  const cli = await f!.cliente();
  const i = ++n, ca = `${RUN}-ca-${i}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${ca}, 'whatsapp', ${`${RUN}-num-${i}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, access_token, status, updated_at)
    VALUES (${`${RUN}-wa-${i}`}, ${ca}, ${`waba-teste-${RUN}-${i}`}, ${token}, ${status}, now())`;
}
const recusa = (nome: string) => new RegExp(`23514[\\s\\S]*${nome}`);

test("token em texto puro, enc:v1 ou enc:v2 recusado pelo banco", { skip }, async () => {
  const puro = "EAA" + randomBytes(12).toString("hex");
  for (const t of [puro, "enc:v2:abc:def", "enc:v1:abc"]) {
    await assert.rejects(insere(t), recusa("whatsapp_cloud_accounts_token_v3_chk"));
  }
});
test("token enc:v3 e token nulo aceitos", { skip }, async () => {
  await insere("enc:v3:chave-teste:abc:def");
  await insere(null);
});
test("status fora da lista recusado; CONNECTED e nulo aceitos", { skip }, async () => {
  await assert.rejects(insere(null, "ATIVO"), recusa("whatsapp_cloud_accounts_status_chk"));
  await insere(null, "CONNECTED");
  await insere(null, null);
});
test("os dois CHECKs ficam NOT VALID", { skip }, async () => {
  const p = await db();
  const rows = await p.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT conname, convalidated FROM pg_constraint WHERE conname = ANY(${CHECKS}) ORDER BY conname`;
  assert.deepEqual(rows, CHECKS.map(conname => ({ conname, convalidated: false })));
});
test("as quatro colunas são anuláveis e sem default", { skip }, async () => {
  const p = await db();
  const rows = await p.$queryRaw<Array<{ column_name: string; is_nullable: string; column_default: string | null }>>`
    SELECT column_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_name = 'whatsapp_cloud_accounts' AND column_name = ANY(${COLUNAS}) ORDER BY column_name`;
  assert.deepEqual(rows, [...COLUNAS].sort().map(column_name => ({ column_name, is_nullable: "YES", column_default: null })));
});
