/**
 * 2.5-m, com banco: ramo de mídia da guarda automática (D17, 90 dias). Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const raizes: string[] = [];
let n = 0;
const DIA = 86400_000;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  for (const r of raizes) await rm(r, { recursive: true, force: true });
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM inbound_media_jobs WHERE client_id LIKE ${`${f.prefixo}%`}`;
  await p.$executeRaw`DELETE FROM media_assets WHERE client_id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

const existe = (abs: string) => stat(abs).then(() => true, () => false);

async function cenario() {
  const p = await db();
  const o = await f!.organizacao();
  const a = await f!.cliente(o);
  const b = await f!.cliente(o);
  const raiz = await mkdtemp(path.join(os.tmpdir(), "guarda-midia-"));
  raizes.push(raiz);
  const agora = new Date();
  const novo = async (cli: { id: string }, nome: string, source: "UPLOAD" | "INBOUND", idadeDias: number, expira: Date | null = null) => {
    const id = `${f!.prefixo}-${++n}-${nome}`;
    const rel = `media/${cli.id}/${id}.png`;
    await mkdir(path.join(raiz, "media", cli.id), { recursive: true });
    await writeFile(path.join(raiz, rel), "x");
    const criada = new Date(agora.getTime() - idadeDias * DIA);
    await p.$executeRaw`INSERT INTO media_assets (id, client_id, original_name, storage_path, mime_type, kind, size_bytes, source, expires_at, created_at)
      VALUES (${id}, ${cli.id}, 'a.png', ${rel}, 'image/png', 'IMAGE', 10, ${source}, ${expira}, ${criada})`;
    return { id, rel, abs: path.join(raiz, rel) };
  };
  const apagarArquivo = async (rel: string) => { await (await import("node:fs/promises")).unlink(path.join(raiz, rel)); };
  return { p, a, b, raiz, agora, novo, apagarArquivo };
}

async function linhas(p: Awaited<ReturnType<typeof db>>, ids: string[]) {
  const r = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM media_assets WHERE id = ANY(${ids}::text[])`;
  return new Set(r.map((x) => x.id));
}

test("simular só conta: nenhuma linha nem arquivo some", { skip }, async () => {
  const c = await cenario();
  const velha = await c.novo(c.a, "velha", "INBOUND", 100);
  const venc = await c.novo(c.a, "venc", "INBOUND", 5, new Date(c.agora.getTime() - DIA));
  const { runGuardaOnce } = await import("./guardaAutomatica.js");
  const r = await runGuardaOnce({ modo: "simular", db: c.p as never, agora: c.agora, apagarArquivo: c.apagarArquivo });
  assert.ok(r.midiaLinhas >= 2);
  assert.equal(r.midiaArquivos, 0);
  assert.equal((await linhas(c.p, [velha.id, venc.id])).size, 2);
  assert.ok(await existe(velha.abs) && await existe(venc.abs));
});

test("modo 1 apaga só a INBOUND velha ou vencida; UPLOAD, INBOUND nova e job em andamento ficam; um cliente não afeta o outro", { skip }, async () => {
  const c = await cenario();
  const velhaA = await c.novo(c.a, "velhaA", "INBOUND", 100);
  const vencB = await c.novo(c.b, "vencB", "INBOUND", 10, new Date(c.agora.getTime() - 3600_000));
  const novaA = await c.novo(c.a, "novaA", "INBOUND", 10, new Date(c.agora.getTime() + 80 * DIA));
  const novaB = await c.novo(c.b, "novaB", "INBOUND", 1);
  const uploadVelhoA = await c.novo(c.a, "upA", "UPLOAD", 400);
  const uploadVelhoB = await c.novo(c.b, "upB", "UPLOAD", 400, new Date(c.agora.getTime() - 300 * DIA));
  const parcial = path.join(c.raiz, "media", ".tmp", "inj_1_1.part");
  await mkdir(path.dirname(parcial), { recursive: true });
  await writeFile(parcial, "p");

  const { runGuardaOnce } = await import("./guardaAutomatica.js");
  const r = await runGuardaOnce({ modo: "apagar", db: c.p as never, agora: c.agora, apagarArquivo: c.apagarArquivo });
  assert.ok(r.midiaLinhas >= 3);
  const resta = await linhas(c.p, [velhaA, vencB, novaA, novaB, uploadVelhoA, uploadVelhoB].map((x) => x.id));
  assert.ok(!resta.has(velhaA.id) && !resta.has(vencB.id));
  for (const keep of [novaA, novaB, uploadVelhoA, uploadVelhoB]) assert.ok(resta.has(keep.id), keep.id);
  assert.ok(!(await existe(velhaA.abs)) && !(await existe(vencB.abs)));
  for (const keep of [novaA, novaB, uploadVelhoA, uploadVelhoB]) assert.ok(await existe(keep.abs), keep.rel);
  assert.ok(await existe(parcial), ".part intocado");
});

test("job em processando protege a mídia velha; sem apagarArquivo o ramo não roda", { skip }, async () => {
  const c = await cenario();
  const asset = await c.novo(c.a, "andando", "INBOUND", 120);
  const conta = `${f!.prefixo}-ca-${++n}`;
  await c.p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${`78${Date.now()}${n}`}, ${c.a.id}, ${c.a.organizationId}, 'CLIENT', 'nenhum', 'evogo')`;
  await c.p.$executeRaw`INSERT INTO inbound_media_jobs (client_id, organization_id, channel_account_id, provider_message_id, provider, media_ref, state, asset_id, next_at)
    VALUES (${c.a.id}, ${c.a.organizationId}, ${conta}, ${`${f!.prefixo}-pm-${n}`}, 'evogo', '{}', 'processando', ${asset.id}, now())`;
  const { runGuardaOnce } = await import("./guardaAutomatica.js");
  await runGuardaOnce({ modo: "apagar", db: c.p as never, agora: c.agora, apagarArquivo: c.apagarArquivo });
  assert.equal((await linhas(c.p, [asset.id])).size, 1);
  assert.ok(await existe(asset.abs));
  const sem = await c.novo(c.b, "semfn", "INBOUND", 200);
  await runGuardaOnce({ modo: "apagar", db: c.p as never, agora: c.agora });
  assert.equal((await linhas(c.p, [sem.id])).size, 1);
  await c.p.$executeRaw`DELETE FROM inbound_media_jobs WHERE client_id = ${c.a.id}`;
  await c.p.$executeRaw`DELETE FROM channel_accounts WHERE id = ${conta}`;
});
