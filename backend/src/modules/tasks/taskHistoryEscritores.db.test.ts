/**
 * GT.3: os escritores de task_history gravam authorId (usuário da sessão; nulo no sistema),
 * mantendo authorName como antes. Rotas reais com sessão simulada; serviços de sistema direto.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const skip = process.env.ALLOW_DB_TESTS !== "1" || !process.env.DATABASE_URL?.includes("_test");

test("escritores de histórico: authorId do usuário da sessão; nulo para o sistema", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const { requireApiAuth } = await import("../../middlewares/auth.js");
  const { ensureSystemTask, resolveSystemTask } = await import("./systemTasks.service.js");
  const f = novaFabrica();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: cli.organizationId });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: u.id, name: "Operadora GT3", role: "OWNER", growthRole: "MASTER_AGENCY", organizationId: cli.organizationId, access: null } as any;
    next();
  });
  app.use(requireApiAuth, apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, method = "GET", body?: unknown) =>
    fetch(`${url}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const hist = (taskId: string) => prisma.taskHistoryEvent.findMany({ where: { taskId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const routineIds: string[] = [];
  const sourceRefs = [`${f.prefixo}-sys`];
  try {
    // task.controller: criar, atualizar, excluir
    const c = await call("/api/tasks", "POST", { title: "GT3 criar", clientId: cli.id });
    assert.equal(c.status, 201);
    const t = ((await c.json()) as { task: { id: string } }).task;
    assert.equal((await call(`/api/tasks/${t.id}`, "PATCH", { title: "GT3 editada", priority: "HIGH" })).status, 200);
    assert.equal((await call(`/api/tasks/${t.id}`, "DELETE")).status, 204);
    const h1 = await hist(t.id);
    assert.ok(h1.map((e) => e.type).includes("CREATED") && h1.some((e) => e.type === "DELETED"));
    assert.ok(h1.length >= 3);
    for (const e of h1) { assert.equal(e.authorId, u.id, e.type); assert.equal(e.authorName, "Operadora GT3"); }

    // recorrência (autor sistema) + encerrar série (autor usuário)
    const r = await call("/api/tasks", "POST", { title: "GT3 série", clientId: cli.id, kind: "RECURRING", recurrence: { frequency: "WEEKLY", weekday: 1 } });
    assert.equal(r.status, 201);
    const rt = ((await r.json()) as { task: { id: string; seriesId: string } }).task;
    assert.equal((await call(`/api/tasks/${rt.id}/status`, "PATCH", { status: "DONE" })).status, 200);
    const prox = await prisma.task.findMany({ where: { seriesId: rt.seriesId, id: { not: rt.id } } });
    assert.equal(prox.length, 1);
    const hp = await hist(prox[0].id);
    assert.equal(hp.length, 1);
    assert.equal(hp[0].authorId, null);
    assert.equal(hp[0].authorName, "Sistema (Recorrência)");
    assert.equal((await call(`/api/tasks/${prox[0].id}/end-series`, "POST")).status, 200);
    const fim = (await hist(prox[0].id)).find((e) => e.type === "SERIES_ENDED")!;
    assert.equal(fim.authorId, u.id);

    // rotina: ativar (CREATED "Rotina: ...") e desligar (DELETED das A Fazer), ambos com o usuário
    const rn = (await (await call("/api/task-routines", "POST", { name: "Rotina GT3", templates: [{ title: "Semanal GT3", frequency: "WEEKLY", weekdays: [1] }] })).json()) as { routine: { id: string } };
    routineIds.push(rn.routine.id);
    assert.equal((await call(`/api/agency/task-routines/${rn.routine.id}`, "PUT", { enabled: true })).status, 200);
    const geradas = await prisma.task.findMany({ where: { sourceRef: rn.routine.id, deletedAt: null } });
    assert.ok(geradas.length >= 1);
    for (const g of geradas) {
      const [ev] = await hist(g.id);
      assert.equal(ev.type, "CREATED");
      assert.equal(ev.authorId, u.id);
      assert.equal(ev.authorName, "Rotina: Rotina GT3");
    }
    assert.equal((await call(`/api/agency/task-routines/${rn.routine.id}`, "PUT", { enabled: false })).status, 200);
    const apagadas = await prisma.taskHistoryEvent.findMany({ where: { taskId: { in: geradas.map((g) => g.id) }, type: "DELETED" } });
    assert.ok(apagadas.length >= 1);
    for (const e of apagadas) { assert.equal(e.authorId, u.id); assert.equal(e.authorName, "Operadora GT3"); }

    // ator de sistema: criar e resolver tarefa de sistema => authorId nulo
    const st = await ensureSystemTask({ clientId: cli.id, sourceRef: sourceRefs[0], title: "GT3 sistema", area: "OPERACAO", priority: "MEDIUM" } as any);
    assert.equal((await resolveSystemTask(sourceRefs[0])).length, 1);
    const hs = await hist(st.id);
    assert.deepEqual(hs.map((e) => [e.type, e.authorId, e.authorName]), [["CREATED", null, "Sistema"], ["STATUS_CHANGED", null, "Concluída automaticamente"]]);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.clientRoutineSubscription.deleteMany({ where: { routineId: { in: routineIds } } });
    await prisma.task.deleteMany({ where: { OR: [{ sourceRef: { in: [...routineIds, ...sourceRefs] } }, { clientId: cli.id }, { organizationId: cli.organizationId }] } });
    await prisma.taskRoutine.deleteMany({ where: { id: { in: routineIds } } });
    await f.limpar(); await prisma.$disconnect();
  }
});

test("autor excluído com sessão ainda válida: a operação dá 200 e o histórico grava authorId nulo, nome preservado", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const { requireApiAuth } = await import("../../middlewares/auth.js");
  const f = novaFabrica();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: cli.organizationId });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: u.id, name: "Fantasma GT3", role: "OWNER", growthRole: "MASTER_AGENCY", organizationId: cli.organizationId, access: null } as any;
    next();
  });
  app.use(requireApiAuth, apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, method: string, body?: unknown) =>
    fetch(`${url}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const t = await prisma.task.create({ data: { id: `${f.prefixo}-ex`, title: "GT3 excluído", clientId: cli.id, organizationId: cli.organizationId, createdAt: new Date(), updatedAt: new Date() } });
    await prisma.user.delete({ where: { id: u.id } }); // JWT continua válido, usuário não existe mais
    const r = await call(`/api/tasks/${t.id}`, "PATCH", { title: "GT3 editada" });
    assert.equal(r.status, 200);
    const ev = await prisma.taskHistoryEvent.findMany({ where: { taskId: t.id } });
    assert.ok(ev.length >= 1);
    for (const e of ev) { assert.equal(e.authorId, null); assert.equal(e.authorName, "Fantasma GT3"); }
    assert.equal((await prisma.task.findUnique({ where: { id: t.id } }))?.title, "GT3 editada");
    assert.equal((await call(`/api/tasks/${t.id}`, "DELETE")).status, 204);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.task.deleteMany({ where: { organizationId: cli.organizationId } });
    await f.limpar(); await prisma.$disconnect();
  }
});

test("exclusão concorrente do autor no meio da transação: o histórico grava, a exclusão espera e o id vira nulo", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { gravarHistorico, historyData, resolverAutor } = await import("./task.mapper.js");
  const f = novaFabrica();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: cli.organizationId });
  try {
    const t = await prisma.task.create({ data: { id: `${f.prefixo}-cc`, title: "GT3 concorrente", clientId: cli.id, organizationId: cli.organizationId, createdAt: new Date(), updatedAt: new Date() } });
    let apagou: Promise<unknown> | null = null;
    await prisma.$transaction(async (tx) => {
      const autorId = await resolverAutor(tx, u.id);
      assert.equal(autorId, u.id);
      await gravarHistorico(tx, historyData({ taskId: t.id, type: "UPDATED", authorName: "Autor GT3", authorId: autorId }));
      // outra conexão tenta excluir o usuário no meio da transação (fica esperando a trava do autor)
      apagou = prisma.user.delete({ where: { id: u.id } });
      await new Promise((r) => setTimeout(r, 500));
      const ainda = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM users WHERE id = ${u.id}`;
      assert.equal(ainda.length, 1, "a exclusão não pode passar antes do fim da transação");
    });
    await apagou;
    const [e] = await prisma.taskHistoryEvent.findMany({ where: { taskId: t.id } });
    assert.equal(e.authorId, null);
    assert.equal(e.authorName, "Autor GT3");
  } finally {
    await prisma.task.deleteMany({ where: { organizationId: cli.organizationId } });
    await f.limpar(); await prisma.$disconnect();
  }
});

test("corrida sem deadlock: a escrita humana trava o autor ANTES da tarefa; a exclusão do usuário espera e depois zera os ids", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const { requireApiAuth } = await import("../../middlewares/auth.js");
  const f = novaFabrica();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: cli.organizationId });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: u.id, name: "Corrida GT3", role: "OWNER", growthRole: "MASTER_AGENCY", organizationId: cli.organizationId, access: null } as any;
    next();
  });
  app.use(requireApiAuth, apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const taskId = `${f.prefixo}-dl`;
  const fn = `gt3_pausa_${f.prefixo.replace(/\W/g, "_")}`;
  try {
    // A tarefa é do próprio usuário (assigned_user_id): a exclusão dele toca na tarefa por SET NULL
    await prisma.task.create({ data: { id: taskId, title: "GT3 deadlock", clientId: cli.id, organizationId: cli.organizationId, assignedUserId: u.id, createdAt: new Date(), updatedAt: new Date() } });
    // dublê de pausa: depois do UPDATE da tarefa e antes do histórico (o UPDATE segura a linha da tarefa por 2,5 s)
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(2.5); RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${fn} AFTER UPDATE ON tasks FOR EACH ROW WHEN (OLD.id = '${taskId}') EXECUTE FUNCTION ${fn}()`);
    const a = fetch(`${url}/api/tasks/${taskId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "GT3 editada" }) });
    await new Promise((r) => setTimeout(r, 700)); // A já travou autor/tarefa e está na pausa
    const b = prisma.user.delete({ where: { id: u.id } }); // B: exclusão concorrente em outra conexão
    const [ra] = await Promise.all([a, b]);
    assert.equal(ra.status, 200, "a operação da tarefa não pode cair por deadlock");
    const t = await prisma.task.findUnique({ where: { id: taskId } });
    assert.equal(t?.title, "GT3 editada");
    assert.equal(t?.assignedUserId, null);
    const ev = await prisma.taskHistoryEvent.findMany({ where: { taskId } });
    assert.ok(ev.length >= 1);
    for (const e of ev) { assert.equal(e.authorId, null); assert.equal(e.authorName, "Corrida GT3"); }
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON tasks`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.task.deleteMany({ where: { organizationId: cli.organizationId } });
    await f.limpar(); await prisma.$disconnect();
  }
});
