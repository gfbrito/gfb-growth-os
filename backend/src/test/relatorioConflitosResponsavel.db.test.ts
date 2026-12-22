/**
 * GT.10a: relatório de conflitos de responsável com banco. Fixture dos 5 casos numa organização própria
 * (prefixo único, apagada no fim), confere o CSV, a contagem, a ausência de dado pessoal e que a transação é READ ONLY.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const P = `gt10a${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const id = (s: string) => `${P}-${s}`;
const NOME = `Nome Secreto ${P}`;
const EMAIL = `${P}@pessoal.invalid`;
const TEL = "5511987654321";

type Rel = {
  gerarRelatorio: (p: unknown, o?: { org?: string }) => Promise<{ linhas: string[][]; csv: string; contagem: Record<string, number> }>;
  emTransacaoSoLeitura: (p: unknown, fn: (tx: { $executeRawUnsafe: (q: string) => Promise<number> }) => Promise<unknown>) => Promise<unknown>;
};
const caminho = new URL("../../scripts/relatorio-conflitos-responsavel.mjs", import.meta.url).href;
let prisma: typeof import("../services/db.js").prisma;
let rel: Rel;

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  prisma = (await import("../services/db.js")).prisma;
  rel = (await import(caminho)) as Rel;

  const org = id("org");
  const outra = id("outra");
  await prisma.organization.createMany({ data: [{ id: org, name: P, slug: org }, { id: outra, name: `${P}b`, slug: outra }] });
  const usuarios = ["u1", "u2", "uOutra", "uInativo"].map((u) => ({ id: id(u), email: `${id(u)}@teste.invalid`, name: u === "u1" ? NOME : u, passwordHash: "x", phone: u === "u1" ? TEL : null, isActive: u !== "uInativo" }));
  usuarios[0].email = EMAIL;
  await prisma.user.createMany({ data: usuarios });
  await prisma.organizationMember.createMany({
    data: [
      { organizationId: org, userId: id("u1"), role: "GESTOR" },
      { organizationId: org, userId: id("u2"), role: "GESTOR" },
      { organizationId: outra, userId: id("uOutra"), role: "GESTOR" },
      { organizationId: org, userId: id("uInativo"), role: "GESTOR" },
    ],
  });
  const cli = (k: string, extra: { managerId?: string; assignedGestorId?: string }) =>
    ({ id: id(k), organizationId: org, name: k, slug: id(k), createdAt: new Date(), updatedAt: new Date(), ...extra });
  await prisma.client.createMany({
    data: [
      cli("concordam", { managerId: id("u1"), assignedGestorId: id("u1") }),
      cli("diverge", { managerId: id("u1"), assignedGestorId: id("u2") }),
      cli("souum", { managerId: id("u2") }),
      cli("nenhum", {}),
      cli("invalido", { managerId: id("uOutra") }), // usuário de outra organização
      cli("inativo", { managerId: id("uInativo"), assignedGestorId: id("uInativo") }), // gestor desligado (users.is_active = false)
      cli("fantasma", { assignedGestorId: id("naoexiste") }), // usuário inexistente
    ],
  });
  await prisma.clientMember.createMany({
    data: [
      { clientId: id("concordam"), userId: id("u1"), isPrimaryGestor: true },
      { clientId: id("diverge"), userId: id("u2"), isPrimaryGestor: true },
      { clientId: id("souum"), userId: id("u1"), isPrimaryGestor: false },
    ],
  });
});

after(async () => {
  if (!enabled) return;
  const org = [id("org"), id("outra")];
  await prisma.clientMember.deleteMany({ where: { client: { organizationId: { in: org } } } });
  await prisma.client.deleteMany({ where: { organizationId: { in: org } } });
  await prisma.organizationMember.deleteMany({ where: { organizationId: { in: org } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.organization.deleteMany({ where: { id: { in: org } } });
  await prisma.$disconnect();
});

test("os 5 casos: CSV e contagem batem com a fixture", { skip }, async () => {
  const { csv, contagem, linhas } = await rel.gerarRelatorio(prisma, { org: id("org") });
  assert.deepEqual(contagem, { CONCORDAM: 1, DIVERGEM: 1, SO_UM: 1, NENHUM: 1, ID_INVALIDO: 3 });
  const casos = Object.fromEntries(linhas.map((l) => [l[0], l[2]]));
  assert.deepEqual(casos, {
    [id("concordam")]: "CONCORDAM",
    [id("diverge")]: "DIVERGEM",
    [id("souum")]: "SO_UM",
    [id("nenhum")]: "NENHUM",
    [id("invalido")]: "ID_INVALIDO",
    [id("fantasma")]: "ID_INVALIDO",
    [id("inativo")]: "ID_INVALIDO",
  });
  const rows = csv.trimEnd().split("\n");
  assert.equal(rows[0], "client_id,organization_id,caso,manager_id,assigned_gestor_id,titular_ids,n_gestores_vinculados");
  assert.equal(rows.length, 8);
  assert.ok(rows.includes(`${id("diverge")},${id("org")},DIVERGEM,${id("u1")},${id("u2")},${id("u2")},1`));
  assert.ok(rows.includes(`${id("souum")},${id("org")},SO_UM,${id("u2")},,,1`));
});

test("o CSV não tem nome, e-mail nem telefone", { skip }, async () => {
  const { csv } = await rel.gerarRelatorio(prisma, { org: id("org") });
  for (const proibido of [NOME, EMAIL, TEL, "@", "Secreto"]) assert.ok(!csv.includes(proibido), `vazou ${proibido}`);
});

test("a transação é READ ONLY: escrita dentro dela falha e nada é gravado", { skip }, async () => {
  await assert.rejects(
    rel.emTransacaoSoLeitura(prisma, async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE clients SET name = 'alterado' WHERE id = '${id("nenhum")}'`);
    }),
    /read-only|25006/i,
  );
  const c = await prisma.client.findUnique({ where: { id: id("nenhum") }, select: { name: true } });
  assert.equal(c?.name, "nenhum");
});

test("rodar o relatório não muda nenhuma linha (conta antes = depois)", { skip }, async () => {
  const antes = await prisma.client.count({ where: { organizationId: id("org") } });
  await rel.gerarRelatorio(prisma, { org: id("org") });
  assert.equal(await prisma.client.count({ where: { organizationId: id("org") } }), antes);
});
