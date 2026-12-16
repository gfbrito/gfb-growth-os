/**
 * 1.22b-c: exportação CSV de contatos e fluxos contra Postgres real.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_122bc_test node --import tsx --test src/modules/clients/exportCsv.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

let server: Server | null = null;

after(async () => {
  if (!f) return;
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  const p = await db();
  await p.$executeRaw`DELETE FROM automation_flows WHERE id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

async function app(): Promise<string> {
  const { clientRoutes } = await import("./clients.routes.js");
  const a = express();
  a.use((req, _res, next) => {
    const role = String(req.headers["x-role"]);
    const cli = String(req.headers["x-cli"] || "");
    req.user = {
      id: `${f!.prefixo}-ator`,
      name: "Teste",
      role,
      organizationId: String(req.headers["x-org"]),
      clientId: cli || null,
      access: ["GESTOR", "CLIENT"].includes(role) ? { [cli]: ["crm"] } : null,
    } as any;
    next();
  });
  a.use(clientRoutes);
  server = a.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server!.once("listening", r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

test("exportar CSV: só OWNER, 1001 contatos, 2 fluxos, sem vazar outro cliente", { skip }, async () => {
  const p = await db();
  const x = await f!.cliente();
  const y = await f!.cliente({ id: x.organizationId });
  const outraOrg = await f!.organizacao();

  const agora = new Date();
  const mk = (cli: { id: string }, i: number) => ({
    id: `${f!.prefixo}-lx-${cli.id}-${String(i).padStart(5, "0")}`,
    clientId: cli.id,
    name: i === 0 ? "=SOMA(1,2)" : `Contato ${i}`,
    email: `c${i}@teste.local`,
    phone: `5511${String(100000000 + i)}`,
    tags: i === 0 ? ["vip", "novo"] : [],
    lastSeen: agora,
    createdAt: agora,
    updatedAt: agora,
  });
  await p.lead.createMany({ data: Array.from({ length: 1001 }, (_, i) => mk(x, i)) });
  await p.lead.createMany({ data: [mk(y, 0), mk(y, 1)] });
  for (const [cli, n] of [[x, 1], [x, 2], [y, 3]] as const) {
    const id = `${f!.prefixo}-fl-${n}`;
    await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, name, status)
      VALUES (${id}, ${cli.id}, ${cli.organizationId}, ${`Fluxo ${n}`}, 'no_ar')`;
  }

  const base = await app();
  const get = (id: string, arq: string, role: string, org: string, cli = "") =>
    fetch(`${base}/api/clients/${id}/export/${arq}.csv`, { headers: { "x-role": role, "x-org": org, "x-cli": cli } });

  for (const arq of ["contatos", "fluxos"]) {
    for (const role of ["ADMIN", "GESTOR", "CLIENT"]) {
      assert.equal((await get(x.id, arq, role, x.organizationId, x.id)).status, 403, `${arq} ${role}`);
    }
    assert.equal((await get(x.id, arq, "OWNER", outraOrg.id)).status, 404, `${arq} outra org`);
  }

  const rc = await get(x.id, "contatos", "OWNER", x.organizationId);
  assert.equal(rc.status, 200);
  assert.equal(rc.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(rc.headers.get("content-disposition"), `attachment; filename="contatos_${x.id}.csv"`);
  // text() descarta o BOM: confere os bytes
  const bytes = Buffer.from(await rc.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const txt = bytes.toString("utf8");
  assert.ok(txt.startsWith("\uFEFFid,nome,telefone,email,etiquetas,etapa,criado_em\r\n"));
  const linhas = txt.slice(1).split("\r\n").filter(Boolean);
  assert.equal(linhas.length, 1002);
  assert.ok(linhas[1].includes(`"'=SOMA(1,2)"`), linhas[1]);
  assert.ok(linhas[1].includes("vip;novo"));
  assert.ok(!txt.includes(`-lx-${y.id}-`), "contato de outro cliente");

  const rf = await get(x.id, "fluxos", "OWNER", x.organizationId);
  assert.equal(rf.status, 200);
  assert.equal(rf.headers.get("content-disposition"), `attachment; filename="fluxos_${x.id}.csv"`);
  const ft = Buffer.from(await rf.arrayBuffer()).toString("utf8").slice(1).split("\r\n").filter(Boolean);
  assert.equal(ft[0], "id,nome,situacao,conta,criado_em");
  assert.equal(ft.length, 3);
  assert.ok(!ft.join("").includes(`${f!.prefixo}-fl-3`));
});
