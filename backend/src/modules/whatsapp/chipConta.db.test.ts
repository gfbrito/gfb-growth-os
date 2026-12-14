/**
 * V3.2-b/V3.2-c: preenchimento da conta do chip e da fila. Só SQL cru (colunas da V3.2 fora do cliente gerado).
 * Roda sobre o banco inteiro; as verificações olham só as linhas com o prefixo da fábrica.
 * Contagem (padrão) não grava; --aplicar grava em transações curtas; 23505 e trava esgotada não abortam.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { aplicarChips, aplicarFila, aplicarTudo, contarTudo, relatorioChips, MIGRACAO_V32 } from "./chipConta.js";

const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../../scripts/backfill-v3-2.mjs", import.meta.url));

/** Roda o script só com DATABASE_URL (sem JWT_*, COOKIE_SECRET, EVOLUTION_*): prova que não passa por env.ts. */
function script(args: string[]) {
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: BACKEND,
    encoding: "utf8",
    timeout: 120_000,
    env: { PATH: process.env.PATH ?? "", DATABASE_URL: process.env.DATABASE_URL ?? "", NODE_ENV: "test" },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const semAmbiente = {};

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_instances WHERE id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM migration_conflicts WHERE chave LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE external_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id LIKE ${like}`;
  await f.limpar();
  await p.$disconnect();
});

let n = 0;
async function chip(cli: string | null, phone = "5511999991234"): Promise<{ id: string; key: string }> {
  const p = await db();
  const id = `${f!.prefixo}-chip-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, phone)
    VALUES (${id}, ${cli}, ${id}, ${id}, ${phone})`;
  return { id, key: id };
}

async function fila(cli: string, key: string | null): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ob-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, expires_at)
    VALUES (${id}, ${cli}, ${key}, 'CHAT', ${id}, '5511900000000', 'CONTACT', 'oi', now() + interval '1 hour')`;
  return id;
}

type ChipLido = { id: string; provider: string | null; scope: string | null; organization_id: string | null; channel_account_id: string | null; client_id: string | null; status: string; instance_key: string };
async function lerChip(id: string): Promise<ChipLido> {
  const p = await db();
  const [c] = await p.$queryRaw<ChipLido[]>`SELECT id, provider, scope, organization_id, channel_account_id, client_id, status, instance_key FROM whatsapp_instances WHERE id = ${id}`;
  return c;
}

async function fotografia(): Promise<string> {
  const p = await db();
  const like = `${f!.prefixo}%`;
  const a = await p.$queryRaw<unknown[]>`SELECT * FROM whatsapp_instances WHERE id LIKE ${like} ORDER BY id`;
  const b = await p.$queryRaw<unknown[]>`SELECT id, channel_account_id FROM whatsapp_outbox WHERE id LIKE ${like} ORDER BY id`;
  const c = await p.$queryRaw<unknown[]>`SELECT id, client_id FROM channel_accounts WHERE external_id LIKE ${like} ORDER BY id`;
  const d = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM migration_conflicts`;
  return JSON.stringify([a, b, c, d], (_k, v) => (typeof v === "bigint" ? String(v) : v));
}

test("relatório, contagem sem gravar, ligação dos chips e da fila, colisão e segunda rodada", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  const cli1 = await f!.cliente(org);
  const cli2 = await f!.cliente(org);
  const cli3 = await f!.cliente(org);
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value)
    VALUES (${org.id}, 'whatsapp.gateway', ${JSON.stringify({ provider: "evolution", url: "https://evo.exemplo.com", token: "t" })}::jsonb)`;

  const A = await chip(cli1.id);
  const B = await chip(cli2.id);
  const C = await chip(null, "5511988887777");
  // D: chip do cliente 1 cuja conta ativa já é do cliente 3.
  const D = await chip(cli1.id);
  const contaOutro = `${f!.prefixo}-ca-outro`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${contaOutro}, 'whatsapp', ${D.key}, ${cli3.id}, ${org.id}, 'CLIENT', 'nenhum', 'evolution')`;

  const obA = await fila(cli1.id, A.key);
  const obB = await fila(cli2.id, B.key);
  const obSem = await fila(cli1.id, null);
  const obC = await fila(cli1.id, C.key);
  const obD = await fila(cli1.id, D.key);
  const obOutro = await fila(cli2.id, A.key);

  const rel = await relatorioChips(p, semAmbiente);
  const meus = rel.chipsSemCliente.filter((c) => c.id.startsWith(f!.prefixo));
  assert.deepEqual(meus, [{ id: C.id, instanceKey: C.key, final: "7777" }]);
  assert.ok(!JSON.stringify(rel).includes("5511988887777"));

  const antes = await fotografia();
  const conta = await contarTudo(p, { lote: 2, envCfg: semAmbiente });
  assert.ok(conta.chips.ligariam >= 2);
  assert.ok(conta.chips.contasNovas >= 2);
  assert.ok(conta.chips.colisoesNovas >= 1);
  assert.ok(conta.chips.semClienteAMarcar >= 1);
  assert.ok(conta.fila.ligariam >= 2, "a contagem da fila vê os chips que esta rodada ligaria");
  assert.ok(conta.fila.outroCliente >= 1);
  assert.equal(await fotografia(), antes, "contagem não grava nada");

  const r1 = await aplicarChips(p, { lote: 1, envCfg: semAmbiente });
  assert.ok(r1.lotes > 3, "lote de 1 roda em várias voltas");
  assert.ok(r1.colisoesNovas >= 1);

  for (const [x, cli] of [[A, cli1], [B, cli2]] as const) {
    const c = await lerChip(x.id);
    assert.equal(c.scope, "CLIENT");
    assert.equal(c.organization_id, org.id);
    assert.equal(c.provider, "evolution");
    assert.equal(c.status, "DISCONNECTED");
    assert.equal(c.client_id, cli.id);
    assert.equal(c.instance_key, x.key);
    const [conta] = await p.$queryRaw<Array<{ channel: string; client_id: string; external_id: string; scope: string; login_type: string; meta_app_key: string }>>`
      SELECT channel, client_id, external_id, scope, login_type, meta_app_key FROM channel_accounts WHERE id = ${c.channel_account_id}`;
    assert.deepEqual(conta, { channel: "whatsapp", client_id: cli.id, external_id: x.key, scope: "CLIENT", login_type: "evolution", meta_app_key: "nenhum" });
  }

  const c = await lerChip(C.id);
  assert.equal(c.scope, "AGENCY_SHARED");
  assert.equal(c.channel_account_id, null);
  assert.equal(c.provider, null);
  const [{ n: contasC }] = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM channel_accounts WHERE external_id = ${C.key}`;
  assert.equal(contasC, 0n);

  const d = await lerChip(D.id);
  assert.equal(d.channel_account_id, null);
  assert.equal(d.scope, null);
  const conflitos = await p.$queryRaw<Array<{ tabela: string; ids: string[] }>>`
    SELECT tabela, ids FROM migration_conflicts WHERE migracao = ${MIGRACAO_V32} AND chave = ${D.key}`;
  assert.deepEqual(conflitos, [{ tabela: "whatsapp_instances", ids: [D.id, contaOutro] }]);

  const f1 = await aplicarFila(p, { lote: 1 });
  assert.ok(f1.porLote.length >= 2);
  assert.ok(f1.outroCliente >= 1);
  const linhas = await p.$queryRaw<Array<{ id: string; channel_account_id: string | null }>>`
    SELECT id, channel_account_id FROM whatsapp_outbox WHERE id = ANY(${[obA, obB, obSem, obC, obD, obOutro]}::text[])`;
  const porId = Object.fromEntries(linhas.map((l) => [l.id, l.channel_account_id]));
  assert.equal(porId[obA], (await lerChip(A.id)).channel_account_id);
  assert.equal(porId[obB], (await lerChip(B.id)).channel_account_id);
  assert.equal(porId[obSem], null);
  assert.equal(porId[obC], null);
  assert.equal(porId[obD], null);
  assert.equal(porId[obOutro], null, "conta do cliente 1 não vai para a fila do cliente 2");

  const depois = await fotografia();
  const r2 = await aplicarChips(p, { envCfg: semAmbiente });
  const f2 = await aplicarFila(p, {});
  assert.equal(r2.ligados, 0);
  assert.equal(r2.colisoesNovas, 0);
  assert.equal(r2.semClienteMarcados, 0);
  assert.equal(f2.ligadas, 0);
  assert.equal(await fotografia(), depois);
});

test("23505 na criação da conta (outro processo criou a mesma) não aborta: relê e segue", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  const cli1 = await f!.cliente(org);
  const cli2 = await f!.cliente(org);
  const E = await chip(cli1.id); // a corrida cria a conta do mesmo cliente: reaproveita
  const G = await chip(cli1.id); // a corrida cria a conta de outro cliente: colisão
  const H = await chip(cli1.id); // sem corrida: conta nova
  const contaE = `${f!.prefixo}-ca-corrida-e`;
  const contaG = `${f!.prefixo}-ca-corrida-g`;
  const disparos: string[] = [];
  const r = await aplicarChips(p, {
    envCfg: semAmbiente,
    // Fora da transação do backfill (outra conexão), como outro processo faria entre o SELECT e o INSERT.
    antesDeCriarConta: async (key) => {
      disparos.push(key);
      if (key === E.key)
        await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
          VALUES (${contaE}, 'whatsapp', ${E.key}, ${cli1.id}, ${org.id}, 'CLIENT', 'nenhum', 'evolution')`;
      if (key === G.key)
        await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
          VALUES (${contaG}, 'whatsapp', ${G.key}, ${cli2.id}, ${org.id}, 'CLIENT', 'nenhum', 'evolution')`;
    },
  });
  assert.ok(disparos.includes(E.key) && disparos.includes(G.key) && disparos.includes(H.key));
  assert.equal(r.corridasResolvidas, 2);
  assert.equal(r.corrida, 0);
  assert.equal((await lerChip(E.id)).channel_account_id, contaE, "relê e reaproveita a conta criada pelo outro");
  assert.equal((await lerChip(G.id)).channel_account_id, null);
  const conflitos = await p.$queryRaw<Array<{ ids: string[] }>>`
    SELECT ids FROM migration_conflicts WHERE migracao = ${MIGRACAO_V32} AND chave = ${G.key} AND resolved_at IS NULL`;
  assert.deepEqual(conflitos, [{ ids: [G.id, contaG] }]);
  const h = await lerChip(H.id);
  assert.ok(h.channel_account_id, "o chip depois da corrida também foi ligado: o run não abortou");
  const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM channel_accounts WHERE external_id = ${E.key}`;
  assert.equal(n, 1n, "a conta criada pelo backfill na tentativa que deu 23505 foi desfeita");
});

test("trava esgotada (lock_timeout 3s) conta em travados e segue, sem esperar para sempre", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const preso = await chip(cli.id);
  const livre = await chip(cli.id);
  let soltar!: () => void;
  const solto = new Promise<void>((r) => (soltar = r));
  let travou!: () => void;
  const travado = new Promise<void>((r) => (travou = r));
  // Outra transação segura a linha do chip, como o app faria.
  const segurando = p.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM whatsapp_instances WHERE id = ${preso.id} FOR UPDATE`;
      travou();
      await solto;
    },
    { timeout: 60_000 },
  );
  await travado;
  const t0 = Date.now();
  let r;
  try {
    r = await aplicarChips(p, { envCfg: semAmbiente });
  } finally {
    soltar();
    await segurando;
  }
  assert.ok(Date.now() - t0 < 30_000);
  assert.ok(r.travados >= 1);
  assert.equal((await lerChip(preso.id)).channel_account_id, null);
  assert.ok((await lerChip(livre.id)).channel_account_id, "o chip seguinte foi ligado");
  const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM channel_accounts WHERE external_id = ${preso.key}`;
  assert.equal(n, 0n, "a conta do chip travado foi desfeita junto");
  // Rodada seguinte, sem trava: liga.
  await aplicarChips(p, { envCfg: semAmbiente });
  assert.ok((await lerChip(preso.id)).channel_account_id);
});

test("script: padrão só conta (nada muda); --aplicar grava; segundo --aplicar não muda nada", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value)
    VALUES (${org.id}, 'whatsapp.gateway', ${JSON.stringify({ provider: "evolution", url: "https://evo.exemplo.com", token: "t" })}::jsonb)`;
  const X = await chip(cli.id);
  const Y = await chip(null, "5511977776666");
  const obX = await fila(cli.id, X.key);

  const antes = await fotografia();
  for (const args of [[], ["--lote", "1"], ["--relatorio"]]) {
    const r = script(args);
    assert.equal(r.code, 0, `${args.join(" ")}: ${r.err}`);
    assert.match(r.out, /nada foi gravado/);
    assert.doesNotMatch(r.out, /5511977776666/);
  }
  assert.equal(await fotografia(), antes, "sem --aplicar nada muda");

  const a1 = script(["--aplicar", "--lote=1"]);
  assert.equal(a1.code, 0, a1.err);
  assert.match(a1.out, /Concluído/);
  const x = await lerChip(X.id);
  assert.ok(x.channel_account_id);
  assert.equal(x.provider, "evolution");
  assert.equal((await lerChip(Y.id)).scope, "AGENCY_SHARED");
  const [{ conta }] = await p.$queryRaw<Array<{ conta: string | null }>>`SELECT channel_account_id AS conta FROM whatsapp_outbox WHERE id = ${obX}`;
  assert.equal(conta, x.channel_account_id);

  const depois = await fotografia();
  const a2 = script(["--aplicar"]);
  assert.equal(a2.code, 0, a2.err);
  assert.equal(await fotografia(), depois, "segunda rodada idempotente");
});

test("script: opção desconhecida sai com 2 e não grava", { skip }, async () => {
  const antes = await fotografia();
  const r = script(["--aplicar", "--dryrun"]);
  assert.equal(r.code, 2);
  assert.equal(await fotografia(), antes);
});
