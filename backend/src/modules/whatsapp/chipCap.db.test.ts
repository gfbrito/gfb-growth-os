/**
 * 0.35-a: teto diário do chip pela rota PATCH .../cap e no cadastro, com o banco de teste.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = novaFabrica();
const CHAVE = "WHATSAPP_CHIP_CAP_RULES_ENABLED";

afterEach(() => { delete process.env[CHAVE]; });
after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  const p = { startsWith: f.prefixo };
  // governance_events é só de inserção e sem FK: os eventos do teste ficam
  await prisma.whatsAppInstance.deleteMany({ where: { organizationId: p } });
  await f.limpar();
  await prisma.$disconnect();
});

type Usuario = { id: string; organizationId: string; clientId?: string; access: Record<string, string[]> | null };

async function chamar(fn: "setInstanceCap" | "createInstance", user: Usuario, body: Record<string, unknown>, params: Record<string, string> = {}) {
  const ctrl = await import("./whatsapp.controller.js");
  let status = 200;
  let json: any;
  const res: any = {
    status(c: number) { status = c; return res; },
    json(j: unknown) { json = j; return res; },
  };
  await ctrl[fn]({ body, params, user } as any, res);
  return { status, json };
}

async function cenario() {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const chip = await f.chip(cli, { organizationId: org.id, dailySendCap: 50 });
  const admin = await f.usuario({ role: "ADMIN", clientIds: [], organizationId: org.id });
  const dono = await f.usuario({ role: "CLIENT", clientIds: [cli.id], organizationId: org.id });
  const uAdmin: Usuario = { id: admin.id, organizationId: org.id, access: null };
  const uDono: Usuario = { id: dono.id, organizationId: org.id, clientId: cli.id, access: { [cli.id]: ["whatsapp"] } };
  const eventos = () => prisma.governanceEvent.findMany({ where: { organizationId: org.id, kind: "teto" }, orderBy: { id: "asc" } });
  const teto = async () => (await prisma.whatsAppInstance.findUniqueOrThrow({ where: { instanceKey: chip.instanceKey } })).dailySendCap;
  return { prisma, org, cli, chip, uAdmin, uDono, eventos, teto };
}

test("rota cap: cliente não sobe, baixa; agência sobe com motivo; outra organização não acha", { skip }, async () => {
  process.env[CHAVE] = "1";
  const c = await cenario();
  const k = { instanceKey: c.chip.instanceKey };

  // (a) cliente pede 1000
  const a = await chamar("setInstanceCap", c.uDono, { dailySendCap: 1000 }, k);
  assert.equal(a.status, 403);
  assert.equal(a.json.code, "CAP_SO_AGENCIA");
  assert.equal(await c.teto(), 50);
  assert.equal((await c.eventos()).length, 0);

  // (b) cliente baixa para 20
  const b = await chamar("setInstanceCap", c.uDono, { dailySendCap: 20 }, k);
  assert.equal(b.status, 200);
  assert.equal(b.json.instance.dailySendCap, 20);
  assert.equal(b.json.instance.proxy, null);
  let ev = await c.eventos();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].motivo, "baixado sem motivo");
  assert.equal(ev[0].approvalVia, null);
  assert.equal(ev[0].actorUserId, c.uDono.id);
  assert.equal(ev[0].clientId, c.cli.id);

  // (c) agência sobe sem motivo: 400; com motivo: 200
  const c1 = await chamar("setInstanceCap", c.uAdmin, { dailySendCap: 200 }, k);
  assert.equal(c1.status, 400);
  assert.equal(c1.json.code, "CAP_MOTIVO");
  const c2 = await chamar("setInstanceCap", c.uAdmin, { dailySendCap: 200, motivo: "chip aquecido há 30 dias" }, k);
  assert.equal(c2.status, 200);
  assert.equal(await c.teto(), 200);
  ev = await c.eventos();
  assert.equal(ev.length, 2);
  assert.deepEqual(ev[1].before, { dailySendCap: 20 });
  assert.deepEqual(ev[1].after, { dailySendCap: 200 });
  assert.equal(ev[1].target, `whatsapp.chip:${c.chip.instanceKey}`);
  assert.equal(ev[1].approvalVia, "atestado_admin");
  assert.equal(ev[1].motivo, "chip aquecido há 30 dias");

  // (d) admin de outra organização
  const outraOrg = await f.organizacao();
  const outroAdmin = await f.usuario({ role: "ADMIN", clientIds: [], organizationId: outraOrg.id });
  const d = await chamar("setInstanceCap", { id: outroAdmin.id, organizationId: outraOrg.id, access: null }, { dailySendCap: 300, motivo: "tentativa de fora" }, k);
  assert.equal(d.status, 404);
  assert.equal(await c.teto(), 200);
  assert.equal((await c.eventos()).length, 2);
});

test("cadastro com a chave ligada: cliente não pede acima do teto inicial; sem valor nasce no menor teto (D100)", { skip }, async () => {
  process.env[CHAVE] = "1";
  const c = await cenario();
  await c.prisma.whatsAppInstance.update({ where: { instanceKey: c.chip.instanceKey }, data: { dailySendCap: 80 } });
  await f.chip(c.cli, { organizationId: c.org.id, dailySendCap: 40 });
  const antes = await c.prisma.whatsAppInstance.count({ where: { organizationId: c.org.id } });

  // (e) cliente pede 1000
  const e = await chamar("createInstance", c.uDono, { name: "Novo", dailySendCap: 1000 });
  assert.equal(e.status, 403);
  assert.equal(e.json.code, "CAP_SO_AGENCIA");
  assert.equal(await c.prisma.whatsAppInstance.count({ where: { organizationId: c.org.id } }), antes);

  // (f) sem valor: menor teto do cliente
  const f1 = await chamar("createInstance", c.uDono, { name: "Novo" });
  assert.equal(f1.status, 201);
  assert.equal(f1.json.instance.dailySendCap, 40);
  assert.equal(f1.json.instance.clientId, c.cli.id);

  // agência cria compartilhado: sem compartilhados, 50; pedindo 5000, 1000
  const g1 = await chamar("createInstance", c.uAdmin, { name: "Compartilhado" });
  assert.equal(g1.json.instance.dailySendCap, 50);
  const g2 = await chamar("createInstance", c.uAdmin, { name: "Compartilhado 2", dailySendCap: 5000 });
  assert.equal(g2.json.instance.dailySendCap, 1000);
});

test("chave desligada: rota responde 404 e o cadastro aceita 1000 como hoje", { skip }, async () => {
  const c = await cenario();
  const r = await chamar("setInstanceCap", c.uAdmin, { dailySendCap: 200, motivo: "chip aquecido" }, { instanceKey: c.chip.instanceKey });
  assert.equal(r.status, 404);
  assert.equal(await c.teto(), 50);
  const n = await chamar("createInstance", c.uDono, { name: "Novo", dailySendCap: 1000 });
  assert.equal(n.status, 201);
  assert.equal(n.json.instance.dailySendCap, 1000);
  assert.equal((await c.eventos()).length, 0);
});
