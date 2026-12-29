/**
 * GT.8: serviço de atribuição sem banco. Chaves desligadas = 503 sem tocar no banco; papel do ator (D-17 A);
 * motivo em lista fechada; substituto sem fim; e a recusa do PUT legado (desligada = igual a hoje).
 * O comportamento com banco (CAS, concorrência, paridade, vigência, isolamento) está em atribuicao.db.test.ts.
 *   cd backend && node --import tsx --test src/modules/governance/atribuicao.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Ator, Db } from "./atribuicao.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";
const m = await import("./atribuicao.js");
const { AtribuicaoErro } = m;

const CHAVES = ["GOV_ASSIGNMENT_WRITE_ENABLED", "GOV_AUDIT_PERSIST_ENABLED"] as const;
const ORIGINAL = Object.fromEntries(CHAVES.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of CHAVES) {
    if (ORIGINAL[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL[k];
  }
});
const ligar = (escrita: boolean, trilha: boolean) => {
  if (escrita) process.env.GOV_ASSIGNMENT_WRITE_ENABLED = "1";
  else delete process.env.GOV_ASSIGNMENT_WRITE_ENABLED;
  if (trilha) process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  else delete process.env.GOV_AUDIT_PERSIST_ENABLED;
};

/** Banco que falha se for tocado: prova que a recusa vem antes de qualquer consulta. */
const intocavel = {
  $transaction: () => {
    throw new Error("tocou no banco");
  },
  $queryRawUnsafe: () => {
    throw new Error("tocou no banco");
  },
} as unknown as Db;

const OWNER: Ator = { userId: "u-owner", role: "OWNER", organizationId: "org1", requestId: "r1" };

async function codigo(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof AtribuicaoErro, `esperava AtribuicaoErro, veio ${String(e)}`);
    return `${e.status} ${e.code}`;
  }
  assert.fail("deveria recusar");
}

const operacoes = (db: Db, ator: Ator, extra: Record<string, unknown> = {}) => [
  m.atribuirTitular(db, ator, { clientId: "c1", userId: "u1", motivo: "inicio_atendimento", ...extra }),
  m.transferirTitular(db, ator, { clientId: "c1", userId: "u1", expectedTitularId: "ga_1", motivo: "transferencia_carteira", ...extra }),
  m.designarSubstituto(db, ator, { clientId: "c1", userId: "u1", validUntil: "2099-01-01T00:00:00Z", motivo: "ferias", ...extra }),
  m.encerrarAtribuicao(db, ator, { assignmentId: "ga_1", motivo: "fim_cobertura", ...extra }),
];

test("chave de escrita desligada: 503 ATRIBUICAO_DESLIGADA em toda operação, sem tocar no banco", async () => {
  ligar(false, true);
  for (const p of operacoes(intocavel, OWNER)) assert.equal(await codigo(p), "503 ATRIBUICAO_DESLIGADA");
});

test("trilha desligada: 503 TRILHA_DESLIGADA (atribuição sem prova não acontece), sem tocar no banco", async () => {
  ligar(true, false);
  for (const p of operacoes(intocavel, OWNER)) assert.equal(await codigo(p), "503 TRILHA_DESLIGADA");
});

test("D-17 A: só OWNER, ADMIN (e SUPER_ADMIN) mudam atribuição; GESTOR, COLLABORATOR e CLIENT = 403", async () => {
  ligar(true, true);
  for (const role of ["GESTOR", "COLLABORATOR", "CLIENT", "", "owner"]) {
    for (const p of operacoes(intocavel, { ...OWNER, role })) assert.equal(await codigo(p), "403 PAPEL_NAO_PERMITIDO");
  }
  for (const p of operacoes(intocavel, { ...OWNER, organizationId: "" })) assert.equal(await codigo(p), "403 PAPEL_NAO_PERMITIDO");
});

test("motivo fora da lista fechada (texto livre, vazio, parecido) = 422 antes do banco", async () => {
  ligar(true, true);
  for (const motivo of ["Transferência de carteira", "", "  ", "FERIAS", "ferias da maria@x.com", "reset"]) {
    for (const p of operacoes(intocavel, OWNER, { motivo })) assert.equal(await codigo(p), "422 REGRA_VIOLADA");
  }
});

test("substituto sem fim = 422 SUBSTITUTO_SEM_FIM (D-17 A); data inválida e módulo desconhecido = 422", async () => {
  ligar(true, true);
  const base = { clientId: "c1", userId: "u1", motivo: "ferias" };
  assert.equal(await codigo(m.designarSubstituto(intocavel, OWNER, { ...base, validUntil: null })), "422 SUBSTITUTO_SEM_FIM");
  assert.equal(await codigo(m.designarSubstituto(intocavel, OWNER, { ...base, validUntil: undefined as never })), "422 SUBSTITUTO_SEM_FIM");
  assert.equal(await codigo(m.designarSubstituto(intocavel, OWNER, { ...base, validUntil: "amanhã" })), "422 REGRA_VIOLADA");
  assert.equal(
    await codigo(m.designarSubstituto(intocavel, OWNER, { ...base, validUntil: "2099-01-01T00:00:00Z", modules: ["financeiro"] })),
    "422 REGRA_VIOLADA",
  );
  assert.equal(await codigo(m.atribuirTitular(intocavel, OWNER, { clientId: "c1", userId: "u1", motivo: "ferias", modules: [] })), "422 REGRA_VIOLADA");
  assert.equal(
    await codigo(m.transferirTitular(intocavel, OWNER, { clientId: "c1", userId: "u1", motivo: "ferias", expectedTitularId: "" })),
    "422 REGRA_VIOLADA",
  );
});

test("PUT legado, chave desligada: recusaTitularLegado não recusa nem mexe no update (igual a hoje)", () => {
  ligar(false, false);
  const update = { managerId: "u-novo", assignedGestorId: null, name: "X" };
  const copia = { ...update };
  assert.deepEqual(m.recusaTitularLegado(update, { managerId: "u-velho", assignedGestorId: "u-velho" }), []);
  assert.deepEqual(update, copia);
});

test("PUT legado, chave ligada: mudar o titular = recusa; valor igual (\"\" = null) passa e sai do update", () => {
  ligar(true, false);
  const atual = { managerId: "u1", assignedGestorId: null };
  const igual: Record<string, unknown> = { managerId: "u1", assignedGestorId: "", name: "X" };
  assert.deepEqual(m.recusaTitularLegado(igual, atual), []);
  assert.deepEqual(igual, { name: "X" });
  assert.deepEqual(m.recusaTitularLegado({ managerId: "u2" }, atual), ["managerId"]);
  assert.deepEqual(m.recusaTitularLegado({ managerId: null, assignedGestorId: "u2" }, atual), ["managerId", "assignedGestorId"]);
  assert.deepEqual(m.recusaTitularLegado({ name: "Y" }, atual), []);
});

test("codigoPg lê o SQLSTATE do meta do Prisma ou do texto", () => {
  assert.equal(m.codigoPg({ meta: { code: "23505" } }), "23505");
  assert.equal(m.codigoPg(new Error("db error: ERROR: x, Code: `40P01`")), "40P01");
  assert.equal(m.codigoPg(new Error("outro")), null);
});
