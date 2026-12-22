/**
 * GT.4 (GOV-06): ensureSystemTask com responsável e prazo opcionais.
 * Sem os campos, igual a antes (sem responsável, prazo hoje). Com eles, o responsável
 * precisa ser da organização do cliente. Duas chamadas com o mesmo sourceRef dão uma tarefa só.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const skip = process.env.ALLOW_DB_TESTS !== "1" || !process.env.DATABASE_URL?.includes("_test");
const base = { area: "META_ADS", priority: "HIGH", title: "Tarefa GT.4" } as const;

async function carregar() {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, todayDate } = await import("../../services/db.js");
  const { ensureSystemTask } = await import("./systemTasks.service.js");
  return { prisma, todayDate, ensureSystemTask, f: novaFabrica() };
}

test("sem responsável e sem prazo: igual a antes (sem dono, prazo hoje)", { skip }, async () => {
  const { prisma, todayDate, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  const t = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: `${f.prefixo}-gov:a` });
  const row = await prisma.task.findUniqueOrThrow({ where: { id: t.id } });
  assert.equal(row.assignedUserId, null);
  assert.equal(row.dueDate, todayDate());
});

test("com responsável da organização e prazo: a tarefa nasce com os dois", { skip }, async () => {
  const { prisma, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cli.organizationId });
  const t = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: `${f.prefixo}-gov:b`, assignedUserId: u.id, dueDate: "2030-01-15" });
  const row = await prisma.task.findUniqueOrThrow({ where: { id: t.id } });
  assert.equal(row.assignedUserId, u.id);
  assert.equal(row.dueDate, "2030-01-15");
  assert.equal(t.assignedUserId, u.id);
});

test("responsável de outra organização: tarefa sem responsável, prazo mantido, log sem dado pessoal", { skip }, async () => {
  const { prisma, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  const outra = await f.cliente();
  const estranho = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: outra.organizationId });
  const { logger } = await import("../../utils/logger.js");
  const logs: unknown[][] = [];
  const orig = logger.warn;
  (logger as any).warn = (...a: unknown[]) => { logs.push(a); };
  let t;
  try {
    t = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: `${f.prefixo}-gov:c`, assignedUserId: estranho.id, dueDate: "2030-02-01" });
  } finally {
    (logger as any).warn = orig;
  }
  const row = await prisma.task.findUniqueOrThrow({ where: { id: t.id } });
  assert.equal(row.assignedUserId, null);
  assert.equal(row.dueDate, "2030-02-01");
  assert.equal(logs.length, 1);
  const texto = JSON.stringify(logs[0]);
  assert.ok(!texto.includes(estranho.id) && !texto.includes(estranho.email), "log não pode ter id nem e-mail do usuário");
  assert.ok(texto.includes(`${f.prefixo}-gov:c`));
});

test("responsável inexistente: tarefa sem responsável", { skip }, async () => {
  const { prisma, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  const t = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: `${f.prefixo}-gov:d`, assignedUserId: `${f.prefixo}-nao-existe` });
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: t.id } })).assignedUserId, null);
});

test("tarefa já aberta com o mesmo sourceRef: não duplica nem troca o responsável", { skip }, async () => {
  const { prisma, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  const u1 = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cli.organizationId });
  const u2 = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cli.organizationId });
  const ref = `${f.prefixo}-gov:e`;
  const a = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: ref, assignedUserId: u1.id, dueDate: "2030-03-01" });
  const b = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: ref, assignedUserId: u2.id, dueDate: "2030-04-01" });
  assert.equal(b.id, a.id);
  const rows = await prisma.task.findMany({ where: { sourceRef: ref } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].assignedUserId, u1.id);
  assert.equal(rows[0].dueDate, "2030-03-01");
});

test("concorrência: duas chamadas ao mesmo tempo com o mesmo sourceRef geram uma tarefa só", { skip }, async () => {
  const { prisma, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cli.organizationId });
  const ref = `${f.prefixo}-gov:f`;
  const idx = await prisma.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE indexname = 'tasks_one_open_system_per_ref_uq'`;
  assert.equal(idx.length, 1, "índice parcial esperado");
  const rodadas = await Promise.all(
    Array.from({ length: 4 }, () => ensureSystemTask({ ...base, clientId: cli.id, sourceRef: ref, assignedUserId: u.id, dueDate: "2030-05-01" }))
  );
  assert.equal(new Set(rodadas.map((r) => r.id)).size, 1);
  const rows = await prisma.task.findMany({ where: { sourceRef: ref, source: "SYSTEM" } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].assignedUserId, u.id);
});

test("revisão P1: o vínculo do responsável fica travado (FOR SHARE) até a transação da tarefa terminar", { skip }, async () => {
  const { prisma, f } = await carregar();
  const { ensureSystemTaskTx } = await import("./systemTasks.service.js");
  const cli = await f.cliente();
  const u = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cli.organizationId });
  const ref = `${f.prefixo}-gov:lock`;
  const r = await prisma.$transaction(async (tx) => {
    await ensureSystemTaskTx(tx, { ...base, clientId: cli.id, sourceRef: ref, assignedUserId: u.id });
    // Outra conexão tenta travar o mesmo vínculo para remover: tem de falhar na hora (NOWAIT), pois o serviço o segura.
    return prisma.$transaction((tx2) =>
      tx2.$queryRaw`SELECT id FROM organization_members WHERE organization_id = ${cli.organizationId} AND user_id = ${u.id} FOR UPDATE NOWAIT`.then(
        () => "livre",
        () => "travado"
      )
    );
  });
  assert.equal(r, "travado");
  assert.equal((await prisma.task.findFirstOrThrow({ where: { sourceRef: ref } })).assignedUserId, u.id);
});

test("revisão P1: vínculo removido (e confirmado) antes da checagem: sem responsável", { skip }, async () => {
  const { prisma, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cli.organizationId });
  await prisma.organizationMember.deleteMany({ where: { organizationId: cli.organizationId, userId: u.id } });
  const t = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: `${f.prefixo}-gov:rm`, assignedUserId: u.id });
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: t.id } })).assignedUserId, null);
});

test("revisão P1: organização explícita diferente da do cliente (e da do chip): responsável recusado", { skip }, async () => {
  const { prisma, ensureSystemTask, f } = await carregar();
  const cliA = await f.cliente();
  const cliB = await f.cliente();
  const uB = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cliB.organizationId });
  const chipB = await f.chip(cliB, { clientId: null, organizationId: cliB.organizationId });
  const t = await ensureSystemTask({
    ...base, clientId: cliA.id, instanceKey: chipB.instanceKey, organizationId: cliB.organizationId,
    sourceRef: `${f.prefixo}-gov:org`, assignedUserId: uB.id,
  });
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: t.id } })).assignedUserId, null);
  // sem cliente: vale a organização do chip; explícita divergente também recusa
  const uA = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cliA.organizationId });
  const t2 = await ensureSystemTask({
    ...base, clientId: null, instanceKey: chipB.instanceKey, organizationId: cliA.organizationId,
    sourceRef: `${f.prefixo}-gov:org2`, assignedUserId: uA.id,
  });
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: t2.id } })).assignedUserId, null);
  // coerente: aceita
  const t3 = await ensureSystemTask({
    ...base, clientId: null, instanceKey: chipB.instanceKey, sourceRef: `${f.prefixo}-gov:org3`, assignedUserId: uB.id,
  });
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: t3.id } })).assignedUserId, uB.id);
});

test("revisão P2: dueDate impossível (2030-02-30, 2029-02-29, 2030-04-31) cai em hoje", { skip }, async () => {
  const { prisma, todayDate, ensureSystemTask, f } = await carregar();
  const cli = await f.cliente();
  let i = 0;
  for (const d of ["2030-02-30", "2029-02-29", "2030-04-31"]) {
    const t = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: `${f.prefixo}-gov:dt${i++}`, dueDate: d });
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: t.id } })).dueDate, todayDate());
  }
  const ok = await ensureSystemTask({ ...base, clientId: cli.id, sourceRef: `${f.prefixo}-gov:dtok`, dueDate: "2028-02-29" });
  assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: ok.id } })).dueDate, "2028-02-29");
});
