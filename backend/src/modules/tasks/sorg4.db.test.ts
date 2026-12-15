/**
 * S-org4: organization_id em tarefas e rotinas, pelas rotas reais, com duas organizações;
 * e a contagem/gravação do script backfill-s-org4.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const skip = process.env.ALLOW_DB_TESTS !== "1" || !process.env.DATABASE_URL?.includes("_test");

test("rotas reais: tarefa nova grava organização; de outra some; antiga nula segue a regra antiga; rotina preenchida de outra some", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const { requireApiAuth } = await import("../../middlewares/auth.js");
  const { ensureSystemTask } = await import("./systemTasks.service.js");
  const f = novaFabrica();
  const a = await f.cliente(), b = await f.cliente();
  const ua = await f.usuario({ role: "OWNER", clientIds: [], organizationId: a.organizationId });
  const ub = await f.usuario({ role: "OWNER", clientIds: [], organizationId: b.organizationId });
  const users: Record<string, { id: string; org: string }> = { a: { id: ua.id, org: a.organizationId }, b: { id: ub.id, org: b.organizationId } };
  const routineIds: string[] = [];
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    const u = users[String(req.headers["x-user"] ?? "")];
    if (u) req.user = { id: u.id, name: "U", role: "OWNER", growthRole: "MASTER_AGENCY", organizationId: u.org, access: null } as any;
    next();
  });
  app.use(requireApiAuth, apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const req = (who: string, path: string, method = "GET", body?: object) =>
    fetch(url + path, { method, headers: { "x-user": who, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const ids = async (who: string) => new Set(((await (await req(who, "/api/tasks")).json()) as { tasks: { id: string }[] }).tasks.map((t) => t.id));
  try {
    // Tarefa nova grava organization_id (interna e com cliente)
    const interna = (await (await req("a", "/api/tasks", "POST", { title: "Interna nova A" })).json()) as { task: { id: string } };
    const comCliente = (await (await req("a", "/api/tasks", "POST", { title: "Cliente A", clientId: a.id })).json()) as { task: { id: string } };
    assert.equal((await prisma.task.findUnique({ where: { id: interna.task.id } }))?.organizationId, a.organizationId);
    assert.equal((await prisma.task.findUnique({ where: { id: comCliente.task.id } }))?.organizationId, a.organizationId);

    // Tarefa de sistema: organização do cliente e, sem cliente, a do chip
    const chipB = await f.chip(b, { clientId: null, organizationId: b.organizationId });
    const sis = await ensureSystemTask({ clientId: null, instanceKey: chipB.instanceKey, sourceRef: `${f.prefixo}-down`, title: "Chip B caiu", area: "WHATSAPP", priority: "URGENT" });
    assert.equal((await prisma.task.findUnique({ where: { id: sis.id } }))?.organizationId, b.organizationId);
    const sisA = await ensureSystemTask({ clientId: a.id, sourceRef: `${f.prefixo}-leads`, title: "Leads A", area: "META_ADS", priority: "HIGH" });
    assert.equal((await prisma.task.findUnique({ where: { id: sisA.id } }))?.organizationId, a.organizationId);

    // Tarefa de outra organização some (mesmo sem criador, que pela regra antiga seria visível)
    const deB = await prisma.task.create({ data: { id: `${f.prefixo}-tb`, title: "De B", organizationId: b.organizationId } });
    // Tarefas antigas (organization_id nulo): regra antiga
    const antigaA = await prisma.task.create({ data: { id: `${f.prefixo}-old-a`, title: "Antiga A", createdByUserId: ua.id } });
    const antigaSistema = await prisma.task.create({ data: { id: `${f.prefixo}-old-sys`, title: "Antiga sistema" } });
    const antigaClienteB = await prisma.task.create({ data: { id: `${f.prefixo}-old-cb`, title: "Antiga cliente B", clientId: b.id } });

    const va = await ids("a"), vb = await ids("b");
    for (const id of [interna.task.id, comCliente.task.id, sisA.id, antigaA.id, antigaSistema.id]) assert.ok(va.has(id), `A devia ver ${id}`);
    for (const id of [deB.id, sis.id, antigaClienteB.id]) assert.ok(!va.has(id), `A não devia ver ${id}`);
    for (const id of [deB.id, sis.id, antigaClienteB.id, antigaSistema.id]) assert.ok(vb.has(id), `B devia ver ${id}`);
    for (const id of [interna.task.id, comCliente.task.id, sisA.id, antigaA.id]) assert.ok(!vb.has(id), `B não devia ver ${id}`);
    assert.equal((await req("a", `/api/tasks/${deB.id}`)).status, 404);
    assert.equal((await req("a", `/api/tasks/${antigaA.id}`)).status, 200);
    assert.equal((await req("b", `/api/tasks/${antigaA.id}`)).status, 404);

    // Rotina global antiga (nula): as duas veem. Preenchida com B: some para A
    const global = await prisma.taskRoutine.create({ data: { id: `${f.prefixo}-rtn`, name: "Global", templates: [], createdAt: new Date(), updatedAt: new Date() } });
    routineIds.push(global.id);
    const rotinas = async (who: string) => new Set(((await (await req(who, "/api/task-routines")).json()) as { routines: { id: string }[] }).routines.map((r) => r.id));
    assert.ok((await rotinas("a")).has(global.id));
    assert.ok((await rotinas("b")).has(global.id));
    await prisma.taskRoutine.update({ where: { id: global.id }, data: { organizationId: b.organizationId } });
    assert.ok(!(await rotinas("a")).has(global.id));
    assert.ok((await rotinas("b")).has(global.id));
    assert.equal((await req("a", `/api/task-routines/${global.id}`, "PATCH", { name: "invadida" })).status, 404);
    assert.equal((await req("a", `/api/agency/task-routines/${global.id}`, "PUT", { enabled: true })).status, 404);
    assert.equal((await req("a", `/api/clients/${a.id}/task-routines/${global.id}`, "PUT", { enabled: true })).status, 404);
    assert.equal((await req("a", `/api/task-routines/${global.id}`, "DELETE")).status, 404);
    assert.equal((await prisma.taskRoutine.findUnique({ where: { id: global.id } }))?.name, "Global");

    // Rotina nova grava a organização; ativar na agência gera tarefa com a organização de quem ativou
    const nova = (await (await req("a", "/api/task-routines", "POST", { name: "Rotina A", templates: [{ title: "Semanal A", frequency: "WEEKLY", weekdays: [1] }] })).json()) as { routine: { id: string } };
    routineIds.push(nova.routine.id);
    assert.equal((await prisma.taskRoutine.findUnique({ where: { id: nova.routine.id } }))?.organizationId, a.organizationId);
    assert.ok(!(await rotinas("b")).has(nova.routine.id));
    assert.equal((await req("a", `/api/agency/task-routines/${nova.routine.id}`, "PUT", { enabled: true })).status, 200);
    const geradas = await prisma.task.findMany({ where: { sourceRef: nova.routine.id, deletedAt: null } });
    assert.ok(geradas.length >= 1);
    assert.ok(geradas.every((t) => t.organizationId === a.organizationId));
    const agB = (await (await req("b", "/api/agency/task-routines")).json()) as { subscriptions: { routineId: string }[] };
    assert.ok(!agB.subscriptions.some((s) => s.routineId === nova.routine.id));
    const agA = (await (await req("a", "/api/agency/task-routines")).json()) as { subscriptions: { routineId: string }[] };
    assert.ok(agA.subscriptions.some((s) => s.routineId === nova.routine.id));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.clientRoutineSubscription.deleteMany({ where: { routineId: { in: routineIds } } });
    await prisma.task.deleteMany({ where: { OR: [{ sourceRef: { in: routineIds } }, { id: { startsWith: f.prefixo } }, { sourceRef: { startsWith: f.prefixo } }, { organizationId: { in: [a.organizationId, b.organizationId] } }] } });
    await prisma.taskRoutine.deleteMany({ where: { id: { in: routineIds } } });
    await f.limpar(); await prisma.$disconnect();
  }
});

test("backfill-s-org4: contagem não grava; --aplicar preenche o inequívoco e deixa o ambíguo nulo", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const caminho = new URL("../../../scripts/backfill-s-org4.mjs", import.meta.url).href;
  const { contar, aplicar } = (await import(caminho)) as {
    contar: (p: unknown) => Promise<Record<string, number>>;
    aplicar: (p: unknown, o?: { lote?: number }) => Promise<Record<string, number>>;
  };
  const f = novaFabrica();
  const a = await f.cliente(), b = await f.cliente();
  const ua = await f.usuario({ role: "OWNER", clientIds: [], organizationId: a.organizationId });
  const ub = await f.usuario({ role: "OWNER", clientIds: [], organizationId: b.organizationId });
  const p = f.prefixo;
  const agora = new Date();
  try {
    const antes = await contar(prisma);
    await prisma.task.createMany({ data: [
      { id: `${p}-cli`, title: "cliente A", clientId: a.id },
      { id: `${p}-int`, title: "interna de A", createdByUserId: ua.id },
      { id: `${p}-amb`, title: "A cria, B faz", createdByUserId: ua.id, assignedUserId: ub.id },
      { id: `${p}-sis`, title: "sistema sem nada" },
    ] });
    await prisma.taskRoutine.createMany({ data: [
      { id: `${p}-r-cli`, name: "de cliente B", createdAt: agora, updatedAt: agora },
      { id: `${p}-r-ag`, name: "da agência", createdAt: agora, updatedAt: agora },
      { id: `${p}-r-mix`, name: "clientes A e B", createdAt: agora, updatedAt: agora },
    ] });
    await prisma.clientRoutineSubscription.createMany({ data: [
      { clientId: b.id, routineId: `${p}-r-cli` },
      { clientId: "__agency__", routineId: `${p}-r-ag` },
      { clientId: a.id, routineId: `${p}-r-mix` },
      { clientId: b.id, routineId: `${p}-r-mix` },
    ] });

    const depois = await contar(prisma);
    assert.ok(depois.organizacoes >= 2);
    assert.equal(depois.tarefasNulas - antes.tarefasNulas, 4);
    assert.equal(depois.tarefas - antes.tarefas, 2, "cliente e interna inequívoca");
    assert.equal(depois.tarefasAmbiguas - antes.tarefasAmbiguas, 2, "criador/responsável de organizações diferentes e sistema sem nada");
    assert.equal(depois.rotinasNulas - antes.rotinasNulas, 3);
    assert.equal(depois.rotinas - antes.rotinas, 1);
    assert.equal(depois.rotinasAmbiguas - antes.rotinasAmbiguas, 2);
    // Contar não grava
    assert.equal((await prisma.task.findUnique({ where: { id: `${p}-cli` } }))?.organizationId, null);

    const r = await aplicar(prisma, { lote: 1 });
    assert.equal(r.travados, 0);
    const org = async (id: string) => (await prisma.task.findUnique({ where: { id } }))?.organizationId ?? null;
    const orgR = async (id: string) => (await prisma.taskRoutine.findUnique({ where: { id } }))?.organizationId ?? null;
    assert.equal(await org(`${p}-cli`), a.organizationId);
    assert.equal(await org(`${p}-int`), a.organizationId);
    assert.equal(await org(`${p}-amb`), null);
    assert.equal(await org(`${p}-sis`), null);
    assert.equal(await orgR(`${p}-r-cli`), b.organizationId);
    assert.equal(await orgR(`${p}-r-ag`), null);
    assert.equal(await orgR(`${p}-r-mix`), null);

    // Idempotente: a segunda rodada não grava nada
    const de2 = await aplicar(prisma, { lote: 1 });
    assert.equal(de2.tarefas + de2.rotinas, 0);
  } finally {
    await prisma.clientRoutineSubscription.deleteMany({ where: { routineId: { startsWith: p } } });
    await prisma.taskRoutine.deleteMany({ where: { id: { startsWith: p } } });
    await prisma.task.deleteMany({ where: { id: { startsWith: p } } });
    await f.limpar(); await prisma.$disconnect();
  }
});
