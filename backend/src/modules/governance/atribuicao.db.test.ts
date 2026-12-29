/**
 * GT.8: serviço de atribuição contra Postgres real (T7 do 07; 05 §4.2.1, §5.3, §6.3, ADR-10).
 *   - duas trocas simultâneas em 2 conexões: uma vence, a outra recebe 409, sem 40P01;
 *   - paridade dos campos legados (manager_id, assigned_gestor_id) depois de cada escrita;
 *   - "titular em D" com troca no meio da semana; substituto com fim, vencido fora da vigência;
 *   - encerrar deixa o cliente sem titular; encerrar de novo = 409;
 *   - isolamento entre organizações; client_members intocado; trilha `atribuicao` na mesma transação;
 *   - PUT /api/clients/:id e POST /api/clients: com a chave, gestor direto = 422 USE_ATRIBUICAO; desligada = igual a hoje.
 * As linhas ficam no banco descartável (gov_assignments e governance_events não apagam; FKs RESTRICT).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_gt8_test node --import tsx --test src/modules/governance/atribuicao.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import type { PrismaClient } from "@prisma/client";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { Ator, Atribuicao } from "./atribuicao.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const CHAVES = ["GOV_ASSIGNMENT_WRITE_ENABLED", "GOV_AUDIT_PERSIST_ENABLED"] as const;
const ORIGINAL = Object.fromEntries(CHAVES.map((k) => [k, process.env[k]]));
function chaves(escrita: boolean, trilha = escrita): void {
  if (escrita) process.env.GOV_ASSIGNMENT_WRITE_ENABLED = "1";
  else delete process.env.GOV_ASSIGNMENT_WRITE_ENABLED;
  if (trilha) process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  else delete process.env.GOV_AUDIT_PERSIST_ENABLED;
}
afterEach(() => {
  for (const k of CHAVES) {
    if (ORIGINAL[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL[k];
  }
});

const extras: PrismaClient[] = [];
let server: Server | null = null;
after(async () => {
  if (!enabled) return;
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  for (const c of extras) await c.$disconnect();
  const { prisma } = await import("../../services/db.js");
  await prisma.$disconnect();
});

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const svc = () => import("./atribuicao.js");

/** Conexão própria (PrismaClient separado), para a concorrência não depender do pool do `prisma`. */
async function conexao(): Promise<PrismaClient> {
  const { PrismaClient } = await import("@prisma/client");
  const c = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  await c.$connect();
  extras.push(c);
  return c;
}

/** Org com dono (ator real: created_by/ended_by são FK), cliente e três gestores; `b` tem vínculo em client_members. */
async function cenario() {
  const f = novaFabrica();
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const dono = await f.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
  const a = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: org.id });
  const b = await f.usuario({ role: "GESTOR", clientIds: [cli.id], modules: ["traffic"], organizationId: org.id });
  const c = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: org.id });
  const ator: Ator = { userId: dono.id, role: "OWNER", organizationId: org.id, requestId: "req-gt8" };
  return { f, org: org.id as string, cli: cli.id as string, a: a.id as string, b: b.id as string, c: c.id as string, ator };
}

async function paridade(org: string, cli: string, esperado: string | null): Promise<void> {
  const { paridadeLegado } = await svc();
  const p = await paridadeLegado(await db(), org, cli);
  assert.equal(p.titular, esperado, "titular aberto");
  assert.equal(p.managerId, esperado, "managerId");
  assert.equal(p.assignedGestorId, esperado, "assignedGestorId");
  assert.ok(p.ok);
}

async function membros(cli: string): Promise<string> {
  const p = await db();
  const r = await p.$queryRawUnsafe<unknown[]>(
    `SELECT id, user_id, modules FROM client_members WHERE client_id = $1 ORDER BY id`,
    cli,
  );
  return JSON.stringify(r);
}

async function eventos(cli: string) {
  const p = await db();
  return p.$queryRawUnsafe<Array<{ kind: string; motivo: string; result: string; ator: string; papel: string; req: string; op: string; after: string; before: string | null }>>(
    `SELECT kind, motivo, result, actor_user_id AS ator, actor_role AS papel, request_id AS req,
            after->>'operacao' AS op, after::text AS after, before::text AS before
       FROM governance_events WHERE client_id = $1 ORDER BY id`,
    cli,
  );
}

async function contar(cli: string): Promise<number> {
  const p = await db();
  const [{ n }] = await p.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM gov_assignments WHERE client_id = $1`, cli);
  return Number(n);
}

/** Erro do serviço como "status código". */
async function erro(p: Promise<unknown>): Promise<{ s: string; extra: Record<string, unknown> }> {
  const { AtribuicaoErro } = await svc();
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof AtribuicaoErro, `esperava AtribuicaoErro, veio ${String((e as Error)?.message ?? e)}`);
    return { s: `${e.status} ${e.code}`, extra: e.extra };
  }
  assert.fail("deveria recusar");
}

const dorme = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("atribuir, transferir, substituto e encerrar: paridade do legado a cada escrita, client_members intacto, trilha atribuicao", { skip }, async () => {
  chaves(true);
  const s = await svc();
  const p = await db();
  const x = await cenario();
  const cmAntes = await membros(x.cli);
  await paridade(x.org, x.cli, null);

  const r1 = await s.atribuirTitular(p, x.ator, { clientId: x.cli, userId: x.a, motivo: "inicio_atendimento" });
  assert.equal(r1.encerrada, null);
  assert.equal(r1.atribuicao.role, "TITULAR");
  assert.equal(r1.atribuicao.validUntil, null);
  assert.equal(r1.atribuicao.motivo, "inicio_atendimento");
  assert.deepEqual(r1.atribuicao.modules, ["dashboard", "organic", "traffic", "tasks", "reports", "crm", "automacoes", "whatsapp", "media"]);
  await paridade(x.org, x.cli, x.a);

  const r2 = await s.transferirTitular(p, x.ator, {
    clientId: x.cli, userId: x.b, expectedTitularId: r1.atribuicao.id, motivo: "transferencia_carteira", modules: ["traffic", "organic:reels"],
  });
  assert.equal(r2.encerrada?.id, r1.atribuicao.id);
  assert.equal(r2.encerrada?.endedBy, x.ator.userId);
  assert.equal(r2.encerrada?.endMotivo, "transferencia_carteira");
  // contíguos: o fim do antigo é o início do novo (nada sobreposto, nenhum buraco)
  assert.equal(r2.encerrada?.validUntil?.getTime(), r2.atribuicao.validFrom.getTime());
  assert.deepEqual(r2.atribuicao.modules, ["traffic", "organic:reels"]);
  await paridade(x.org, x.cli, x.b);

  // substituto não mexe no titular nem no legado; módulos padrão = os do titular (D-17 A)
  const sub = await s.designarSubstituto(p, x.ator, {
    clientId: x.cli, userId: x.c, validUntil: new Date(Date.now() + 86_400_000), motivo: "ferias",
  });
  assert.equal(sub.role, "SUBSTITUTO");
  assert.deepEqual(sub.modules, ["traffic", "organic:reels"]);
  await paridade(x.org, x.cli, x.b);

  const fim = await s.encerrarAtribuicao(p, x.ator, { assignmentId: r2.atribuicao.id, motivo: "desligamento" });
  assert.ok(fim.endedAt && fim.validUntil);
  await paridade(x.org, x.cli, null);
  assert.equal(await s.titularEm(p, x.org, x.cli, new Date(Date.now() + 1000)), null);

  assert.equal(await membros(x.cli), cmAntes, "client_members não muda (A-02)");

  const ev = await eventos(x.cli);
  assert.deepEqual(ev.map((e) => e.op), ["atribuir", "transferir", "substituto", "encerrar"]);
  assert.deepEqual(ev.map((e) => e.motivo), ["inicio_atendimento", "transferencia_carteira", "ferias", "desligamento"]);
  for (const e of ev) {
    assert.equal(e.kind, "atribuicao");
    assert.equal(e.result, "ok");
    assert.equal(e.ator, x.ator.userId);
    assert.equal(e.papel, "OWNER");
    assert.equal(e.req, "req-gt8");
    assert.doesNotMatch(`${e.after} ${e.before}`, /Usuário|@teste\.local|Cliente /, "sem nome nem e-mail na trilha");
  }
  assert.equal(ev[0].before, null);
  assert.match(ev[1].before ?? "", new RegExp(r1.atribuicao.id));
  assert.match(ev[1].after, new RegExp(`"encerradaId": "${r1.atribuicao.id}"`));
});

test("titular em D: a troca no meio da semana preserva quem era titular antes", { skip }, async () => {
  chaves(true);
  const s = await svc();
  const p = await db();
  const x = await cenario();

  // Histórico (inserido direto: o serviço não retroatribui): seg a qua com A, desde qua com B.
  const seg = "2026-11-02T11:00:00.000Z";
  const qua = "2026-11-04T15:30:00.000Z";
  const ins = (id: string, user: string, de: string, ate: string | null, fimPor: string | null) =>
    p.$executeRawUnsafe(
      `INSERT INTO gov_assignments (id, organization_id, client_id, user_id, role, valid_from, valid_until, modules, motivo,
         created_by, ended_by, ended_at, end_motivo)
       VALUES ($1, $2, $3, $4, 'TITULAR', $5::timestamptz, $6::timestamptz, ARRAY['traffic'], 'backfill', $7, $8, $9::timestamptz, $10)`,
      id, x.org, x.cli, user, de, ate, x.ator.userId, fimPor, fimPor ? ate : null, fimPor ? "transferencia_carteira" : null,
    );
  await ins(`${x.f.prefixo}-h1`, x.a, seg, qua, x.ator.userId);
  await ins(`${x.f.prefixo}-h2`, x.b, qua, null, null);

  const quem = async (d: string | Date) => (await s.titularEm(p, x.org, x.cli, new Date(d)))?.userId ?? null;
  assert.equal(await quem("2026-11-01T12:00:00.000Z"), null, "antes de segunda: ninguém");
  assert.equal(await quem(seg), x.a, "início fechado");
  assert.equal(await quem("2026-11-03T12:00:00.000Z"), x.a, "terça: A");
  assert.equal(await quem("2026-11-04T15:29:59.999Z"), x.a);
  assert.equal(await quem(qua), x.b, "fim aberto: no instante da troca já é B");
  assert.equal(await quem("2026-11-05T12:00:00.000Z"), x.b, "quinta: B");

  // Troca agora pelo serviço: o passado continua respondendo igual.
  // (legado do histórico inserido à mão: alinha antes, para a paridade valer)
  await p.$executeRawUnsafe(`UPDATE clients SET manager_id = $2, assigned_gestor_id = $2 WHERE id = $1`, x.cli, x.b);
  const antes = new Date();
  await dorme(5);
  const r = await s.transferirTitular(p, x.ator, { clientId: x.cli, userId: x.c, expectedTitularId: `${x.f.prefixo}-h2`, motivo: "reorganizacao_equipe" });
  assert.equal(await quem(antes), x.b);
  assert.equal(await quem(r.atribuicao.validFrom), x.c);
  assert.equal(await quem("2026-11-03T12:00:00.000Z"), x.a);
  await paridade(x.org, x.cli, x.c);
});

test("substituto: fim obrigatório, vigente até o fim, vencido fora da vigência, sobreposição e encerramento", { skip }, async () => {
  chaves(true);
  const s = await svc();
  const p = await db();
  const x = await cenario();
  const tit = await s.atribuirTitular(p, x.ator, { clientId: x.cli, userId: x.a, motivo: "inicio_atendimento", modules: ["traffic"] });

  assert.equal((await erro(s.designarSubstituto(p, x.ator, { clientId: x.cli, userId: x.c, validUntil: null, motivo: "ferias" }))).s, "422 SUBSTITUTO_SEM_FIM");
  assert.equal(
    (await erro(s.designarSubstituto(p, x.ator, { clientId: x.cli, userId: x.a, validUntil: new Date(Date.now() + 3_600_000), motivo: "ferias" }))).s,
    "422 REGRA_VIOLADA",
    "titular não é substituto de si",
  );
  assert.equal(
    (await erro(s.designarSubstituto(p, x.ator, {
      clientId: x.cli, userId: x.c, validFrom: new Date(Date.now() - 3_600_000), validUntil: new Date(Date.now() + 3_600_000), motivo: "ferias",
    }))).s,
    "422 REGRA_VIOLADA",
    "retroatribuição recusada",
  );

  // Substituto vencido (inserido direto: semana passada).
  const vencido = `${x.f.prefixo}-venc`;
  const dezDias = new Date(Date.now() - 10 * 86_400_000);
  const tresDias = new Date(Date.now() - 3 * 86_400_000);
  await p.$executeRawUnsafe(
    `INSERT INTO gov_assignments (id, organization_id, client_id, user_id, role, valid_from, valid_until, modules, motivo, created_by)
     VALUES ($1, $2, $3, $4, 'SUBSTITUTO', $5::timestamptz, $6::timestamptz, ARRAY['traffic'], 'ferias', $7)`,
    vencido, x.org, x.cli, x.b, dezDias.toISOString(), tresDias.toISOString(), x.ator.userId,
  );

  const fimSub = new Date(Date.now() + 2 * 3_600_000);
  const sub = await s.designarSubstituto(p, x.ator, { clientId: x.cli, userId: x.c, validUntil: fimSub, motivo: "cobertura_temporaria" });
  assert.equal(sub.validUntil?.getTime(), fimSub.getTime());
  assert.deepEqual(sub.modules, ["traffic"]);
  assert.equal(
    (await erro(s.designarSubstituto(p, x.ator, { clientId: x.cli, userId: x.c, validUntil: new Date(Date.now() + 86_400_000), motivo: "ferias" }))).s,
    "409 SOBREPOSICAO",
  );

  const ids = async (d: Date) => (await s.vigentesEm(p, x.org, x.cli, d)).map((v: Atribuicao) => `${v.role}:${v.userId}`);
  const agora = new Date(Date.now() + 1000);
  assert.deepEqual(await ids(agora), [`TITULAR:${x.a}`, `SUBSTITUTO:${x.c}`], "vencido fora; vigente dentro");
  assert.deepEqual(await ids(new Date(dezDias.getTime() + 86_400_000)), [`SUBSTITUTO:${x.b}`], "na semana passada, o vencido valia");
  assert.deepEqual(await ids(fimSub), [`TITULAR:${x.a}`], "no instante do fim o substituto já não vale");
  assert.deepEqual(await ids(new Date(fimSub.getTime() - 1)), [`TITULAR:${x.a}`, `SUBSTITUTO:${x.c}`]);

  // Encerrar o vencido: registra quem/por quê e NÃO mexe no fim (não vai para o futuro nem para agora).
  const ev = await s.encerrarAtribuicao(p, x.ator, { assignmentId: vencido, motivo: "fim_cobertura" });
  assert.equal(ev.validUntil?.getTime(), tresDias.getTime());
  assert.ok(ev.endedAt);

  // Encerrar o vigente com fim futuro mais cedo: encurta para `em`; de novo = 409; titular intacto.
  const em = new Date(Date.now() + 3_600_000);
  const curto = await s.encerrarAtribuicao(p, x.ator, { assignmentId: sub.id, motivo: "fim_cobertura", em });
  assert.equal(curto.validUntil?.getTime(), em.getTime());
  assert.equal((await erro(s.encerrarAtribuicao(p, x.ator, { assignmentId: sub.id, motivo: "fim_cobertura" }))).s, "409 VERSAO_DESATUALIZADA");
  assert.equal(
    (await erro(s.encerrarAtribuicao(p, x.ator, { assignmentId: tit.atribuicao.id, motivo: "fim_cobertura", em }))).s,
    "422 REGRA_VIOLADA",
    "titular encerra na hora",
  );
  await paridade(x.org, x.cli, x.a);
});

test("encerrar sem titular: o cliente fica sem titular, de novo = 409, transferência velha = 409, nova atribuição volta", { skip }, async () => {
  chaves(true);
  const s = await svc();
  const p = await db();
  const x = await cenario();
  const r1 = await s.atribuirTitular(p, x.ator, { clientId: x.cli, userId: x.a, motivo: "inicio_atendimento" });
  const dup = await erro(s.atribuirTitular(p, x.ator, { clientId: x.cli, userId: x.b, motivo: "inicio_atendimento" }));
  assert.equal(dup.s, "409 TITULAR_JA_EXISTE");
  assert.equal(dup.extra.atual, r1.atribuicao.id);
  assert.equal(
    (await erro(s.transferirTitular(p, x.ator, { clientId: x.cli, userId: x.a, expectedTitularId: r1.atribuicao.id, motivo: "transferencia_carteira" }))).s,
    "422 REGRA_VIOLADA",
    "transferir para o próprio titular",
  );

  await s.encerrarAtribuicao(p, x.ator, { assignmentId: r1.atribuicao.id, motivo: "cliente_encerrado" });
  await paridade(x.org, x.cli, null);
  assert.equal((await s.vigentesEm(p, x.org, x.cli, new Date(Date.now() + 1000))).length, 0);

  assert.equal((await erro(s.encerrarAtribuicao(p, x.ator, { assignmentId: r1.atribuicao.id, motivo: "cliente_encerrado" }))).s, "409 VERSAO_DESATUALIZADA");
  const velha = await erro(s.transferirTitular(p, x.ator, { clientId: x.cli, userId: x.b, expectedTitularId: r1.atribuicao.id, motivo: "transferencia_carteira" }));
  assert.equal(velha.s, "409 VERSAO_DESATUALIZADA");
  assert.equal(velha.extra.atual, null);
  await paridade(x.org, x.cli, null);

  const r2 = await s.atribuirTitular(p, x.ator, { clientId: x.cli, userId: x.b, motivo: "inicio_atendimento" });
  await paridade(x.org, x.cli, x.b);
  assert.equal(await contar(x.cli), 2);
  assert.equal((await s.titularEm(p, x.org, x.cli, new Date(Date.now() + 1000)))?.id, r2.atribuicao.id);
});

test("concorrência: duas trocas simultâneas em 2 conexões, uma vence e a outra recebe 409, sem 40P01", { skip }, async () => {
  chaves(true);
  const s = await svc();
  const p = await db();
  const [c1, c2, c3] = [await conexao(), await conexao(), await conexao()];

  /** Segura a trava do cliente na 3ª conexão até as duas chamadas estarem esperando por ela. */
  async function largada(cli: string, corrida: () => Promise<unknown>[]): Promise<PromiseSettledResult<unknown>[]> {
    let soltar!: () => void;
    const solta = new Promise<void>((r) => (soltar = r));
    let travou!: () => void;
    const travada = new Promise<void>((r) => (travou = r));
    const dono = c3.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('gov:assign:' || $1))`, cli);
      travou();
      await solta;
    }, { timeout: 20_000 });
    await travada;
    const r = Promise.allSettled(corrida());
    let esperando = 0;
    for (let i = 0; i < 250 && esperando < 2; i++) {
      const [{ n }] = await p.$queryRawUnsafe<Array<{ n: bigint }>>(
        `SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
      );
      esperando = Number(n);
      if (esperando < 2) await dorme(20);
    }
    soltar();
    assert.ok(esperando >= 2, "as duas trocas deveriam estar esperando a trava do cliente ao mesmo tempo");
    await dono;
    return r;
  }

  const { AtribuicaoErro, codigoPg } = s;
  const conferir = (r: PromiseSettledResult<unknown>[], codigoPerdedor: string, rodada: string) => {
    const ok = r.filter((v) => v.status === "fulfilled");
    const ruins = r.filter((v): v is PromiseRejectedResult => v.status === "rejected").map((v) => v.reason);
    for (const e of ruins) assert.notEqual(codigoPg(e), "40P01", `${rodada}: deadlock`);
    assert.equal(ok.length, 1, `${rodada}: ${ruins.map((e) => String(e?.message ?? e)).join(" | ")}`);
    assert.ok(ruins[0] instanceof AtribuicaoErro, `${rodada}: ${String(ruins[0])}`);
    assert.equal(`${ruins[0].status} ${ruins[0].code}`, codigoPerdedor, rodada);
  };

  for (let rodada = 0; rodada < 4; rodada++) {
    const x = await cenario();
    const r0 = await s.atribuirTitular(p, x.ator, { clientId: x.cli, userId: x.a, motivo: "inicio_atendimento" });
    const troca = (db: PrismaClient, user: string) =>
      s.transferirTitular(db, x.ator, { clientId: x.cli, userId: user, expectedTitularId: r0.atribuicao.id, motivo: "transferencia_carteira" });
    // rodadas pares: largada sincronizada na trava; ímpares: corrida livre
    const r = rodada % 2 === 0
      ? await largada(x.cli, () => [troca(c1, x.b), troca(c2, x.c)])
      : await Promise.allSettled([troca(c1, x.b), troca(c2, x.c)]);
    conferir(r, "409 VERSAO_DESATUALIZADA", `transferência ${rodada}`);
    const vencedor = (r.find((v) => v.status === "fulfilled") as PromiseFulfilledResult<{ atribuicao: Atribuicao }>).value.atribuicao.userId;
    await paridade(x.org, x.cli, vencedor);
    const [{ n }] = await p.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM gov_assignments WHERE client_id = $1 AND role = 'TITULAR' AND valid_until IS NULL`, x.cli,
    );
    assert.equal(Number(n), 1);
    assert.deepEqual((await eventos(x.cli)).map((e) => e.op), ["atribuir", "transferir"], "o perdedor não deixa evento");
  }

  for (let rodada = 0; rodada < 2; rodada++) {
    const x = await cenario();
    const primeira = (db: PrismaClient, user: string) =>
      s.atribuirTitular(db, x.ator, { clientId: x.cli, userId: user, motivo: "inicio_atendimento" });
    const r = await largada(x.cli, () => [primeira(c1, x.a), primeira(c2, x.b)]);
    conferir(r, "409 TITULAR_JA_EXISTE", `primeira atribuição ${rodada}`);
    assert.equal(await contar(x.cli), 1);
    const vencedor = (r.find((v) => v.status === "fulfilled") as PromiseFulfilledResult<{ atribuicao: Atribuicao }>).value.atribuicao.userId;
    await paridade(x.org, x.cli, vencedor);
  }
});

test("isolamento entre organizações: cliente, usuário e atribuição de outra organização", { skip }, async () => {
  chaves(true);
  const s = await svc();
  const p = await db();
  const A = await cenario();
  const B = await cenario();
  const rA = await s.atribuirTitular(p, A.ator, { clientId: A.cli, userId: A.a, motivo: "inicio_atendimento" });
  const antes = { n: await contar(A.cli), ev: (await eventos(A.cli)).length };

  // Dono de B sobre o cliente de A: 404 (não revela existência)
  assert.equal((await erro(s.atribuirTitular(p, B.ator, { clientId: A.cli, userId: B.a, motivo: "inicio_atendimento" }))).s, "404 CLIENTE_NAO_ENCONTRADO");
  assert.equal(
    (await erro(s.transferirTitular(p, B.ator, { clientId: A.cli, userId: B.a, expectedTitularId: rA.atribuicao.id, motivo: "transferencia_carteira" }))).s,
    "404 CLIENTE_NAO_ENCONTRADO",
  );
  assert.equal(
    (await erro(s.designarSubstituto(p, B.ator, { clientId: A.cli, userId: B.a, validUntil: new Date(Date.now() + 3_600_000), motivo: "ferias" }))).s,
    "404 CLIENTE_NAO_ENCONTRADO",
  );
  assert.equal((await erro(s.encerrarAtribuicao(p, B.ator, { assignmentId: rA.atribuicao.id, motivo: "desligamento" }))).s, "404 ATRIBUICAO_NAO_ENCONTRADA");
  // Dono de A atribuindo um gestor de B: 422
  assert.equal(
    (await erro(s.transferirTitular(p, A.ator, { clientId: A.cli, userId: B.a, expectedTitularId: rA.atribuicao.id, motivo: "transferencia_carteira" }))).s,
    "422 REGRA_VIOLADA",
  );
  assert.equal(
    (await erro(s.designarSubstituto(p, A.ator, { clientId: A.cli, userId: B.b, validUntil: new Date(Date.now() + 3_600_000), motivo: "ferias" }))).s,
    "422 REGRA_VIOLADA",
  );
  // Consultas com a organização errada não enxergam nada
  const depois = new Date(Date.now() + 1000);
  assert.equal(await s.titularEm(p, B.org, A.cli, depois), null);
  assert.deepEqual(await s.vigentesEm(p, B.org, A.cli, depois), []);
  assert.equal((await s.titularEm(p, A.org, A.cli, depois))?.id, rA.atribuicao.id);

  assert.equal(await contar(A.cli), antes.n);
  assert.equal((await eventos(A.cli)).length, antes.ev);
  await paridade(A.org, A.cli, A.a);

  // Usuário inativo e papel CLIENT da própria organização também não recebem
  const f = novaFabrica();
  const inativo = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: A.org, extra: { isActive: false } });
  const cliente = await f.usuario({ role: "CLIENT", clientIds: [], organizationId: A.org });
  for (const u of [inativo.id as string, cliente.id as string]) {
    assert.equal(
      (await erro(s.transferirTitular(p, A.ator, { clientId: A.cli, userId: u, expectedTitularId: rA.atribuicao.id, motivo: "transferencia_carteira" }))).s,
      "422 REGRA_VIOLADA",
    );
  }
});

test("chaves desligadas: 503 e nada gravado (nem atribuição, nem legado, nem trilha)", { skip }, async () => {
  const s = await svc();
  const p = await db();
  const x = await cenario();
  for (const [escrita, trilha, codigo] of [[false, false, "503 ATRIBUICAO_DESLIGADA"], [false, true, "503 ATRIBUICAO_DESLIGADA"], [true, false, "503 TRILHA_DESLIGADA"]] as const) {
    chaves(escrita, trilha);
    assert.equal((await erro(s.atribuirTitular(p, x.ator, { clientId: x.cli, userId: x.a, motivo: "inicio_atendimento" }))).s, codigo);
  }
  assert.equal(await contar(x.cli), 0);
  assert.equal((await eventos(x.cli)).length, 0);
  await paridade(x.org, x.cli, null);
});

test("PUT e POST /api/clients: com a chave, gestor direto = 422 USE_ATRIBUICAO; desligada = igual a hoje", { skip }, async () => {
  const p = await db();
  const x = await cenario();
  const { clientRoutes } = await import("../clients/clients.routes.js");
  // Igual a app.ts:37 (a pilha real registra o serializador de BigInt)
  (BigInt.prototype as any).toJSON ??= function (this: bigint) {
    return Number(this);
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: x.ator.userId, name: "Dono", role: "OWNER", organizationId: x.org, clientId: null, access: null } as any;
    next();
  });
  app.use(clientRoutes);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server!.once("listening", r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  const put = async (corpo: Record<string, unknown>) => {
    const r = await fetch(`${base}/api/clients/${x.cli}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
    const texto = await r.text();
    let body: Record<string, any>;
    try {
      body = JSON.parse(texto);
    } catch {
      body = { texto: texto.slice(0, 2000) };
    }
    return { status: r.status, body };
  };
  const legado = async () =>
    (await p.$queryRawUnsafe<Array<{ m: string | null; g: string | null; nome: string }>>(
      `SELECT manager_id AS m, assigned_gestor_id AS g, name AS nome FROM clients WHERE id = $1`, x.cli,
    ))[0];

  // Desligada: o PUT grava managerId/assignedGestorId como sempre
  chaves(false);
  let r = await put({ managerId: x.a, assignedGestorId: x.a });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await legado(), { m: x.a, g: x.a, nome: (await legado()).nome });

  // Ligada: mudar = 422 e nada muda; o formulário mandando o mesmo valor (e "" onde é null) passa
  chaves(true);
  r = await put({ managerId: x.b, name: "Outro nome" });
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "USE_ATRIBUICAO");
  assert.deepEqual(r.body.campos, ["managerId"]);
  assert.equal((await legado()).m, x.a);
  assert.notEqual((await legado()).nome, "Outro nome");
  r = await put({ managerId: null, assignedGestorId: x.a });
  assert.equal(r.status, 422);
  r = await put({ managerId: x.a, assignedGestorId: x.a, name: "Nome novo GT8" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await legado(), { m: x.a, g: x.a, nome: "Nome novo GT8" });

  // POST /api/clients: mesma regra (cliente novo nasce sem titular legado com a chave ligada)
  const post = async (corpo: Record<string, unknown>) => {
    const resp = await fetch(`${base}/api/clients`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
    const texto = await resp.text();
    let body: Record<string, any>;
    try {
      body = JSON.parse(texto);
    } catch {
      body = { texto: texto.slice(0, 2000) };
    }
    return { status: resp.status, body };
  };
  const nomeNovo = (n: string) => `GT8 post ${x.f.prefixo} ${n}`;
  const contarNome = async (nome: string) =>
    Number((await p.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM clients WHERE name = $1`, nome))[0].n);
  const managerDe = async (nome: string) =>
    (await p.$queryRawUnsafe<Array<{ m: string | null }>>(`SELECT manager_id AS m FROM clients WHERE name = $1`, nome))[0]?.m ?? null;

  chaves(true);
  for (const [n, corpo, campos] of [
    ["m", { managerId: x.a }, ["managerId"]],
    ["g", { assignedGestorId: x.a }, ["assignedGestorId"]],
    ["mg", { managerId: x.a, assignedGestorId: x.b }, ["managerId", "assignedGestorId"]],
  ] as const) {
    r = await post({ name: nomeNovo(n), ...corpo });
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.equal(r.body.code, "USE_ATRIBUICAO");
    assert.deepEqual(r.body.campos, campos);
    assert.equal(await contarNome(nomeNovo(n)), 0, "nada criado");
  }
  r = await post({ name: nomeNovo("vazio"), managerId: "", assignedGestorId: null });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await contarNome(nomeNovo("vazio")), 1);
  assert.equal(await managerDe(nomeNovo("vazio")), null);

  // Desligada: o POST grava managerId como sempre
  chaves(false);
  r = await post({ name: nomeNovo("desligada"), managerId: x.a });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await managerDe(nomeNovo("desligada")), x.a);
});
