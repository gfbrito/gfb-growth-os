/** IG.6b-a com banco: pausa, eventos, status e markTokenInvalid. Pula sem ALLOW_DB_TESTS=1. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const CHAVE = "IG_CONNECTION_PAUSE_ENABLED";
let f: ReturnType<typeof novaFabrica> | undefined;
let seq = 0;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
async function mod() {
  return import("./igConnection.js");
}

after(async () => {
  if (!enabled || !f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM organic_stores WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

async function cenario(statuses: string[], canal = "instagram") {
  const p = await db();
  f ??= novaFabrica(p as any);
  const cli: any = await f.cliente();
  const n = ++seq;
  const conta = `${f.prefixo}-ca-${n}`;
  const ext = `178415000${String(n).padStart(6, "0")}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, ${canal}, ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook')`;
  await p.$executeRaw`INSERT INTO organic_stores (client_id, ig_user_id, data, updated_at, token_is_valid)
    VALUES (${cli.id}, ${ext}, '{}'::jsonb, now(), true)`;
  const flows: string[] = [];
  for (const [i, st] of statuses.entries()) {
    const id = `${f.prefixo}-fl-${n}-${i}`;
    await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
      VALUES (${id}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', ${st})`;
    flows.push(id);
  }
  return { cli, flows };
}
const statusDe = async (id: string) => ((await (await db()).$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_flows WHERE id = ${id}`)[0].status);
const eventos = async (clientId: string) =>
  (await db()).$queryRaw<Array<{ kind: string; target: string; motivo: string; before: any; after: any; actor_user_id: string | null }>>`
    SELECT kind, target, motivo, before, after, actor_user_id FROM governance_events WHERE client_id = ${clientId} ORDER BY id`;

test("pausa os no_ar, grava os eventos, repetir não faz nada, outro cliente fica", { skip }, async () => {
  process.env[CHAVE] = "1";
  const { pauseIgAutomationsForDisconnect, igConnectionStatus } = await mod();
  const p = await db();
  const a = await cenario(["no_ar", "no_ar", "rascunho"]);
  const b = await cenario(["no_ar"]);
  const n = await pauseIgAutomationsForDisconnect(p, { clientId: a.cli.id, motivo: "token inválido", agora: new Date() });
  assert.equal(n, 2);
  assert.deepEqual([await statusDe(a.flows[0]), await statusDe(a.flows[1]), await statusDe(a.flows[2])], ["pausada", "pausada", "rascunho"]);
  const ev = await eventos(a.cli.id);
  assert.equal(ev.length, 2);
  for (const e of ev) {
    assert.equal(e.kind, "pausa");
    assert.equal(e.motivo, "conta desconectada: token inválido");
    assert.deepEqual(e.before, { status: "no_ar" });
    assert.deepEqual(e.after, { status: "pausada" });
    assert.equal(e.actor_user_id, null);
  }
  assert.deepEqual(ev.map((e) => e.target).sort(), [a.flows[0], a.flows[1]].sort());
  assert.equal(await pauseIgAutomationsForDisconnect(p, { clientId: a.cli.id, motivo: "token inválido", agora: new Date() }), 0);
  assert.equal((await eventos(a.cli.id)).length, 2);
  assert.equal(await statusDe(b.flows[0]), "no_ar");

  await p.$executeRaw`UPDATE organic_stores SET token_is_valid = false, token_checked_at = now() WHERE client_id = ${a.cli.id}`;
  const st = await igConnectionStatus(p, a.cli.id);
  assert.equal(st.situacao, "desconectada");
  assert.equal(st.fluxosPausadosPorConexao, 2);
  assert.ok(st.desde);
  await p.$executeRaw`UPDATE organic_stores SET token_is_valid = true WHERE client_id = ${a.cli.id}`;
  const st2 = await igConnectionStatus(p, a.cli.id);
  assert.equal(st2.situacao, "conectada");
  assert.equal(st2.fluxosPausadosPorConexao, 2);
  assert.equal(await statusDe(a.flows[0]), "pausada");
  // religar a mão tira o fluxo da contagem
  await p.$executeRaw`UPDATE automation_flows SET status = 'no_ar' WHERE id = ${a.flows[0]}`;
  assert.equal((await igConnectionStatus(p, a.cli.id)).fluxosPausadosPorConexao, 1);
  delete process.env[CHAVE];
});

test("conta que não é instagram não é pausada; cliente sem token verificado é sem_verificacao", { skip }, async () => {
  process.env[CHAVE] = "1";
  const { pauseIgAutomationsForDisconnect, igConnectionStatus } = await mod();
  const p = await db();
  const c = await cenario(["no_ar"], "whatsapp");
  assert.equal(await pauseIgAutomationsForDisconnect(p, { clientId: c.cli.id, motivo: "x", agora: new Date() }), 0);
  assert.equal(await statusDe(c.flows[0]), "no_ar");
  await p.$executeRaw`UPDATE organic_stores SET token_is_valid = NULL WHERE client_id = ${c.cli.id}`;
  assert.equal((await igConnectionStatus(p, c.cli.id)).situacao, "sem_verificacao");
  delete process.env[CHAVE];
});

test("markTokenInvalid: com a chave ligada pausa e avisa; desligada não faz nada", { skip }, async () => {
  const { markTokenInvalid } = await import("../organic/organic.graph.js");
  const avisos: Array<[string, number]> = [];
  const espiao = async (id: string, n: number) => void avisos.push([id, n]);

  process.env[CHAVE] = "1";
  const a = await cenario(["no_ar", "rascunho"]);
  await markTokenInvalid(a.cli.id, "token expirado", { notify: espiao });
  assert.equal(await statusDe(a.flows[0]), "pausada");
  assert.equal(await statusDe(a.flows[1]), "rascunho");
  assert.deepEqual(avisos, [[a.cli.id, 1]]);
  assert.equal((await eventos(a.cli.id)).length, 1);

  delete process.env[CHAVE];
  const b = await cenario(["no_ar"]);
  await markTokenInvalid(b.cli.id, "token expirado", { notify: espiao });
  assert.equal(await statusDe(b.flows[0]), "no_ar");
  assert.equal((await eventos(b.cli.id)).length, 0);
  assert.equal(avisos.length, 1);
});
