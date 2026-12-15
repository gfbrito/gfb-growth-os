/**
 * Purga de inbound_items (IG.2p) com banco. Linhas por SQL cru (generate_series).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/channels/inbound.purge.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const contas: string[] = [];
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const purge = () => import("./inbound.purge.js");
const cycle = () => import("./inbound.cycle.js");

const DIA = 24 * 3600_000;
const agora = new Date(Math.floor(Date.now() / 1000) * 1000);
const ha = (dias: number) => new Date(agora.getTime() - dias * DIA);

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await f.limpar();
  await p.$disconnect();
});

afterEach(async () => {
  if (enabled) await (await db()).$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
});

function novaConta(): string {
  const id = `77${Date.now()}${++seq}`;
  contas.push(id);
  return id;
}

async function cliente() {
  return (await f!.cliente()) as { id: string; organizationId: string };
}

async function item(ext: string, cli: { id: string; organizationId: string }, state: string, criado: Date, key: string) {
  const p = await db();
  await p.$executeRaw`INSERT INTO inbound_items (channel, external_account_id, sender_external_id, client_id, organization_id,
      scope, kind, dedupe_key, state, provider_at, created_at)
    VALUES ('instagram', ${ext}, ${`s-${key}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'dm', ${key}, ${state}, ${criado}, ${criado})`;
}

/** Itens em massa por generate_series, todos do mesmo estado e idade. */
async function massa(ext: string, cli: { id: string; organizationId: string }, n: number, state: string, criado: Date, prefixo: string) {
  const p = await db();
  await p.$executeRaw`INSERT INTO inbound_items (channel, external_account_id, sender_external_id, client_id, organization_id,
      scope, kind, dedupe_key, state, provider_at, created_at)
    SELECT 'instagram', ${ext}, 's' || g, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'dm', ${prefixo} || g, ${state}, ${criado}, ${criado}
    FROM generate_series(1, ${n}::int) g`;
}

async function contar(ext: string, state?: string): Promise<number> {
  const p = await db();
  const [r] = state
    ? await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) n FROM inbound_items WHERE external_account_id = ${ext} AND state = ${state}`
    : await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) n FROM inbound_items WHERE external_account_id = ${ext}`;
  return Number(r.n);
}

test("10.000 feitos de 20 dias saem enquanto o ciclo processa 50 recebidos", { skip, timeout: 120_000 }, async () => {
  const { purgeInboundItems } = await purge();
  const c = await cycle();
  c.resetInboundHandlersForTest();
  const cli = await cliente();
  const ext = novaConta();
  await massa(ext, cli, 10_000, "feito", ha(20), "velho");
  await massa(ext, cli, 50, "recebido", agora, "novo");
  const vistos = new Set<string>();
  c.registerInboundHandler("instagram", async (it) => {
    if (it.externalAccountId === ext) vistos.add(it.id);
    return "feito";
  });

  const cicloT0 = Date.now();
  const cicloP = c.runInboundCycleOnce({ now: agora, perAccount: 50, batch: 100 }).then((r) => ({ r, ms: Date.now() - cicloT0 }));
  let apagados = 0;
  let chamadas = 0;
  const purgaP = (async () => {
    for (;;) {
      const r = await purgeInboundItems({ agora });
      chamadas++;
      apagados += r.apagados;
      if (!r.parouNoTeto) break;
    }
  })();
  const [{ r, ms }] = await Promise.all([cicloP, purgaP]);
  console.log(`ciclo com purga em paralelo: ${ms} ms, alugados ${r.alugados}, purga em ${chamadas} chamada(s)`);

  assert.equal(apagados, 10_000);
  assert.equal(r.falhas, 0);
  assert.equal(r.feitos, 50);
  assert.equal(vistos.size, 50);
  assert.equal(await contar(ext, "feito"), 50);
});

test("itens novos ou de outros estados nunca saem", { skip }, async () => {
  const { purgeInboundItems } = await purge();
  const cli = await cliente();
  const ext = novaConta();
  await item(ext, cli, "feito", ha(13), "a");
  await item(ext, cli, "ignorado", ha(13), "b");
  await item(ext, cli, "falhou", ha(30), "c");
  await item(ext, cli, "recebido", ha(30), "d");
  await item(ext, cli, "processando", ha(30), "e");
  const r = await purgeInboundItems({ agora });
  assert.equal(r.parouNoTeto, false);
  assert.equal(await contar(ext), 5);
});

test("feito e ignorado com mais de 14 dias saem; o de 14 dias exatos fica", { skip }, async () => {
  const { purgeInboundItems } = await purge();
  const cli = await cliente();
  const ext = novaConta();
  await item(ext, cli, "feito", ha(15), "a");
  await item(ext, cli, "ignorado", ha(15), "b");
  await item(ext, cli, "feito", ha(14), "c");
  await purgeInboundItems({ agora });
  assert.equal(await contar(ext), 1);
});

test("depois da purga, o dedupe_key de um item de 13 dias ainda barra o reenvio", { skip }, async () => {
  const { purgeInboundItems } = await purge();
  const p = await db();
  const cli = await cliente();
  const ext = novaConta();
  await item(ext, cli, "feito", ha(13), "mesma");
  await item(ext, cli, "feito", ha(20), "outra");
  await purgeInboundItems({ agora });
  const reenvio = (key: string) => p.$executeRaw`INSERT INTO inbound_items (channel, external_account_id, client_id, organization_id, scope, kind, dedupe_key)
    VALUES ('instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'dm', ${key}) ON CONFLICT DO NOTHING`;
  assert.equal(await reenvio("mesma"), 0);
  assert.equal(await reenvio("outra"), 1);
});

test("teto: lote 100 e teto 3 apagam 300 e param no teto", { skip }, async () => {
  const { purgeInboundItems } = await purge();
  const cli = await cliente();
  const ext = novaConta();
  await massa(ext, cli, 450, "ignorado", ha(20), "t");
  const r = await purgeInboundItems({ agora, lote: 100, maxLotes: 3 });
  assert.deepEqual(r, { apagados: 300, lotes: 3, parouNoTeto: true });
  assert.equal(await contar(ext), 150);
  const r2 = await purgeInboundItems({ agora, lote: 100, maxLotes: 3 });
  assert.deepEqual(r2, { apagados: 150, lotes: 2, parouNoTeto: false });
});

test("o limite do lote vale mesmo com nested loop semi join", { skip }, async () => {
  const { purgeInboundItems } = await purge();
  const p = await db();
  await p.$transaction(async (tx) => {
    await tx.$executeRaw`CREATE TEMP TABLE inbound_items (LIKE public.inbound_items INCLUDING DEFAULTS) ON COMMIT DROP`;
    await tx.$executeRaw`CREATE UNIQUE INDEX ON inbound_items (id)`;
    await tx.$executeRaw`INSERT INTO inbound_items (channel, external_account_id, scope, kind, dedupe_key, state, created_at)
      SELECT 'instagram', 'plano', 'CLIENT', 'dm', g::text, 'ignorado', ${ha(20)} FROM generate_series(1, 450) g`;
    await tx.$executeRaw`ANALYZE inbound_items`;
    await tx.$executeRaw`SET LOCAL enable_hashjoin = off`;
    await tx.$executeRaw`SET LOCAL enable_mergejoin = off`;
    await tx.$executeRaw`SET LOCAL enable_hashagg = off`;
    await tx.$executeRaw`SET LOCAL enable_sort = off`;
    await tx.$executeRaw`SET LOCAL enable_material = off`;
    const r = await purgeInboundItems({ agora, lote: 100, maxLotes: 1, db: tx });
    assert.deepEqual(r, { apagados: 100, lotes: 1, parouNoTeto: true });
    const [restantes] = await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) n FROM inbound_items`;
    assert.equal(Number(restantes.n), 350);
  });
});

test("recusa dias menor que 14 sem apagar nada", { skip }, async () => {
  const { purgeInboundItems } = await purge();
  const cli = await cliente();
  const ext = novaConta();
  await item(ext, cli, "feito", ha(20), "a");
  await assert.rejects(purgeInboundItems({ agora, dias: 13 }));
  assert.equal(await contar(ext), 1);
});
