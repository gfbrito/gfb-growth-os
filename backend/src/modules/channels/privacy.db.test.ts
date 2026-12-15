/**
 * LGPD do contato do canal contra o Postgres (IG.4a-l, L902). Linhas por SQL cru.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_ig4al_test node --import tsx --test src/modules/channels/privacy.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const RUN = `ig4al${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const ORG = `${RUN}-org`;
const IGSID = "17841400000001";

type Prisma = (typeof import("../../services/db.js"))["prisma"];
let db: Prisma | null = null;
async function getDb(): Promise<Prisma> {
  if (!db) {
    assertTestDatabase(process.env.DATABASE_URL);
    db = (await import("../../services/db.js")).prisma;
    (await import("../../boot/modules.js")).bootModules();
  }
  return db;
}

let seq = 0;
const id = (t: string) => `${RUN}-${t}-${++seq}`;
const clientes: string[] = [];

async function cliente(): Promise<string> {
  const p = await getDb();
  await p.organization.upsert({ where: { id: ORG }, create: { id: ORG, name: `Org ${RUN}`, slug: ORG }, update: {} });
  const cid = id("cli");
  await p.client.create({ data: { id: cid, organizationId: ORG, name: `Cliente ${cid}`, slug: cid, createdAt: new Date(), updatedAt: new Date() } });
  clientes.push(cid);
  return cid;
}

/** Contato com 2 itens, 1 evento com corpo, 1 execução com 2 passos e 1 supressão. */
async function contato(cid: string, ext = IGSID, opts: { username?: string; leadRef?: string } = {}) {
  const p = await getDb();
  const ca = id("ca");
  const contaExt = `${Date.now()}${++seq}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${ca}, 'instagram', ${contaExt}, ${cid}, ${ORG}, 'CLIENT', 'instagram', 'instagram')`;
  const cc = id("cc");
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, username, lead_ref, updated_at)
    VALUES (${cc}, ${ca}, ${cid}, ${ORG}, 'instagram', ${ext}, ${opts.username ?? null}, ${opts.leadRef ?? null}, now())`;
  const fl = id("fl");
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, name, status, updated_at)
    VALUES (${fl}, ${cid}, ${ORG}, 'Fluxo', 'no_ar', now())`;
  const fv = id("fv");
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash)
    VALUES (${fv}, ${fl}, ${cid}, ${ORG}, 1, 1, '{"nodes":[]}'::jsonb, 'h')`;
  const run = id("run");
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, updated_at)
    VALUES (${run}, ${cid}, ${ORG}, ${fl}, ${fv}, ${ca}, ${cc}, 'esperando', now())`;
  for (const n of ["n1", "n2"]) {
    await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, updated_at)
      VALUES (${run}, ${cid}, ${ORG}, ${n}, 1, ${id("k")}, 'pendente', now())`;
  }
  const [ev] = await p.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, body, body_bytes)
    VALUES ('instagram', ${JSON.stringify({ entry: [{ id: contaExt, texto: "oi" }] })}::jsonb, 10) RETURNING id`;
  for (const k of ["a", "b"]) {
    await p.$executeRaw`INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key)
      VALUES (${ev.id}, 'instagram', ${ca}, ${contaExt}, ${ext}, ${cid}, ${ORG}, 'CLIENT', 'dm', ${id(k)})`;
  }
  await p.$executeRaw`INSERT INTO contact_suppressions (id, channel, scope, organization_id, client_id, contact_hash, origin)
    VALUES (${id("sup")}, 'instagram', 'client', ${ORG}, ${cid}, ${randomBytes(32).toString("hex")}, 'mensagem')`;
  return { ca, cc, run, ev: ev.id };
}

async function retrato(cid: string) {
  const p = await getDb();
  const [r] = await p.$queryRaw<Array<Record<string, number>>>`SELECT
    (SELECT count(*) FROM channel_contacts WHERE client_id = ${cid})::int AS contatos,
    (SELECT count(*) FROM inbound_items WHERE client_id = ${cid})::int AS itens,
    (SELECT count(*) FROM automation_runs WHERE client_id = ${cid})::int AS execucoes,
    (SELECT count(*) FROM automation_run_steps WHERE client_id = ${cid})::int AS passos,
    (SELECT count(*) FROM contact_suppressions WHERE client_id = ${cid})::int AS supressoes`;
  return r;
}

async function corpoVivo(ev: bigint): Promise<boolean> {
  const p = await getDb();
  const [r] = await p.$queryRaw<Array<{ vivo: boolean }>>`SELECT body IS NOT NULL AND body_purged_at IS NULL AS vivo FROM inbound_events WHERE id = ${ev}`;
  return r.vivo;
}

const eventos: bigint[] = [];

after(async () => {
  if (!db) return;
  const p = db;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id = ANY(${clientes})`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id = ANY(${clientes})`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id = ANY(${clientes})`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id = ANY(${clientes})`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE client_id = ANY(${clientes})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos}::bigint[])`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id = ANY(${clientes})`;
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id = ${ORG}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await p.lead.deleteMany({ where: { clientId: { in: clientes } } });
  await p.$executeRaw`DELETE FROM privacy_requests WHERE client_id = ANY(${clientes})`;
  await p.client.deleteMany({ where: { id: { in: clientes } } });
  await p.organization.deleteMany({ where: { id: ORG } });
  await p.$disconnect();
});

const VAZIO = { contatos: 0, itens: 0, execucoes: 0, passos: 0, supressoes: 1 };
const CHEIO = { contatos: 1, itens: 2, execucoes: 1, passos: 2, supressoes: 1 };

test("eraseSubjectByKey pelo IGSID apaga contato, itens, execução e passos; corpo nulo; supressão fica; outro cliente intacto", { skip }, async () => {
  const { eraseSubjectByKey } = await import("../crm/privacy.service.js");
  const x = await cliente();
  const y = await cliente();
  const cx = await contato(x);
  const cy = await contato(y);
  eventos.push(cx.ev, cy.ev);
  assert.deepEqual(await retrato(x), CHEIO);

  const c = await eraseSubjectByKey(x, { channel: "instagram", key: IGSID });

  assert.deepEqual(await retrato(x), VAZIO);
  assert.equal(await corpoVivo(cx.ev), false, "corpo do evento ficou");
  assert.deepEqual(await retrato(y), CHEIO, "o mesmo IGSID no outro cliente foi tocado");
  assert.equal(await corpoVivo(cy.ev), true);
  assert.equal(c["automations.runs"], 1);
  assert.equal(c["automations.steps"], 2);
  assert.equal(c["channels.contacts"], 1);
  assert.equal(c["channels.items"], 2);
  assert.equal(c["channels.eventBodies"], 1);
});

test("eraseSubjectByKey pelo @usuario acha o contato pelo username", { skip }, async () => {
  const { eraseSubjectByKey } = await import("../crm/privacy.service.js");
  const x = await cliente();
  const cx = await contato(x, "17841400000002", { username: "Ana.Teste" });
  eventos.push(cx.ev);
  await eraseSubjectByKey(x, { channel: "instagram", key: "@ana.teste" });
  assert.deepEqual(await retrato(x), VAZIO);
});

test("eraseSubject pelo Lead apaga o contato ligado por lead_ref", { skip }, async () => {
  const p = await getDb();
  const { eraseSubject } = await import("../crm/privacy.service.js");
  const x = await cliente();
  const lead = await p.lead.create({ data: { id: id("lead"), clientId: x, name: "Ana", email: `${RUN}@ex.com`, phone: "+5564999990001", lastSeen: new Date() } });
  const ligado = await contato(x, "17841400000003", { leadRef: lead.id });
  const outro = await contato(x, "17841400000004");
  eventos.push(ligado.ev, outro.ev);

  const c = await eraseSubject(x, lead.id);
  assert.ok(c);
  const [r] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM channel_contacts WHERE id = ${ligado.cc}`;
  assert.equal(r.n, 0, "contato ligado ao Lead ficou");
  assert.equal(await corpoVivo(ligado.ev), false);
  assert.deepEqual(await retrato(x), { ...CHEIO, supressoes: 2 }, "o outro contato do cliente foi tocado");
  assert.equal(await corpoVivo(outro.ev), true);
});

test("eraseClientData do cliente X zera as quatro tabelas dele; Y intacto; supressão fica", { skip }, async () => {
  const { eraseClientData } = await import("../crm/privacy.service.js");
  const x = await cliente();
  const y = await cliente();
  const cx = await contato(x);
  const cy = await contato(y);
  eventos.push(cx.ev, cy.ev);

  const c = await eraseClientData(x);

  assert.deepEqual(await retrato(x), VAZIO);
  assert.equal(await corpoVivo(cx.ev), false);
  assert.deepEqual(await retrato(y), CHEIO);
  assert.equal(await corpoVivo(cy.ev), true);
  assert.equal(c["automations.runs"], 1);
  assert.equal(c["channels.contacts"], 1);
});
