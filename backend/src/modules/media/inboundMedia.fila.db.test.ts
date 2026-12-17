/**
 * 1.12, parte 2, com banco: job criado na transação da mensagem, chave desligada não cria, claim no banco
 * (dois workers nunca no mesmo cliente), media_ref zerado no fim, media_assets INBOUND com 90 dias.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { FetchLike, RespostaLike } from "./inboundMedia.js";
import type { DbFila, DepsFila, JobMidia } from "./inboundMedia.fila.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const FLAGS = ["WHATSAPP_INBOUND_CYCLE_ENABLED", "INBOUND_MEDIA_QUEUE_ENABLED"] as const;
const antes = Object.fromEntries(FLAGS.map((k) => [k, process.env[k]]));

const f = enabled ? novaFabrica() : null;
const contas: string[] = [];
const eventos: bigint[] = [];
const raizes: string[] = [];
let n = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

afterEach(() => {
  for (const k of FLAGS) if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k];
});

after(async () => {
  for (const r of raizes) await rm(r, { recursive: true, force: true });
  if (!f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM inbound_media_jobs WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM media_assets WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos})`;
  await p.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
  await p.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

async function numero() {
  const p = await db();
  const o = await f!.organizacao();
  const cli = await f!.cliente(o);
  const ext = `78${Date.now()}${++n}`;
  contas.push(ext);
  const conta = `${f!.prefixo}-ca-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${ext}, ${cli.id}, ${o.id}, 'CLIENT', 'nenhum', 'evogo')`;
  await f!.chip(cli, { status: "CONNECTED", organizationId: o.id, channelAccountId: conta, provider: "evogo" });
  return { org: o, cli, conta, ext };
}
type Num = Awaited<ReturnType<typeof numero>>;

/** Evento EvoGo com mídia (URL sintética) e o item da mensagem. */
async function itemComMidia(num: Num, pid: string, comMidia = true): Promise<string> {
  const p = await db();
  const body = { event: "Message", data: { Info: { ID: pid }, Message: comMidia ? { mediaUrl: `https://midia.evogo.exemplo.com.br/${pid}.png` } : { conversation: "" } } };
  const [e] = await p.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, body, body_bytes) VALUES ('whatsapp', ${JSON.stringify(body)}::jsonb, 100) RETURNING id`;
  eventos.push(e.id);
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at)
    VALUES (${e.id}, 'whatsapp', ${num.conta}, ${num.ext}, '5511977776666', ${num.cli.id}, ${num.org.id}, 'CLIENT', 'message',
      ${`message:${pid}`}, 'recebido', now())
    RETURNING id`;
  return r.id.toString();
}

async function jobs(clientId: string) {
  const p = await db();
  return p.$queryRaw<Array<{ id: bigint; state: string; media_ref: string | null; message_id: string | null; provider: string; attempts: number; asset_id: string | null; last_error: string | null; created_at: Date; inbound_item_id: bigint | null }>>`
    SELECT id, state, media_ref, message_id, provider, attempts, asset_id, last_error, created_at, inbound_item_id
    FROM inbound_media_jobs WHERE client_id = ${clientId} ORDER BY id`;
}

async function jobDireto(num: Num, pid: string, extra: { state?: string; ref?: string | null } = {}): Promise<bigint> {
  const p = await db();
  const ref = extra.ref === undefined ? JSON.stringify({ provedor: "evogo", url: `https://midia.evogo.exemplo.com.br/${pid}.png` }) : extra.ref;
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_media_jobs (client_id, organization_id, channel_account_id, provider_message_id, provider, media_ref, state, next_at)
    VALUES (${num.cli.id}, ${num.org.id}, ${num.conta}, ${pid}, 'evogo', ${ref}, ${extra.state ?? "recebido"}, now() - interval '1 minute')
    RETURNING id`;
  return r.id;
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
function resp(status: number, corpo: Buffer | null): RespostaLike {
  return {
    status,
    headers: { get: () => null },
    body: corpo ? (async function* () { yield corpo; })() : null,
    json: async () => ({}),
  };
}

async function deps(fetch: FetchLike): Promise<DepsFila> {
  const raiz = await mkdtemp(path.join(os.tmpdir(), "inmedia-db-"));
  raizes.push(raiz);
  return {
    db: (await db()) as unknown as DbFila,
    fetch,
    config: { maxBytes: 1024 * 1024, hosts: ["midia.evogo.exemplo.com.br"], timeoutMs: 5_000 },
    raiz,
    cotaCliente: 100 * 1024 * 1024,
    livreDisco: async () => null,
    tokenMeta: async () => null,
    graphVersion: "v21.0",
  };
}

test("job criado na mesma transação que grava a mensagem, sem baixar nada", { skip }, async () => {
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const num = await numero();
  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const itemId = await itemComMidia(num, "MID1");
  const r = await processarEntrada({ id: itemId });
  assert.equal(r.resultado, "feito");
  const [j, ...resto] = await jobs(num.cli.id);
  assert.equal(resto.length, 0);
  assert.equal(j.state, "recebido");
  assert.equal(j.attempts, 0, "nada baixado na entrada");
  assert.equal(j.message_id, r.messageId);
  assert.equal(j.provider, "evogo");
  assert.equal(j.inbound_item_id?.toString(), itemId);
  assert.deepEqual(JSON.parse(j.media_ref!), { provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/MID1.png" });
  // reprocesso do mesmo item: uma mensagem e um job
  await processarEntrada({ id: itemId });
  assert.equal((await jobs(num.cli.id)).length, 1);
  // mensagem sem mídia: nenhum job
  await processarEntrada({ id: await itemComMidia(num, "TXT1", false) });
  assert.equal((await jobs(num.cli.id)).length, 1);
});

test("job e mensagem caem juntos: falha na transação não deixa job solto", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const num = await numero();
  const p = await db();
  const { criarJobMidia } = await import("./inboundMedia.fila.js");
  await assert.rejects(p.$transaction(async (tx) => {
    await criarJobMidia(tx, {
      inboundItemId: BigInt(await itemComMidia(num, "ROLL1")), clientId: num.cli.id, organizationId: num.org.id,
      channelAccountId: num.conta, messageId: null as unknown as string, providerMessageId: "ROLL1", provedor: "evogo", mediaRef: "{}",
    });
    throw new Error("falha depois do insert");
  }));
  assert.equal((await jobs(num.cli.id)).length, 0);
});

test("chave desligada: a entrada grava a mensagem e não cria job", { skip }, async () => {
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  delete process.env.INBOUND_MEDIA_QUEUE_ENABLED;
  const num = await numero();
  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const r = await processarEntrada({ id: await itemComMidia(num, "OFF1") });
  assert.equal(r.resultado, "feito");
  assert.equal(r.gravou, true);
  assert.equal((await jobs(num.cli.id)).length, 0);
  const { criarJobMidia, rodarCicloMidia } = await import("./inboundMedia.fila.js");
  const p = await db();
  assert.equal(await criarJobMidia(p, { inboundItemId: 1n, clientId: num.cli.id, organizationId: num.org.id, channelAccountId: num.conta, messageId: r.messageId!, providerMessageId: "OFF1", provedor: "evogo", mediaRef: "{}" }), false);
  assert.equal((await jobs(num.cli.id)).length, 0);
  // ciclo também sai cedo
  const c = await rodarCicloMidia(await deps(async () => { throw new Error("não devia chamar"); }));
  assert.equal(c.pegos, 0);
});

test("dois workers ao mesmo tempo nunca pegam o mesmo cliente (índice único parcial)", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const a = await numero();
  const b = await numero();
  for (let i = 0; i < 3; i++) await jobDireto(a, `A${i}`);
  await jobDireto(b, "B0");
  const { pegarJob } = await import("./inboundMedia.fila.js");
  const p = await db();
  const agora = new Date();
  const meus = (js: Array<JobMidia | null>) => js.filter((j): j is JobMidia => !!j && (j.client_id === a.cli.id || j.client_id === b.cli.id));
  for (let rodada = 0; rodada < 5; rodada++) {
    const pegos = meus(await Promise.all(Array.from({ length: 6 }, () => pegarJob(p, agora))));
    const porCliente = new Map<string, number>();
    for (const j of pegos) porCliente.set(j.client_id, (porCliente.get(j.client_id) ?? 0) + 1);
    for (const [, qtd] of porCliente) assert.equal(qtd, 1, "um job por cliente");
    const [{ n: emAndamento }] = await p.$queryRaw<Array<{ n: number }>>`
      SELECT max(c)::int AS n FROM (SELECT count(*) c FROM inbound_media_jobs WHERE client_id IN (${a.cli.id}, ${b.cli.id}) AND state = 'processando' GROUP BY client_id) x`;
    assert.ok((emAndamento ?? 0) <= 1);
    // devolve para a próxima rodada disputar de novo
    await p.$executeRaw`UPDATE inbound_media_jobs SET state = 'recebido', locked_until = NULL WHERE client_id IN (${a.cli.id}, ${b.cli.id})`;
  }
  // com um job do cliente em andamento, nenhum outro dele é pego
  await p.$executeRaw`UPDATE inbound_media_jobs SET state = 'processando', locked_until = now() + interval '5 minutes' WHERE id = (SELECT min(id) FROM inbound_media_jobs WHERE client_id = ${a.cli.id})`;
  const pegos = meus(await Promise.all(Array.from({ length: 4 }, () => pegarJob(p, new Date()))));
  assert.ok(pegos.every((j) => j.client_id !== a.cli.id));
  // o banco recusa o segundo 'processando' do mesmo cliente mesmo sem o NOT EXISTS
  await assert.rejects(p.$executeRaw`UPDATE inbound_media_jobs SET state = 'processando' WHERE id = (SELECT max(id) FROM inbound_media_jobs WHERE client_id = ${a.cli.id})`);
});

test("sucesso: media_assets INBOUND com 90 dias, arquivo na pasta do cliente e media_ref zerado", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const num = await numero();
  await jobDireto(num, "OK1");
  const { rodarCicloMidia } = await import("./inboundMedia.fila.js");
  const d = await deps(async () => resp(200, PNG));
  const c = await rodarCicloMidia(d);
  assert.ok(c.feitos >= 1);
  const [j] = await jobs(num.cli.id);
  assert.equal(j.state, "feito");
  assert.equal(j.media_ref, null);
  assert.ok(j.asset_id);
  const p = await db();
  const [a] = await p.$queryRaw<Array<{ source: string; expires_at: Date; storage_path: string; mime_type: string; size_bytes: bigint }>>`
    SELECT source, expires_at, storage_path, mime_type, size_bytes FROM media_assets WHERE id = ${j.asset_id}`;
  assert.equal(a.source, "INBOUND");
  assert.equal(a.expires_at.getTime(), j.created_at.getTime() + 90 * 86400_000);
  assert.equal(a.mime_type, "image/png");
  assert.equal(Number(a.size_bytes), PNG.length);
  assert.ok(a.storage_path.startsWith(`media/${num.cli.id}/`));
  assert.deepEqual(await readFile(path.join(d.raiz, a.storage_path)), PNG);
  assert.deepEqual(await readdir(path.join(d.raiz, "media", ".tmp")).catch(() => []), []);
  // a biblioteca (source UPLOAD) não lista a mídia recebida
  const lista = await p.mediaAsset.findMany({ where: { clientId: num.cli.id, source: "UPLOAD" } });
  assert.equal(lista.length, 0);
});

test("falha definitiva zera media_ref; temporária volta para a fila com media_ref e espera", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const def = await numero();
  const tmp = await numero();
  const sem = await numero();
  await jobDireto(def, "D1");
  await jobDireto(tmp, "T1");
  await jobDireto(sem, "S1", { ref: null });
  const { pegarJob, processarJob } = await import("./inboundMedia.fila.js");
  const p = await db();
  const pegar = async (clientId: string) => {
    const outros = (await p.$queryRaw<Array<{ client_id: string }>>`SELECT DISTINCT client_id FROM inbound_media_jobs WHERE client_id <> ${clientId}`).map((r) => r.client_id);
    const j = await pegarJob(p, new Date(), outros);
    assert.equal(j?.client_id, clientId);
    return j!;
  };
  assert.equal((await processarJob(await pegar(def.cli.id), await deps(async () => resp(404, null)))).estado, "falhou");
  const [jd] = await jobs(def.cli.id);
  assert.equal(jd.state, "falhou");
  assert.equal(jd.media_ref, null);
  assert.equal(jd.last_error, "url_vencida");

  assert.equal((await processarJob(await pegar(tmp.cli.id), await deps(async () => resp(503, null)))).estado, "recebido");
  const [jt] = await jobs(tmp.cli.id);
  assert.equal(jt.state, "recebido");
  assert.ok(jt.media_ref);
  assert.equal(jt.last_error, "http_temporario");

  assert.equal((await processarJob(await pegar(sem.cli.id), await deps(async () => { throw new Error("não devia chamar"); }))).estado, "ignorado");
  const [js] = await jobs(sem.cli.id);
  assert.equal(js.state, "ignorado");
  assert.equal(js.media_ref, null);
});

test("lock vencido: volta para a fila; na última tentativa falha e zera media_ref; quem perdeu o lock não grava", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const num = await numero();
  const id = await jobDireto(num, "L1");
  const p = await db();
  const { soltarVencidos, processarJob, pegarJob } = await import("./inboundMedia.fila.js");
  const outros = (await p.$queryRaw<Array<{ client_id: string }>>`SELECT DISTINCT client_id FROM inbound_media_jobs WHERE client_id <> ${num.cli.id}`).map((r) => r.client_id);
  const velho = (await pegarJob(p, new Date(), outros))!;
  await p.$executeRaw`UPDATE inbound_media_jobs SET locked_until = now() - interval '1 second' WHERE id = ${id}`;
  assert.ok((await soltarVencidos(p, new Date())) >= 1);
  assert.equal((await jobs(num.cli.id))[0].state, "recebido");
  // o worker antigo termina depois: não sobrescreve
  assert.equal((await processarJob(velho, await deps(async () => resp(200, PNG)))).estado, "perdeu_lock");
  assert.equal((await jobs(num.cli.id))[0].state, "recebido");
  assert.equal((await p.$queryRaw<unknown[]>`SELECT 1 FROM media_assets WHERE client_id = ${num.cli.id}`).length, 0);
  await p.$executeRaw`UPDATE inbound_media_jobs SET state = 'processando', attempts = 5, locked_until = now() - interval '1 second' WHERE id = ${id}`;
  await soltarVencidos(p, new Date());
  const [j] = await jobs(num.cli.id);
  assert.equal(j.state, "falhou");
  assert.equal(j.media_ref, null);
});

test("limpeza diária não apaga o parcial de job em andamento", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const num = await numero();
  const id = await jobDireto(num, "P1", { state: "processando" });
  const p = await db();
  await p.$executeRaw`UPDATE inbound_media_jobs SET attempts = 2, locked_until = now() + interval '5 minutes' WHERE id = ${id}`;
  const { parciaisEmUso } = await import("./inboundMedia.fila.js");
  const { planMediaCleanup } = await import("./media.cleanup.js");
  const emUso = await parciaisEmUso(p);
  assert.ok(emUso.includes(`inj_${id}_2`));
  const plano = planMediaCleanup({
    now: Date.now(), assets: [], existingClientIds: new Set(), diskFiles: [],
    tmpFiles: [{ uploadId: `inj_${id}_2`, mtimeMs: 0 }, { uploadId: "inj_999999999_1", mtimeMs: 0 }],
    openUploadIds: new Set(emUso),
  });
  assert.deepEqual(plano.deleteTmp, ["inj_999999999_1"]);
});
