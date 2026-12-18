/**
 * 6.10 contra o Postgres: o titular com sugestões de IA. A exportação traz as sugestões (texto, data, estado,
 * inclusive o texto editado); a exclusão não deixa texto dele em tabela nenhuma; outro cliente e outro titular
 * do mesmo cliente ficam intactos; ai_usage (só custo) fica.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;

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

const MARCA = "zq6ten"; // texto do titular: só ele carrega esta marca
const OUTRA = "yq6ten"; // texto de outro titular, no mesmo cliente
const DE_B = "xq6ten"; // texto do cliente B
const agora = new Date("2026-12-10T12:00:00.000Z");

after(async () => {
  if (!f || !db) return;
  await db.$executeRaw`DELETE FROM ai_suggestions WHERE id LIKE ${`${f.prefixo}%`}`;
  await db.$executeRaw`DELETE FROM ai_usage WHERE client_id LIKE ${`${f.prefixo}%`}`;
  await db.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${`${f.prefixo}%`}`;
  await db.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await db.$disconnect();
});

async function sugestao(p: Prisma, P: string, id: string, org: string, cli: string, extra: Record<string, unknown>) {
  return p.aiSuggestion.create({
    data: {
      id: `${P}-${id}`, organizationId: org, clientId: cli, type: "LEAD_QUALIFICATION", model: "m",
      inputTokens: 10, outputTokens: 5, costUsd: "0.0001", createdAt: agora, ...extra,
    } as any,
  });
}

let T = 0;
async function montar(p: Prisma) {
  const P = `${f!.prefixo}-r${++T}`;
  const org = await f!.organizacao();
  const a = await f!.cliente(org);
  const b = await f!.cliente(org);
  const lead = await f!.lead(a, { name: "Titular Teste", phone: "5564999990101" });
  const outro = await f!.lead(a, { name: "Outro Teste", phone: "5564999990102" });
  const leadB = await f!.lead(b, { name: "Titular B", phone: "5564999990101" }); // mesmo telefone, outro cliente
  const conta = `${P}-ca`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${`${P}-ext`}, ${a.id}, ${org.id}, 'CLIENT', 'instagram', 'instagram')`;
  const contato = await p.channelContact.create({
    data: { id: `${P}-cc`, channelAccountId: conta, clientId: a.id, organizationId: org.id, channel: "instagram", externalId: "17841400000101", leadRef: lead.id },
  });
  // do titular: por lead (editada), por lead (pendente), só por contato de canal
  await sugestao(p, P, "s1", org.id, a.id, { leadId: lead.id, inputSummary: `${MARCA} pediu preço`, output: `${MARCA} sugestão`, status: "EDITED", editedOutput: `${MARCA} texto editado`, reviewedAt: agora });
  await sugestao(p, P, "s2", org.id, a.id, { leadId: lead.id, inputSummary: `${MARCA} entrada`, output: `${MARCA} saída` });
  await sugestao(p, P, "s3", org.id, a.id, { channelContactId: contato.id, type: "INSTAGRAM_COMMENT_REPLY", inputSummary: `${MARCA} comentário`, output: `${MARCA} resposta`, status: "APPROVED" });
  // de outros: outro titular do mesmo cliente, e o cliente B
  await sugestao(p, P, "o1", org.id, a.id, { leadId: outro.id, inputSummary: OUTRA, output: OUTRA, editedOutput: OUTRA, status: "EDITED" });
  await sugestao(p, P, "b1", org.id, b.id, { leadId: leadB.id, inputSummary: DE_B, output: DE_B, editedOutput: DE_B, status: "EDITED" });
  await p.aiUsage.createMany({
    data: [a, b].map((c) => ({ organizationId: org.id, clientId: c.id, month: new Date("2026-12-01"), inputTokens: 30n, outputTokens: 15n, costUsd: "0.0003" })),
  });
  return { P, org, a, b, lead, outro, leadB, contato };
}

async function comTexto(p: Prisma, P: string, marca: string): Promise<number> {
  const like = `%${marca}%`;
  const [r] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM ai_suggestions
    WHERE id LIKE ${`${P}-%`} AND (input_summary LIKE ${like} OR output LIKE ${like} OR edited_output LIKE ${like})`;
  return r.n;
}

test("6.10: exportação do titular traz as sugestões de IA e só as dele", { skip }, async () => {
  const p = await getDb();
  const { exportSubject } = await import("./privacy.service.js");
  const m = await montar(p);
  const out = (await exportSubject(m.a.id, m.lead.id)) as { sugestoesDeIa: Array<Record<string, any>> };
  assert.equal(out.sugestoesDeIa.length, 3, "2 pelo lead e 1 pelo contato de canal");
  assert.deepEqual(out.sugestoesDeIa.map((s) => s.id).sort(), ["s1", "s2", "s3"].map((x) => `${m.P}-${x}`));
  const editada = out.sugestoesDeIa.find((s) => s.id.endsWith("-s1"))!;
  assert.equal(editada.estado, "EDITED");
  assert.equal(editada.textoEditado, `${MARCA} texto editado`);
  assert.equal(editada.textoSugerido, `${MARCA} sugestão`);
  assert.equal(editada.entrada, `${MARCA} pediu preço`);
  assert.ok(editada.criadaEm instanceof Date && editada.revisadaEm instanceof Date);
  assert.ok(!("reviewedById" in editada) && !("costUsd" in editada), "sem id interno nem custo");
  const json = JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  assert.ok(!json.includes(OUTRA) && !json.includes(DE_B), "sugestão de outro titular ou cliente na exportação");
  const reg = await p.privacyRequest.findFirst({ where: { clientId: m.a.id, kind: "exportar_titular" } as any });
  assert.ok(reg, "pedido registrado");
});

test("6.10: exclusão do titular não deixa texto dele; o resto fica", { skip }, async () => {
  const p = await getDb();
  const { eraseSubject } = await import("./privacy.service.js");
  const m = await montar(p);
  assert.equal(await comTexto(p, m.P, MARCA) >= 3, true);
  const c = await eraseSubject(m.a.id, m.lead.id);
  assert.ok(c);
  assert.equal(c.aiSuggestions, 3);
  assert.equal(await comTexto(p, m.P, MARCA), 0, "texto do titular (inclusive editedOutput) ficou em ai_suggestions");
  assert.equal(await p.aiSuggestion.count({ where: { OR: [{ leadId: m.lead.id }, { channelContactId: m.contato.id }] } }), 0);
  // isolamento: outro titular do mesmo cliente e o cliente B
  assert.equal(await p.aiSuggestion.count({ where: { id: `${m.P}-o1`, editedOutput: OUTRA } }), 1);
  assert.equal(await p.aiSuggestion.count({ where: { id: `${m.P}-b1`, editedOutput: DE_B, leadId: m.leadB.id } }), 1);
  assert.equal(await p.lead.count({ where: { id: m.leadB.id } }), 1);
  // custo agregado fica, dos dois clientes
  assert.equal(await p.aiUsage.count({ where: { clientId: { in: [m.a.id, m.b.id] } } }), 2);
  // o registro do pedido não leva texto
  const [reg] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM privacy_requests pr WHERE pr.client_id = ${m.a.id} AND row_to_json(pr)::text LIKE ${`%${MARCA}%`}`;
  assert.equal(reg.n, 0);
});

test("6.10: exclusão pela chave do canal apaga a sugestão do contato sem lead", { skip }, async () => {
  const p = await getDb();
  const { eraseSubjectByKey } = await import("./privacy.service.js");
  const m = await montar(p);
  await p.channelContact.update({ where: { id: m.contato.id }, data: { leadRef: null } });
  await p.aiSuggestion.deleteMany({ where: { leadId: m.lead.id } }); // sobra só a do contato
  const c = await eraseSubjectByKey(m.a.id, { channel: "instagram", key: "17841400000101" });
  assert.equal(c.aiSuggestions, 1);
  assert.equal(await p.aiSuggestion.count({ where: { channelContactId: m.contato.id } }), 0);
  assert.equal(await p.aiSuggestion.count({ where: { id: `${m.P}-o1` } }), 1);
  assert.equal(await p.aiSuggestion.count({ where: { id: `${m.P}-b1` } }), 1);
});

test("6.10: offboarding do cliente apaga as sugestões dele e não toca o outro cliente", { skip }, async () => {
  const p = await getDb();
  const { eraseClientData } = await import("./privacy.service.js");
  const m = await montar(p);
  const c = await eraseClientData(m.a.id);
  assert.ok(c.aiSuggestions >= 4);
  assert.equal(await p.aiSuggestion.count({ where: { clientId: m.a.id } }), 0);
  assert.equal(await p.aiSuggestion.count({ where: { id: `${m.P}-b1`, editedOutput: DE_B } }), 1);
  assert.equal(await p.aiUsage.count({ where: { clientId: m.a.id } }), 1, "custo agregado fica");
});
