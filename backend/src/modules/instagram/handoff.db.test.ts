/**
 * Handoff com banco: tarefa, avisos em 0 h, 4 h e 20 h, fim da janela, resposta humana, corrida e rollback.
 * Linhas por SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/handoff.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
/** GT.11: clientes e usuários com atribuição ficam no banco (gov_assignments não apaga; FK RESTRICT). */
const g = enabled ? novaFabrica() : null;
const SYS = "_system";
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const mod = () => import("./handoff.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const H = 3600_000;
const at = (ms: number) => new Date(T0.getTime() + ms);

async function limparDados() {
  if (!f) return;
  const p = await db();
  for (const like of [`${f.prefixo}%`, `${g!.prefixo}%`]) {
    await p.$executeRaw`DELETE FROM tasks WHERE client_id LIKE ${like}`;
    await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
    const ev = await p.$queryRaw<Array<{ event_id: bigint }>>`SELECT event_id FROM inbound_items WHERE client_id LIKE ${like}`;
    await p.$executeRaw`DELETE FROM inbound_items WHERE client_id LIKE ${like}`;
    for (const e of ev) await p.$executeRaw`DELETE FROM inbound_events WHERE id = ${e.event_id}`;
  }
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
}

afterEach(async () => {
  if (enabled) await limparDados();
});

after(async () => {
  if (!f) return;
  const p = await db();
  await limparDados();
  for (const like of [`${f.prefixo}%`, `${g!.prefixo}%`]) {
    await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
    await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
    await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
    await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
    await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  }
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

async function ligar() {
  const p = await db();
  if (!sysCriada) {
    const [o] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM organizations WHERE id = ${SYS}`;
    if (!o) {
      await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
      sysCriada = true;
    }
  }
  const value = JSON.stringify({ desligado: false, motivo: "teste", por: "teste", em: T0.toISOString() });
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES (${SYS}, 'automations.run', ${value}::jsonb, now())
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`;
}

type Cen = { cli: string; org: string; conta: string; contaExt: string; contato: string; igsid: string; run: string; gerente: string | null };

/** Cliente, conta, fluxo, contato e uma execução em humano com handoff em T0. */
async function cenario(o: { gerente?: boolean; igsid?: string; status?: string; ultima?: Date | null; handoff?: Date; fab?: ReturnType<typeof novaFabrica> } = {}): Promise<Cen> {
  const p = await db();
  const fab = o.fab ?? f!;
  const org = await fab.organizacao();
  const gerente = o.gerente === false ? null : (await fab.usuario({ role: "GESTOR", clientIds: [], organizationId: org.id })).id;
  const cli = (await fab.cliente(org, gerente ? { managerId: gerente } : {})).id;
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const contaExt = `9${n}${Date.now() % 100000}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  const contato = `${f!.prefixo}-ct-${n}`;
  const igsid = o.igsid ?? `7${n}${Date.now() % 100000}`;
  const run = `${f!.prefixo}-run-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${contaExt}, ${cli}, ${org.id}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli}, ${org.id}, ${conta}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${cli}, ${org.id}, 1, 1, '{}'::jsonb, 'h1', now())`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, username, last_inbound_at)
    VALUES (${contato}, ${conta}, ${cli}, ${org.id}, 'instagram', ${igsid}, 'maria', ${o.ultima === undefined ? T0 : o.ultima}::timestamptz)`;
  const state = JSON.stringify({ evento: { id: "e1", tipo: "mensagem", texto: "quero saber o preço", em: T0.toISOString() } });
  const status = o.status ?? "humano";
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id,
      status, state, handoff_at, finished_at)
    VALUES (${run}, ${cli}, ${org.id}, ${flow}, ${versao}, ${conta}, ${contato}, ${status}, ${state}::jsonb, ${o.handoff ?? T0}, ${T0})`;
  return { cli, org: org.id, conta, contaExt, contato, igsid, run, gerente };
}

/** Eco da conta para o contato, como o webhook grava. */
async function eco(c: Cen, o: { appId?: number; em: Date; igsid?: string }) {
  const p = await db();
  const mid = `mid-${++seq}`;
  const igsid = o.igsid ?? c.igsid;
  const message = { mid, is_echo: true, text: "oi", ...(o.appId ? { app_id: o.appId } : {}) };
  const body = { object: "instagram", entry: [{ id: c.contaExt, time: o.em.getTime(), messaging: [{ sender: { id: c.contaExt }, recipient: { id: igsid }, timestamp: o.em.getTime(), message }] }] };
  const [ev] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, body, body_bytes) VALUES ('instagram', ${JSON.stringify(body)}::jsonb, 100) RETURNING id`;
  await p.$executeRaw`INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id,
      client_id, organization_id, scope, kind, dedupe_key, provider_at)
    VALUES (${ev.id}, 'instagram', ${c.conta}, ${c.contaExt}, ${igsid}, ${c.cli}, ${c.org}, 'CLIENT', 'echo', ${`echo:${mid}`}, ${o.em})`;
}

type Chamada = { evento: string; inp: any };
function notifyFalso() {
  const chamadas: Chamada[] = [];
  const notify = (async (evento: string, inp: any) => {
    chamadas.push({ evento, inp });
    return { sent: 1, failed: 0, removed: 0, recipients: 1, deduped: false };
  }) as any;
  return { chamadas, notify };
}

async function ciclo(agora: Date, notify: unknown, extra: Record<string, unknown> = {}) {
  const { runHandoffOnce } = await mod();
  return runHandoffOnce({ agora, db: await db(), notify: notify as any, ...extra });
}

type Tarefa = { id: string; organization_id: string | null; title: string; description_markdown: string; priority: string; status: string; assigned_user_id: string | null; client_id: string; source: string; source_ref: string; link: string };
async function tarefas(c: Cen): Promise<Tarefa[]> {
  return (await db()).$queryRaw<Tarefa[]>`
    SELECT id, organization_id, title, description_markdown, priority, status, assigned_user_id, client_id, source, source_ref, link
    FROM tasks WHERE source_ref = ${`automation_run:${c.run}`}`;
}
type Run = { status: string; reason: string | null; finished_at: Date | null; state: any };
async function run(c: Cen): Promise<Run> {
  const [r] = await (await db()).$queryRaw<Run[]>`SELECT status, reason, finished_at, state FROM automation_runs WHERE id = ${c.run}`;
  return r;
}
const meus = (ch: Chamada[], c: Cen) => ch.filter((x) => x.inp.dedupe.key.startsWith(`handoff:${c.run}:`));

test("sem resposta: 1 tarefa, NORMAL > HIGH > URGENT, 3 pushes nas horas certas e parada em 24 h (L475)", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const { chamadas, notify } = notifyFalso();
  const prioridades: string[] = [];
  for (const h of [0, 2, 3.98, 4, 10, 20, 23, 24, 30]) {
    await ciclo(at(h * H), notify);
    const t = await tarefas(c);
    assert.equal(t.length, 1, `tarefa em ${h} h`);
    prioridades.push(t[0].priority);
  }
  assert.deepEqual(prioridades, ["NORMAL", "NORMAL", "NORMAL", "HIGH", "HIGH", "URGENT", "URGENT", "URGENT", "URGENT"]);
  const [t] = await tarefas(c);
  assert.equal(t.title, "Responder @maria no Direct");
  assert.match(t.description_markdown, /quero saber o preço/);
  assert.equal(t.link, "https://www.instagram.com/direct/inbox/");
  assert.equal(t.assigned_user_id, c.gerente);
  assert.equal(t.client_id, c.cli);
  assert.equal(t.organization_id, c.org);
  assert.equal(t.source, "SYSTEM");
  const meusPush = meus(chamadas, c);
  assert.deepEqual(meusPush.map((x) => x.inp.dedupe.key), [`handoff:${c.run}:inicial`, `handoff:${c.run}:4h`, `handoff:${c.run}:20h`]);
  assert.ok(meusPush.every((x) => x.evento === "tarefa_atribuida" && x.inp.onlyUserIds?.[0] === c.gerente && x.inp.clientId === c.cli));
  assert.equal(meusPush[2].inp.payload.title, "Conversa fecha em 4 h");
  const r = await run(c);
  assert.equal(r.status, "parada");
  assert.equal(r.reason, "sem resposta da equipe");
  assert.equal(r.finished_at?.toISOString(), T0.toISOString());
  assert.deepEqual(r.state.handoff.avisos, ["inicial", "4h", "20h", "fim"]);
  assert.equal(r.state.evento.texto, "quero saber o preço", "o resto do state fica");
});

test("tarefa DONE às 2 h: zero push depois e execução segue em humano", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const { chamadas, notify } = notifyFalso();
  await ciclo(T0, notify);
  await (await db()).$executeRaw`UPDATE tasks SET status = 'DONE' WHERE source_ref = ${`automation_run:${c.run}`}`;
  for (const h of [4, 20, 24, 30]) await ciclo(at(h * H), notify);
  assert.equal(meus(chamadas, c).length, 1);
  const r = await run(c);
  assert.equal(r.status, "humano");
  assert.equal(r.reason, null);
  assert.deepEqual(r.state.handoff.avisos, ["inicial", "respondida"]);
  assert.equal((await tarefas(c))[0].priority, "NORMAL");
});

test("eco com app_id não conta; eco sem app_id conta; eco antes do handoff não conta", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const { chamadas, notify } = notifyFalso();
  await ciclo(T0, notify);
  await eco(c, { appId: 123, em: at(H) });
  await eco(c, { em: at(-H) });
  await ciclo(at(4 * H), notify);
  assert.equal(meus(chamadas, c).length, 2, "4 h sai: eco de app e eco antigo não são resposta");
  await eco(c, { em: at(5 * H) });
  await ciclo(at(20 * H), notify);
  await ciclo(at(24 * H), notify);
  assert.equal(meus(chamadas, c).length, 2);
  const r = await run(c);
  assert.equal(r.status, "humano");
  assert.deepEqual(r.state.handoff.avisos, ["inicial", "4h", "respondida"]);
});

test("outro cliente: eco no mesmo IGSID de outra conta não conta; execução de outro status não é tocada; sem gerente vai à organização", { skip }, async () => {
  await ligar();
  const a = await cenario();
  const b = await cenario({ igsid: a.igsid, gerente: false });
  const parada = await cenario({ status: "parada" });
  const { chamadas, notify } = notifyFalso();
  await ciclo(T0, notify);
  await eco(b, { em: at(H) });
  await ciclo(at(4 * H), notify);
  assert.equal(meus(chamadas, a).length, 2, "eco de B não responde A");
  assert.equal(meus(chamadas, b).length, 1, "eco de B responde B");
  const pb = meus(chamadas, b)[0].inp;
  assert.equal(pb.onlyUserIds, undefined);
  assert.equal(pb.clientVisible, false);
  assert.equal((await tarefas(b))[0].assigned_user_id, null);
  assert.equal((await tarefas(parada)).length, 0);
  assert.equal(meus(chamadas, parada).length, 0);
  assert.equal((await run(parada)).state.handoff, undefined);
});

test("dois ciclos ao mesmo tempo: 1 tarefa e 1 push", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const { chamadas, notify } = notifyFalso();
  await Promise.all([ciclo(T0, notify), ciclo(T0, notify), ciclo(T0, notify)]);
  assert.equal((await tarefas(c)).length, 1);
  assert.equal(meus(chamadas, c).length, 1);
  await Promise.all([ciclo(at(4 * H), notify), ciclo(at(4 * H), notify)]);
  assert.equal(meus(chamadas, c).length, 2);
});

test("transação desfeita depois de marcar: zero push e nada gravado; o ciclo seguinte refaz", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const { chamadas, notify } = notifyFalso();
  const res = await ciclo(T0, notify, { antesDoCommit: () => { throw new Error("falha simulada"); } });
  assert.ok(!("bloqueado" in res) && res.falhas >= 1);
  assert.equal(meus(chamadas, c).length, 0);
  assert.equal((await tarefas(c)).length, 0);
  assert.equal((await run(c)).state.handoff, undefined);
  await ciclo(T0, notify);
  assert.equal(meus(chamadas, c).length, 1);
  assert.equal((await tarefas(c)).length, 1);
});

test("automations.run ausente: bloqueado e nada muda", { skip }, async () => {
  const c = await cenario();
  const { chamadas, notify } = notifyFalso();
  assert.deepEqual(await ciclo(at(30 * H), notify), { bloqueado: "automations.run" });
  assert.equal(chamadas.length, 0);
  assert.equal((await tarefas(c)).length, 0);
  const r = await run(c);
  assert.equal(r.status, "humano");
  assert.equal(r.state.handoff, undefined);
});

test("janela pela última mensagem: fecha antes de 20 h e vai direto a fim", { skip }, async () => {
  await ligar();
  const c = await cenario({ ultima: at(-10 * H) });
  const { chamadas, notify } = notifyFalso();
  await ciclo(T0, notify);
  await ciclo(at(14 * H), notify);
  assert.equal(meus(chamadas, c).length, 1);
  const r = await run(c);
  assert.equal(r.status, "parada");
  assert.deepEqual(r.state.handoff.avisos, ["inicial", "fim"]);
});

test("lote cheio de execuções esperando entre avisos não segura a nova: ela ganha o inicial no mesmo ciclo", { skip }, async () => {
  await ligar();
  const velha = await cenario();
  const { chamadas, notify } = notifyFalso();
  await ciclo(T0, notify, { lote: 1 });
  assert.equal(meus(chamadas, velha).length, 1);
  const nova = await cenario({ handoff: at(H), ultima: at(H) });
  await ciclo(at(H), notify, { lote: 1 });
  assert.equal(meus(chamadas, nova).length, 1, "a nova recebe o inicial");
  assert.equal((await tarefas(nova)).length, 1);
  assert.equal(meus(chamadas, velha).length, 1, "a velha segue esperando o de 4 h");
  await ciclo(at(4 * H), notify, { lote: 1 });
  assert.equal(meus(chamadas, velha).length, 2, "o de 4 h da velha sai no horário");
});

test("tarefa apagada às 2 h: avisos encerrados no mesmo ciclo, sem push depois", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const { chamadas, notify } = notifyFalso();
  await ciclo(T0, notify);
  await (await db()).$executeRaw`UPDATE tasks SET deleted_at = ${at(2 * H)} WHERE source_ref = ${`automation_run:${c.run}`}`;
  await ciclo(at(2 * H), notify);
  assert.deepEqual((await run(c)).state.handoff.avisos, ["inicial", "respondida"]);
  for (const h of [4, 20, 24]) await ciclo(at(h * H), notify);
  assert.equal(meus(chamadas, c).length, 1);
  assert.equal((await run(c)).status, "humano");
});

// ---------------------------------------------------------------------------
// GT.11: GOV_ASSIGNMENT_READ_ENABLED (desligada = clients.manager_id; ligada = titular vigente)
// ---------------------------------------------------------------------------
const CHAVES_GOV = ["GOV_ASSIGNMENT_READ_ENABLED", "GOV_ASSIGNMENT_WRITE_ENABLED", "GOV_AUDIT_PERSIST_ENABLED"] as const;
const ORIGINAL_GOV = Object.fromEntries(CHAVES_GOV.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of CHAVES_GOV) {
    if (ORIGINAL_GOV[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL_GOV[k];
  }
});
function leitura(ligada: boolean): void {
  if (ligada) process.env.GOV_ASSIGNMENT_READ_ENABLED = "1";
  else delete process.env.GOV_ASSIGNMENT_READ_ENABLED;
}

/** Execução de um cliente próprio, com o handoff no futuro (a atribuição criada agora já vale nele). */
async function cenarioGov(gerente = true) {
  const quando = new Date(Date.now() + 60_000);
  const c = await cenario({ fab: g!, gerente, handoff: quando, ultima: quando });
  const dono = await g!.usuario({ role: "OWNER", clientIds: [], organizationId: c.org });
  const outro = await g!.usuario({ role: "GESTOR", clientIds: [], organizationId: c.org });
  process.env.GOV_ASSIGNMENT_WRITE_ENABLED = "1";
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const s = await import("../governance/atribuicao.js");
  const ator = { userId: dono.id, role: "OWNER", organizationId: c.org, requestId: "req-gt11" };
  const titular = async (userId: string, expectedTitularId: string | null) =>
    (await s.trocarTitular(await db(), ator, { clientId: c.cli, userId, expectedTitularId, motivo: "inicio_atendimento" })).atribuicao.id;
  return { c, s, ator, titular, outro: outro.id as string, em: (ms: number) => new Date(quando.getTime() + ms) };
}

test("GT.11 paridade: dados batendo, tarefa e push vão à mesma pessoa com a chave desligada e ligada", { skip }, async () => {
  await ligar();
  for (const ligada of [false, true]) {
    const k = await cenarioGov();
    await k.titular(k.c.gerente!, null); // escrita dupla: manager_id e gov_assignments iguais
    leitura(ligada);
    const { chamadas, notify } = notifyFalso();
    await ciclo(k.em(0), notify);
    await ciclo(k.em(4 * H), notify);
    assert.equal((await tarefas(k.c))[0].assigned_user_id, k.c.gerente, `ligada=${ligada}`);
    assert.deepEqual(meus(chamadas, k.c).map((x) => x.inp.onlyUserIds), [[k.c.gerente], [k.c.gerente]], `ligada=${ligada}`);
  }
});

test("GT.11: dados divergentes, desligada lê manager_id e ligada lê o titular vigente", { skip }, async () => {
  await ligar();
  for (const ligada of [false, true]) {
    const k = await cenarioGov();
    await k.titular(k.outro, null);
    await (await db()).$executeRaw`UPDATE clients SET manager_id = ${k.c.gerente} WHERE id = ${k.c.cli}`;
    leitura(ligada);
    const { chamadas, notify } = notifyFalso();
    await ciclo(k.em(0), notify);
    const esperado = ligada ? k.outro : k.c.gerente;
    assert.equal((await tarefas(k.c))[0].assigned_user_id, esperado, `ligada=${ligada}`);
    assert.deepEqual(meus(chamadas, k.c)[0].inp.onlyUserIds, [esperado], `ligada=${ligada}`);
  }
});

test("GT.11 ligada: cliente sem titular fica com a tarefa sem responsável e não cai no manager_id", { skip }, async () => {
  await ligar();
  const k = await cenarioGov(); // manager_id preenchido, sem atribuição
  leitura(true);
  const { chamadas, notify } = notifyFalso();
  await ciclo(k.em(0), notify);
  assert.equal((await tarefas(k.c))[0].assigned_user_id, null);
  const [push] = meus(chamadas, k.c);
  assert.equal(push.inp.onlyUserIds, undefined, "mesma regra de cliente sem gestor");
  assert.equal(push.inp.clientVisible, false);
});

test("GT.11 ligada: depois da transferência o push de 4 h vai ao titular novo, não ao substituto (T10 parcial)", { skip }, async () => {
  await ligar();
  const k = await cenarioGov();
  const primeira = await k.titular(k.c.gerente!, null);
  leitura(true);
  const { chamadas, notify } = notifyFalso();
  await ciclo(k.em(0), notify);
  await k.titular(k.outro, primeira);
  const sub = await g!.usuario({ role: "GESTOR", clientIds: [], organizationId: k.c.org });
  await k.s.designarSubstituto(await db(), k.ator, { clientId: k.c.cli, userId: sub.id, validUntil: k.em(30 * H), motivo: "ferias" });
  await ciclo(k.em(4 * H), notify);
  assert.deepEqual(meus(chamadas, k.c).map((x) => x.inp.onlyUserIds), [[k.c.gerente], [k.outro]]);
  assert.equal((await tarefas(k.c))[0].assigned_user_id, k.c.gerente, "a tarefa já criada não muda de responsável (igual a hoje)");
});
