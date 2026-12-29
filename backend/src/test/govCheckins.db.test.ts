/**
 * GT.19 (05 §4.2.8 a §4.2.10): gov_checkin_obligations, gov_checkins e gov_notifications.
 * - `late` e `recorded_at` vêm do gatilho (relógio do servidor contra `due_at`), não da aplicação;
 * - um original por obrigação; retificação é linha nova com supersedes_id, só na cabeça e na mesma obrigação;
 * - gov_checkins recusa UPDATE, DELETE e TRUNCATE; a obrigação só aceita PENDENTE -> DISPENSADO_* e recusa DELETE e TRUNCATE;
 * - dedupe_key único com duas conexões ao mesmo tempo: uma linha só;
 * - isolamento por organização pelas FKs compostas;
 * - a volta do docs/SQL_MANUAL.md (seção GT.19), num schema descartável: recusa com dados; vazia, desfaz e a migração reaplica.
 * As linhas ficam no banco de teste (só-inserção e FKs RESTRICT): organizações novas por teste.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const PASTA = "20261229100000_gt_19_checkins";
const MIGRACAO = fileURLToPath(new URL(`../../prisma/migrations/${PASTA}/migration.sql`, import.meta.url));
const MANUAL = fileURLToPath(new URL("../../../docs/SQL_MANUAL.md", import.meta.url));

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../services/db.js");
  await prisma.$disconnect();
});

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

async function cenario() {
  const f = novaFabrica();
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const cli2 = await f.cliente(org);
  const u = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: org.id });
  return { f, org: org.id, cli: cli.id, cli2: cli2.id, user: u.id };
}
type Cenario = Awaited<ReturnType<typeof cenario>>;

const HORA = 3_600_000;
let seq = 0;

async function obrigacao(c: Cenario, o: { dueAt?: Date; cli?: string; org?: string; dia?: string; status?: string } = {}) {
  const p = await db();
  return p.govCheckinObligation.create({
    data: {
      organizationId: o.org ?? c.org,
      clientId: o.cli ?? c.cli,
      referenceDate: new Date(`${o.dia ?? `2031-01-${String(1 + (seq++ % 28)).padStart(2, "0")}`}T00:00:00Z`),
      subjectKey: `ad:${randomBytes(4).toString("hex")}`,
      status: o.status ?? "PENDENTE",
      responsibleUserId: c.user,
      responsibleRole: "TITULAR",
      dueAt: o.dueAt ?? new Date(Date.now() + HORA),
      mode: "SOMBRA",
      policyVersions: { "checkin.vencimento": 1 },
    },
  });
}

async function checkin(
  c: Cenario,
  obl: { id: string; organizationId: string; clientId: string },
  o: { supersedesId?: string; nota?: string; recordedAt?: Date; late?: boolean; org?: string; cli?: string } = {},
) {
  const p = await db();
  return p.govCheckin.create({
    data: {
      organizationId: o.org ?? obl.organizationId,
      clientId: o.cli ?? obl.clientId,
      obligationId: obl.id,
      supersedesId: o.supersedesId,
      resultado: "NORMAL",
      nota: o.nota,
      prefillSnapshot: { campos: [] },
      recordedBy: c.user,
      recordedRole: "TITULAR",
      recordedAt: o.recordedAt,
      late: o.late,
    },
  });
}

test("late e recorded_at pelo gatilho: o servidor decide, o que a aplicação manda é sobrescrito", { skip }, async () => {
  const c = await cenario();
  const vencida = await obrigacao(c, { dueAt: new Date(Date.now() - HORA) });
  const antes = Date.now();
  const atrasado = await checkin(c, vencida, { recordedAt: new Date("2020-01-01T00:00:00Z"), late: false });
  assert.equal(atrasado.late, true);
  assert.ok(atrasado.recordedAt.getTime() >= antes - 1000 && atrasado.recordedAt.getTime() <= Date.now() + 1000);

  const emDia = await obrigacao(c, { dueAt: new Date(Date.now() + HORA) });
  const pontual = await checkin(c, emDia, { recordedAt: new Date("2099-01-01T00:00:00Z"), late: true });
  assert.equal(pontual.late, false);
  assert.ok(pontual.recordedAt.getTime() <= Date.now() + 1000, "recorded_at do futuro passou");

  // pelo SQL cru também
  const p = await db();
  const cru = await obrigacao(c, { dueAt: new Date(Date.now() - 1000) });
  const [linha] = await p.$queryRaw<Array<{ late: boolean; recorded_at: Date }>>`
    INSERT INTO gov_checkins (id, organization_id, client_id, obligation_id, resultado, prefill_snapshot, recorded_by,
      recorded_role, recorded_at, late)
    VALUES (${`chk-${randomBytes(6).toString("hex")}`}, ${c.org}, ${c.cli}, ${cru.id}, 'PROBLEMA', '{}'::jsonb, ${c.user},
      'OWNER', '2000-01-01T00:00:00Z', false)
    RETURNING late, recorded_at`;
  assert.equal(linha.late, true);
  assert.ok(linha.recorded_at.getTime() > Date.parse("2026-01-01"));
});

test("retificação: um original por obrigação; linha nova na cabeça, com nota e na mesma obrigação; o original fica", { skip }, async () => {
  const c = await cenario();
  const obl = await obrigacao(c, { dueAt: new Date(Date.now() - HORA) });
  const outra = await obrigacao(c);
  const original = await checkin(c, obl);
  const deOutra = await checkin(c, outra);

  await assert.rejects(checkin(c, obl), /Unique constraint/); // T4: segundo original do mesmo dia
  await assert.rejects(checkin(c, obl, { supersedesId: original.id }), /gov_checkins_retificacao_chk/); // sem nota
  await assert.rejects(checkin(c, obl, { supersedesId: original.id, nota: "  " }), /gov_checkins_nota_chk/);
  await assert.rejects(checkin(c, obl, { supersedesId: deOutra.id, nota: "corrige" }), /já registrado da mesma obrigação/);
  await assert.rejects(checkin(c, obl, { supersedesId: "nao-existe", nota: "corrige" }), /já registrado da mesma obrigação/);

  const r1 = await checkin(c, obl, { supersedesId: original.id, nota: "corrige o resultado" });
  await assert.rejects(checkin(c, obl, { supersedesId: original.id, nota: "de novo no original" }), /só sobre a cabeça da cadeia/);
  const r2 = await checkin(c, obl, { supersedesId: r1.id, nota: "corrige a correção" });
  assert.equal(r1.late, true);
  assert.equal(r2.supersedesId, r1.id);

  const p = await db();
  const cadeia = await p.govCheckin.findMany({ where: { obligationId: obl.id }, orderBy: { recordedAt: "asc" } });
  assert.deepEqual(cadeia.map((x) => [x.id, x.supersedesId]), [[original.id, null], [r1.id, original.id], [r2.id, r1.id]]);
  const intacto = await p.govCheckin.findUniqueOrThrow({ where: { id: original.id } });
  assert.deepEqual([intacto.resultado, intacto.late, intacto.recordedAt.getTime()], ["NORMAL", original.late, original.recordedAt.getTime()]);
});

test("retificação: ciclo num INSERT só é recusado, com e sem original; cadeia linear num INSERT só passa", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const par = (obl: { id: string }, linhas: Array<[string, string]>) => {
    const valores = linhas
      .map(([id, sup]) => `('${id}', '${c.org}', '${c.cli}', '${obl.id}', '${sup}', 'NORMAL', 'corrige', '{}'::jsonb, '${c.user}', 'TITULAR')`)
      .join(", ");
    return p.$executeRawUnsafe(`INSERT INTO gov_checkins (id, organization_id, client_id, obligation_id, supersedes_id, resultado,
      nota, prefill_snapshot, recorded_by, recorded_role) VALUES ${valores}`);
  };
  const ids = () => [`rev-${randomBytes(5).toString("hex")}`, `rev-${randomBytes(5).toString("hex")}`];
  const contar = async (obl: { id: string }) =>
    Number((await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM gov_checkins WHERE obligation_id = ${obl.id}`)[0].n);
  const SEM_LINHA = /já registrado da mesma obrigação/;

  // Obrigação sem original: rev-a -> rev-b e rev-b -> rev-a no mesmo INSERT.
  const vazia = await obrigacao(c);
  const [a, b] = ids();
  await assert.rejects(par(vazia, [[a, b], [b, a]]), SEM_LINHA);
  await assert.rejects(par(vazia, [[b, a], [a, b]]), SEM_LINHA);
  assert.equal(await contar(vazia), 0);

  // Obrigação com original: o ciclo desconectado também cai, e a cadeia fica só com o original.
  const comOriginal = await obrigacao(c);
  const original = await checkin(c, comOriginal);
  const [x, y] = ids();
  await assert.rejects(par(comOriginal, [[x, y], [y, x]]), SEM_LINHA);
  assert.equal(await contar(comOriginal), 1);

  // Cadeia linear num INSERT só (x corrige o original, y corrige x): passa e chega ao original.
  assert.equal(await par(comOriginal, [[x, original.id], [y, x]]), 2);
  const cadeia = await p.govCheckin.findMany({ where: { obligationId: comOriginal.id }, orderBy: { recordedAt: "asc" } });
  assert.deepEqual(new Map(cadeia.map((k) => [k.id, k.supersedesId])), new Map([[original.id, null], [x, original.id], [y, x]]));
  // Ordem invertida (y antes de x): y aponta para linha que ainda não existe.
  const [u, v] = ids();
  await assert.rejects(par(comOriginal, [[v, u], [u, y]]), SEM_LINHA);
});

test("só-inserção: gov_checkins recusa UPDATE, DELETE e TRUNCATE", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const obl = await obrigacao(c);
  const ck = await checkin(c, obl);
  await assert.rejects(p.govCheckin.update({ where: { id: ck.id }, data: { late: true } }), /só de inserção/);
  await assert.rejects(p.$executeRaw`UPDATE gov_checkins SET recorded_at = recorded_at WHERE id = ${ck.id}`, /só de inserção/);
  await assert.rejects(p.govCheckin.delete({ where: { id: ck.id } }), /só de inserção/);
  await assert.rejects(p.$executeRawUnsafe(`TRUNCATE gov_checkins`), /só de inserção/);
  await assert.rejects(p.$executeRawUnsafe(`TRUNCATE gov_checkins CASCADE`), /só de inserção/);
  assert.equal((await p.govCheckin.findUniqueOrThrow({ where: { id: ck.id } })).late, false);
});

test("obrigação: só PENDENTE -> DISPENSADO_* sem check-in; DELETE e TRUNCATE recusados; chave natural sem lock", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const obl = await obrigacao(c);
  const ONLY = /só PENDENTE -> DISPENSADO_\*/;

  await assert.rejects(p.govCheckinObligation.update({ where: { id: obl.id }, data: { dueAt: new Date() } }), ONLY);
  await assert.rejects(p.govCheckinObligation.update({ where: { id: obl.id }, data: { status: "SUBSTITUIDO" } }), ONLY);
  await assert.rejects(
    p.govCheckinObligation.update({ where: { id: obl.id }, data: { status: "DISPENSADO_FOLGA" } }), // sem dispensed_at
    ONLY,
  );
  await assert.rejects(
    p.govCheckinObligation.update({ where: { id: obl.id }, data: { status: "DISPENSADO_FOLGA", dispensedAt: new Date(), dispenseReason: " " } }),
    /gov_checkin_obligations_dispensa_chk/,
  );
  await p.govCheckinObligation.update({ where: { id: obl.id }, data: { status: obl.status } }); // idêntico passa
  const disp = await p.govCheckinObligation.update({
    where: { id: obl.id },
    data: { status: "DISPENSADO_FOLGA", dispensedAt: new Date(), dispenseReason: "ausência lançada tarde" },
  });
  assert.equal(disp.status, "DISPENSADO_FOLGA");
  await assert.rejects(
    p.govCheckinObligation.update({ where: { id: obl.id }, data: { status: "DISPENSADO_FERIADO" } }),
    ONLY,
  );

  const comCheckin = await obrigacao(c);
  await checkin(c, comCheckin);
  await assert.rejects(
    p.govCheckinObligation.update({
      where: { id: comCheckin.id }, data: { status: "DISPENSADO_FOLGA", dispensedAt: new Date(), dispenseReason: "tarde" },
    }),
    /obrigação com check-in não é dispensada/,
  );

  await assert.rejects(p.govCheckinObligation.delete({ where: { id: obl.id } }), /não se apaga/);
  await assert.rejects(p.$executeRawUnsafe(`TRUNCATE gov_checkin_obligations CASCADE`), /não se apaga|só de inserção/);

  // CHECKs de responsável e status
  await assert.rejects(
    p.govCheckinObligation.create({
      data: {
        organizationId: c.org, clientId: c.cli, referenceDate: new Date("2031-02-01T00:00:00Z"), status: "PENDENTE",
        dueAt: new Date(), mode: "SOMBRA", policyVersions: {},
      },
    }),
    /gov_checkin_obligations_status_responsavel_chk/,
  );
  await assert.rejects(obrigacao(c, { status: "SEM_RESPONSAVEL" }), /gov_checkin_obligations_status_responsavel_chk/);

  // Chave natural: duas gerações (réplicas) do mesmo dia = 1 obrigação, sem lock.
  const gerar = () => p.$executeRaw`
    INSERT INTO gov_checkin_obligations (id, organization_id, client_id, reference_date, status, due_at, mode, policy_versions)
    VALUES (${`obl-${randomBytes(6).toString("hex")}`}, ${c.org}, ${c.cli2}, '2031-03-03', 'SEM_RESPONSAVEL', now(), 'SOMBRA', '{}')
    ON CONFLICT (organization_id, client_id, reference_date, kind, subject_key) DO NOTHING`;
  const n = await Promise.all([gerar(), gerar()]);
  assert.equal(n[0] + n[1], 1);
});

test("dedupe concorrente: duas conexões gravam o mesmo aviso ao mesmo tempo, fica uma linha", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  for (let rodada = 0; rodada < 3; rodada++) {
    const chave = `gov:checkin_vencido:${randomBytes(6).toString("hex")}:${c.user}`;
    let liberar!: () => void;
    const portao = new Promise<void>((r) => (liberar = r));
    const gravar = (comConflito: boolean) =>
      p.$transaction(async (tx) => {
        const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        await portao; // as duas transações abertas, cada uma na sua conexão
        const sql = `INSERT INTO gov_notifications (organization_id, client_id, recipient_user_id, kind, dedupe_key, detected_at,
            deliver_after, mode, state, payload)
          VALUES ($1, $2, $3, 'CHECKIN_VENCIDO', $4, now(), now(), 'ATIVO', 'pendente', '{"obligationId":"x"}'::jsonb)
          ${comConflito ? "ON CONFLICT (dedupe_key) DO NOTHING" : ""}`;
        const n = await tx.$executeRawUnsafe(sql, c.org, c.cli, c.user, chave);
        await new Promise((r) => setTimeout(r, 150)); // segura a linha: a outra espera o commit
        return { pid, n };
      }, { timeout: 20_000, maxWait: 10_000 });

    const comConflito = rodada < 2;
    const corrida = Promise.allSettled([gravar(comConflito), gravar(comConflito)]);
    await new Promise((r) => setTimeout(r, 100));
    liberar();
    const r = await corrida;
    const ok = r.filter((x): x is PromiseFulfilledResult<{ pid: number; n: number }> => x.status === "fulfilled").map((x) => x.value);
    if (rodada < 2) {
      assert.equal(ok.length, 2);
      assert.notEqual(ok[0].pid, ok[1].pid, "as duas gravações caíram na mesma conexão");
      assert.equal(ok[0].n + ok[1].n, 1, `rodada ${rodada}`);
    } else {
      // sem ON CONFLICT: a segunda espera o commit da primeira e recebe 23505
      assert.equal(ok.length, 1);
      const erro = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
      assert.match(String(erro.reason?.message ?? erro.reason), /23505|gov_notifications_dedupe_key_key|unique/i);
    }
    const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM gov_notifications WHERE dedupe_key = ${chave}`;
    assert.equal(n, 1n);
  }

  // Sem colunas de lease; SOMBRA nunca é enviado.
  const colunas = (await p.$queryRaw<Array<{ c: string }>>`
    SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'gov_notifications'`)
    .map((x) => x.c);
  assert.deepEqual(colunas.filter((x) => /lock|lease|claim/.test(x)), []);
  await assert.rejects(
    p.govNotification.create({
      data: {
        organizationId: c.org, recipientUserId: c.user, kind: "SEM_TITULAR", dedupeKey: `sombra-${randomBytes(4).toString("hex")}`,
        detectedAt: new Date(), deliverAfter: new Date(), mode: "SOMBRA", state: "enviado", sentAt: new Date(), payload: {},
      },
    }),
    /gov_notifications_mode_chk/,
  );
});

test("isolamento por organização: cliente, obrigação e aviso não cruzam organizações", { skip }, async () => {
  const p = await db();
  const a = await cenario();
  const b = await cenario();
  const FK = /Foreign key|foreign key|violates/;
  await assert.rejects(obrigacao(a, { cli: b.cli }), FK); // cliente de B com organização de A
  const oblA = await obrigacao(a);
  await assert.rejects(checkin(a, oblA, { org: b.org }), FK);
  await assert.rejects(checkin(a, oblA, { org: b.org, cli: b.cli }), FK);
  await assert.rejects(checkin(a, oblA, { cli: a.cli2 }), /gov_checkins_obrigacao_fkey|Foreign key/); // outro cliente, mesma organização
  await assert.rejects(
    p.govNotification.create({
      data: {
        organizationId: a.org, clientId: b.cli, recipientUserId: a.user, kind: "CHECKIN_VENCIDO",
        dedupeKey: `iso-${randomBytes(4).toString("hex")}`, detectedAt: new Date(), deliverAfter: new Date(), mode: "ATIVO",
        state: "pendente", payload: {},
      },
    }),
    FK,
  );
  await checkin(a, oblA);
  const visto = async (org: string) =>
    (await p.govCheckin.findMany({ where: { organizationId: org } })).map((x) => x.obligationId);
  assert.deepEqual(await visto(a.org), [oblA.id]);
  assert.deepEqual(await visto(b.org), []);
});

/** Separa um arquivo SQL em comandos: ignora comentário de linha, respeita aspas simples e corpo $$...$$. */
function comandos(sql: string): string[] {
  const out: string[] = [];
  let atual = "";
  let i = 0;
  let aspas = false;
  let dolar = false;
  while (i < sql.length) {
    const c = sql[i];
    if (!aspas && !dolar && c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (!aspas && c === "$" && sql[i + 1] === "$") {
      dolar = !dolar;
      atual += "$$";
      i += 2;
      continue;
    }
    if (!dolar && c === "'") aspas = !aspas;
    if (!aspas && !dolar && c === ";") {
      if (atual.trim()) out.push(atual.trim());
      atual = "";
      i++;
      continue;
    }
    atual += c;
    i++;
  }
  if (atual.trim()) out.push(atual.trim());
  return out;
}

function blocoDaVolta(): string[] {
  const texto = readFileSync(MANUAL, "utf8");
  const ini = texto.indexOf("## GT.19:");
  assert.ok(ini >= 0, "SQL_MANUAL.md sem a seção GT.19");
  const fim = texto.indexOf("\n## ", ini + 1);
  const secao = texto.slice(ini, fim < 0 ? undefined : fim);
  const bloco = [...secao.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.startsWith("-- volta GT.19\n"));
  assert.ok(bloco, 'seção GT.19 sem o bloco "-- volta GT.19"');
  return comandos(bloco);
}

test("volta do SQL_MANUAL num schema descartável: com dados recusa; vazia desfaz só a GT.19 e a migração reaplica", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const schema = `gt19_volta_${randomBytes(4).toString("hex")}`;
  const migracao = comandos(readFileSync(MIGRACAO, "utf8"));
  const volta = blocoDaVolta();
  assert.deepEqual([volta[0], volta.at(-1)], ["BEGIN", "COMMIT"]);
  const corpo = volta.slice(1, -1); // o teste inteiro já é uma transação que termina em ROLLBACK
  const FIM = new Error("rollback de propósito");

  await assert.rejects(
    p.$transaction(
      async (tx) => {
        const run = async (sqls: string[]) => {
          for (const s of sqls) await tx.$executeRawUnsafe(s);
        };
        const emSavepoint = async (nome: string, fn: () => Promise<void>) => {
          await tx.$executeRawUnsafe(`SAVEPOINT ${nome}`);
          await fn();
          await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${nome}`);
        };
        const objetos = async () => {
          const [r] = await tx.$queryRawUnsafe<Array<{ t: bigint; f: bigint; m: bigint }>>(
            `SELECT (SELECT count(*) FROM pg_class WHERE relnamespace = $1::regnamespace AND relkind = 'r'
                       AND relname IN ('gov_checkin_obligations', 'gov_checkins', 'gov_notifications')) AS t,
                    (SELECT count(*) FROM pg_proc WHERE pronamespace = $1::regnamespace) AS f,
                    (SELECT count(*) FROM "_prisma_migrations" WHERE migration_name = $2) AS m`,
            schema, PASTA,
          );
          return [Number(r.t), Number(r.f), Number(r.m)];
        };

        await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
        // As tabelas da GT.19 nascem no schema descartável; clients, users, tasks etc. vêm do public.
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
        await tx.$executeRawUnsafe(`CREATE TABLE "${schema}"."_prisma_migrations" ("migration_name" text NOT NULL)`);
        await tx.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" VALUES ($1)`, PASTA);
        await run(migracao);
        assert.deepEqual(await objetos(), [3, 4, 1]);

        // Com dados (um aviso só já basta): recusa e nada muda.
        await emSavepoint("com_aviso", async () => {
          await tx.$executeRawUnsafe(
            `INSERT INTO gov_notifications (organization_id, recipient_user_id, kind, dedupe_key, detected_at, deliver_after, mode,
               state, payload) VALUES ($1, $2, 'SEM_TITULAR', 'x', now(), now(), 'SOMBRA', 'sombra', '{}')`,
            c.org, c.user,
          );
          await assert.rejects(run(corpo), /GT\.19: há dados nas tabelas/);
        });
        await emSavepoint("com_obrigacao", async () => {
          await tx.$executeRawUnsafe(
            `INSERT INTO gov_checkin_obligations (id, organization_id, client_id, reference_date, status, due_at, mode, policy_versions)
             VALUES ('o1', $1, $2, '2031-01-01', 'SEM_RESPONSAVEL', now(), 'SOMBRA', '{}')`,
            c.org, c.cli,
          );
          await assert.rejects(run(corpo), /GT\.19: há dados nas tabelas/);
        });
        assert.deepEqual(await objetos(), [3, 4, 1]);

        // Vazia: desfaz tabelas, funções e a linha da migração; o public não perde nada.
        await run(corpo);
        assert.deepEqual(await objetos(), [0, 0, 0]);
        const [{ pub }] = await tx.$queryRawUnsafe<Array<{ pub: string | null }>>(`SELECT to_regclass('public.gov_checkins')::text AS pub`);
        assert.equal(pub, "gov_checkins");

        // Reaplica: a migração roda de novo e as regras voltam.
        await tx.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" VALUES ($1)`, PASTA);
        await run(migracao);
        assert.deepEqual(await objetos(), [3, 4, 1]);
        await tx.$executeRawUnsafe(
          `INSERT INTO gov_checkin_obligations (id, organization_id, client_id, reference_date, status, responsible_user_id,
             responsible_role, due_at, mode, policy_versions)
           VALUES ('o2', $1, $2, '2031-01-02', 'PENDENTE', $3, 'TITULAR', now() - interval '1 hour', 'ATIVO', '{}')`,
          c.org, c.cli, c.user,
        );
        const [{ late }] = await tx.$queryRawUnsafe<Array<{ late: boolean }>>(
          `INSERT INTO gov_checkins (id, organization_id, client_id, obligation_id, resultado, prefill_snapshot, recorded_by, recorded_role)
           VALUES ('k1', $1, $2, 'o2', 'NORMAL', '{}', $3, 'TITULAR') RETURNING late`,
          c.org, c.cli, c.user,
        );
        assert.equal(late, true);
        await assert.rejects(tx.$executeRawUnsafe(`DELETE FROM gov_checkins`), /só de inserção/);
        throw FIM;
      },
      { timeout: 60_000, maxWait: 10_000 },
    ),
    (e) => e === FIM,
  );

  const sobrou = await p.$queryRaw<unknown[]>`SELECT 1 FROM pg_namespace WHERE nspname = ${schema}`;
  assert.equal(sobrou.length, 0, "schema descartável ficou no banco");
});
