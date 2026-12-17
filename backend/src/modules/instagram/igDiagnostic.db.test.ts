/** IG.1b com banco: o retrato é só do cliente pedido, acha a primeira automação publicada e não vaza token. Pula sem ALLOW_DB_TESTS=1. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
let f: ReturnType<typeof novaFabrica> | undefined;
let seq = 0;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!enabled || !f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_stores WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

async function cliente(opts: { publicado?: Date; tokenValido?: boolean } = {}) {
  const p = await db();
  f ??= novaFabrica(p as any);
  const cli: any = await f.cliente();
  const n = ++seq;
  const conta = `${f.prefixo}-ca-${n}`;
  const ext = `178416000${String(n).padStart(6, "0")}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook')`;
  await p.$executeRaw`INSERT INTO organic_stores (client_id, ig_user_id, data, updated_at, token_is_valid, token_checked_at)
    VALUES (${cli.id}, ${ext}, '{}'::jsonb, now(), ${opts.tokenValido ?? true}, now())`;
  if (opts.publicado) {
    const fl = `${f.prefixo}-fl-${n}`;
    await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
      VALUES (${fl}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
    await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
      VALUES (${fl + "-v"}, ${fl}, ${cli.id}, ${cli.organizationId}, 1, 1, '{}'::jsonb, 'h', ${opts.publicado})`;
  }
  return { cli, ext };
}

test("diagnóstico só enxerga o cliente pedido e acha a primeira automação publicada", { skip }, async () => {
  const p = await db();
  const { diagnosticoConexaoIg } = await import("./igDiagnostic.js");
  const a = await cliente({ publicado: new Date(Date.now() - 86_400_000) });
  const b = await cliente({ tokenValido: false });
  const da = await diagnosticoConexaoIg(p, a.cli.id);
  const db_ = await diagnosticoConexaoIg(p, b.cli.id);
  assert.ok(da && db_);
  assert.deepEqual(da.contas.map((c) => c.id), [a.ext]);
  assert.deepEqual(db_.contas.map((c) => c.id), [b.ext]);
  assert.ok(da.metricaConexao.primeiraAutomacaoEm);
  assert.equal(db_.metricaConexao.primeiraAutomacaoEm, null);
  assert.equal(JSON.stringify(da).includes(b.ext), false);
});

test("cliente inexistente devolve null e a resposta não traz campo de token", { skip }, async () => {
  const p = await db();
  const { diagnosticoConexaoIg } = await import("./igDiagnostic.js");
  assert.equal(await diagnosticoConexaoIg(p, "nao-existe"), null);
  const a = await cliente();
  const txt = JSON.stringify(await diagnosticoConexaoIg(p, a.cli.id));
  assert.doesNotMatch(txt, /metaToken|access_token|EAA[A-Za-z0-9]{10}/);
});
