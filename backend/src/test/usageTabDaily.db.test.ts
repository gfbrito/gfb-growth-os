/**
 * V0-e: users.last_login_at e usage_tab_daily (só schema; nada grava até a V0-c).
 * Só SQL cru: o cliente Prisma gerado é compartilhado e pode não ter a tabela.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM usage_tab_daily WHERE organization_id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

test("users.last_login_at existe, é anulável, sem default; usuário novo fica nulo", { skip }, async () => {
  const p = await db();
  const [c] = await p.$queryRaw<Array<{ data_type: string; is_nullable: string; column_default: string | null }>>`
    SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_name = 'users' AND column_name = 'last_login_at'`;
  assert.deepEqual(c, { data_type: "timestamp with time zone", is_nullable: "YES", column_default: null });
  const u = await f!.usuario({ role: "GESTOR", clientIds: [] });
  const [r] = await p.$queryRaw<Array<{ last_login_at: Date | null }>>`SELECT last_login_at FROM users WHERE id = ${u.id}`;
  assert.equal(r.last_login_at, null);
});

async function abrir(org: string, cli: string | null, role: string, tab: string, opens = 1): Promise<void> {
  const p = await db();
  if (cli) {
    await p.$executeRaw`INSERT INTO usage_tab_daily (day, organization_id, client_id, role, tab, opens, updated_at)
      VALUES (CURRENT_DATE, ${org}, ${cli}, ${role}, ${tab}, ${opens}, now())
      ON CONFLICT (day, organization_id, client_id, role, tab) WHERE client_id IS NOT NULL
      DO UPDATE SET opens = usage_tab_daily.opens + 1`;
  } else {
    await p.$executeRaw`INSERT INTO usage_tab_daily (day, organization_id, client_id, role, tab, opens, updated_at)
      VALUES (CURRENT_DATE, ${org}, NULL, ${role}, ${tab}, ${opens}, now())
      ON CONFLICT (day, organization_id, role, tab) WHERE client_id IS NULL
      DO UPDATE SET opens = usage_tab_daily.opens + 1`;
  }
}

test("um contador por dia, organização, cliente, papel e aba (com e sem cliente)", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  await abrir(cli.organizationId, cli.id, "GESTOR", "tarefas");
  await abrir(cli.organizationId, cli.id, "GESTOR", "tarefas");
  await abrir(cli.organizationId, null, "GESTOR", "tarefas");
  await abrir(cli.organizationId, null, "GESTOR", "tarefas");
  const rows = await p.$queryRaw<Array<{ client_id: string | null; opens: number }>>`
    SELECT client_id, opens FROM usage_tab_daily WHERE organization_id = ${cli.organizationId} ORDER BY client_id NULLS LAST`;
  assert.deepEqual(rows, [{ client_id: cli.id, opens: 2 }, { client_id: null, opens: 2 }]);
  // outro papel ou outra aba vira outra linha
  await abrir(cli.organizationId, null, "OWNER", "tarefas");
  await abrir(cli.organizationId, null, "GESTOR", "relatorios");
  const [t] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM usage_tab_daily WHERE organization_id = ${cli.organizationId}`;
  assert.equal(t.n, 4);
});

test("CHECKs: papel, aba e opens inválidos falham", { skip }, async () => {
  const cli = await f!.cliente();
  await assert.rejects(abrir(cli.organizationId, null, "OUTRO", "tarefas"), /usage_tab_daily_role_chk/);
  await assert.rejects(abrir(cli.organizationId, null, "OWNER", "Texto Livre"), /usage_tab_daily_tab_chk/);
  await assert.rejects(abrir(cli.organizationId, null, "OWNER", "a".repeat(41)), /usage_tab_daily_tab_chk/);
  await assert.rejects(abrir(cli.organizationId, null, "OWNER", "tarefas", -1), /usage_tab_daily_opens_chk/);
});

test("FKs: organização e cliente inexistentes falham", { skip }, async () => {
  const cli = await f!.cliente();
  await assert.rejects(abrir(`${f!.prefixo}-nao`, null, "OWNER", "tarefas"), /usage_tab_daily_organization_id_fkey/);
  await assert.rejects(abrir(cli.organizationId, `${f!.prefixo}-nao`, "OWNER", "tarefas"), /usage_tab_daily_client_id_fkey/);
});

test("só contagens: sem user_id nem coluna de texto livre", { skip }, async () => {
  const p = await db();
  const cols = await p.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name FROM information_schema.columns WHERE table_name = 'usage_tab_daily' ORDER BY column_name`;
  assert.deepEqual(cols.map((c) => c.column_name), ["client_id", "created_at", "day", "id", "opens", "organization_id", "role", "tab", "updated_at"]);
  const livres = await p.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name FROM information_schema.columns WHERE table_name = 'usage_tab_daily' AND data_type IN ('text','jsonb','json') AND column_name NOT IN ('role','tab','organization_id','client_id')`;
  assert.deepEqual(livres, []);
});
