/**
 * GT.3: cursor opcional em GET /api/tasks (GOV_TASKS_CURSOR_ENABLED).
 *  1) Desligada, ou sem o parâmetro `cursor`, a resposta serializada é igual, byte a byte, à de sempre.
 *     O mesmo teste roda no código anterior à GT.3 (a impressão do hash em GT3_HASH=1 permite comparar).
 *  2) Com a chave e o cursor: ordem estável, sem repetir nem pular item com inserção concorrente.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const skip = process.env.ALLOW_DB_TESTS !== "1" || !process.env.DATABASE_URL?.includes("_test");

async function montar() {
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const { requireApiAuth } = await import("../../middlewares/auth.js");
  const f = novaFabrica();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: cli.organizationId });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: u.id, name: "U", role: "OWNER", growthRole: "MASTER_AGENCY", organizationId: cli.organizationId, access: null } as any;
    next();
  });
  app.use(requireApiAuth, apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (qs = "") => { const r = await fetch(`${url}/api/tasks${qs}`); return { status: r.status, text: await r.text() }; };
  const limpar = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.task.deleteMany({ where: { organizationId: cli.organizationId } });
    await f.limpar(); await prisma.$disconnect();
  };
  return { prisma, f, cli, get, limpar };
}

test("sem cursor (chave desligada ou ligada, com ou sem `cursor` vazio fora da chave) a resposta é byte a byte a de sempre", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, f, cli, get, limpar } = await montar();
  const antes = process.env.GOV_TASKS_CURSOR_ENABLED;
  try {
    // createdAt distintos (a ordem legada só é definida assim) e um empate de prioridade/status
    for (let i = 0; i < 7; i++) {
      await prisma.task.create({
        data: {
          id: `${f.prefixo}-a${i}`, title: `Tarefa ${i}`, clientId: cli.id, organizationId: cli.organizationId,
          status: i % 3 === 0 ? "DONE" : "TODO", priority: i % 2 ? "HIGH" : "LOW", dueDate: i % 2 ? "2020-01-01" : null,
          createdAt: new Date(Date.UTC(2030, 0, 1, 10, i)), updatedAt: new Date(Date.UTC(2030, 0, 1, 10, i)),
        },
      });
    }
    delete process.env.GOV_TASKS_CURSOR_ENABLED;
    const base = await get();
    assert.equal(base.status, 200);
    const corpo = JSON.parse(base.text);
    assert.equal(corpo.tasks.length, 7);
    assert.ok(!("nextCursor" in corpo), "sem cursor não pode haver nextCursor");
    assert.deepEqual(Object.keys(corpo), ["tasks", "counts"]);
    assert.deepEqual(corpo.tasks.map((t: { id: string }) => t.id), [6, 5, 4, 3, 2, 1, 0].map((i) => `${f.prefixo}-a${i}`));
    // chave desligada: `cursor` e `limit` na URL são ignorados
    assert.equal((await get("?cursor=&limit=2")).text, base.text);
    assert.equal((await get("?cursor=abc")).text, base.text);
    // chave ligada, sem o parâmetro: igual
    process.env.GOV_TASKS_CURSOR_ENABLED = "1";
    assert.equal((await get()).text, base.text);
    assert.equal((await get("?limit=2")).text, base.text);
    if (process.env.GT3_HASH === "1") {
      console.log("GT3_HASH", createHash("sha256").update(base.text.split(f.prefixo).join("P").split(cli.id).join("C").split(cli.organizationId ?? "").join("O")).digest("hex"));
    }
  } finally {
    if (antes === undefined) delete process.env.GOV_TASKS_CURSOR_ENABLED; else process.env.GOV_TASKS_CURSOR_ENABLED = antes;
    await limpar();
  }
});

test("com cursor: keyset estável, sem pular nem repetir com inserção concorrente; empate de createdAt desempata por id", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, f, cli, get, limpar } = await montar();
  const antes = process.env.GOV_TASKS_CURSOR_ENABLED;
  try {
    process.env.GOV_TASKS_CURSOR_ENABLED = "1";
    const mk = (id: string, min: number) => prisma.task.create({
      data: { id: `${f.prefixo}-${id}`, title: id, clientId: cli.id, organizationId: cli.organizationId, createdAt: new Date(Date.UTC(2030, 0, 1, 10, min)), updatedAt: new Date() },
    });
    // 10 tarefas, 4 delas com o mesmo createdAt
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) { await mk(`c${i}`, i * 10); ids.push(`${f.prefixo}-c${i}`); }
    for (const s of ["x1", "x2", "x3", "x4"]) { await mk(s, 25); ids.push(`${f.prefixo}-${s}`); }
    const todas = await prisma.task.findMany({ where: { organizationId: cli.organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    const ordem = todas.map((t) => t.id);

    const vistos: string[] = [];
    let cursor = "";
    let paginas = 0;
    let inseriu = false;
    for (;;) {
      const r = await get(`?cursor=${encodeURIComponent(cursor)}&limit=3`);
      assert.equal(r.status, 200);
      const j = JSON.parse(r.text) as { tasks: { id: string }[]; counts: unknown; nextCursor: string | null };
      assert.ok(j.counts && "nextCursor" in j);
      assert.ok(j.tasks.length <= 3);
      vistos.push(...j.tasks.map((t) => t.id));
      paginas++;
      if (!inseriu) {
        // concorrência: entra tarefa NOVA (mais recente) e outra no meio do que já passou; nenhuma pode repetir nem sumir do que falta
        await mk("novo-topo", 90);
        await mk("novo-meio", 25);
        inseriu = true;
      }
      if (!j.nextCursor) break;
      cursor = j.nextCursor;
      assert.ok(paginas < 20);
    }
    assert.equal(new Set(vistos).size, vistos.length, "item repetido entre páginas");
    // tudo que existia antes da inserção aparece uma vez; cada item novo aparece no máximo uma vez
    for (const id of ordem) assert.ok(vistos.includes(id), `faltou ${id}`);
    // a ordem das páginas respeita createdAt desc, id desc
    const pos = new Map(ordem.map((id, i) => [id, i]));
    const antigos = vistos.filter((id) => pos.has(id));
    assert.deepEqual(antigos, [...antigos].sort((a, b) => pos.get(a)! - pos.get(b)!));

    // sem inserção: o conjunto é exatamente o da lista inteira
    const tudo: string[] = [];
    let c2 = "";
    for (;;) {
      const j = JSON.parse((await get(`?cursor=${encodeURIComponent(c2)}&limit=4`)).text) as { tasks: { id: string }[]; nextCursor: string | null };
      tudo.push(...j.tasks.map((t) => t.id));
      if (!j.nextCursor) break;
      c2 = j.nextCursor;
    }
    const total = await prisma.task.findMany({ where: { organizationId: cli.organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    assert.deepEqual(tudo, total.map((t) => t.id));

    // cursor inválido: 400; limit é limitado
    assert.equal((await get("?cursor=%%%")).status, 400);
    assert.equal((await get(`?cursor=${Buffer.from("{}").toString("base64url")}`)).status, 400);
    const unico = JSON.parse((await get("?cursor=&limit=1")).text) as { tasks: unknown[]; nextCursor: string | null };
    assert.equal(unico.tasks.length, 1);
    assert.ok(unico.nextCursor);
  } finally {
    if (antes === undefined) delete process.env.GOV_TASKS_CURSOR_ENABLED; else process.env.GOV_TASKS_CURSOR_ENABLED = antes;
    await limpar();
  }
});
