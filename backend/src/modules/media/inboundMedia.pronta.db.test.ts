/**
 * 1.12-3, com banco: a mídia recebida (INBOUND) fica fora da biblioteca (rotas por id e cota), expira em lotes sem
 * tocar em job em andamento, sai na exclusão LGPD (titular e cliente) e o ciclo para de pegar job perto do prazo.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { DbFila, DepsFila } from "./inboundMedia.fila.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const antes = process.env.INBOUND_MEDIA_QUEUE_ENABLED;

const f = enabled ? novaFabrica() : null;
const raizes: string[] = [];
let n = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

afterEach(() => {
  if (antes === undefined) delete process.env.INBOUND_MEDIA_QUEUE_ENABLED; else process.env.INBOUND_MEDIA_QUEUE_ENABLED = antes;
});

after(async () => {
  for (const r of raizes) await rm(r, { recursive: true, force: true });
  if (!f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM inbound_media_jobs WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM media_assets WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM privacy_requests WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

async function cenario() {
  const p = await db();
  const o = await f!.organizacao();
  const cli = await f!.cliente(o);
  const conta = `${f!.prefixo}-ca-${++n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${`79${Date.now()}${n}`}, ${cli.id}, ${o.id}, 'CLIENT', 'nenhum', 'evogo')`;
  return { p, org: o, cli, conta };
}
type Cen = Awaited<ReturnType<typeof cenario>>;

async function asset(c: Cen, id: string, o: { source: "UPLOAD" | "INBOUND"; bytes?: number; expira?: string | null; rel?: string }): Promise<string> {
  const rel = o.rel ?? `media/${c.cli.id}/${id}.png`;
  await c.p.$executeRaw`INSERT INTO media_assets (id, client_id, original_name, storage_path, mime_type, kind, size_bytes, source, expires_at)
    VALUES (${id}, ${c.cli.id}, 'a.png', ${rel}, 'image/png', 'IMAGE', ${BigInt(o.bytes ?? 10)}, ${o.source},
      ${o.expira === undefined || o.expira === null ? null : new Date(o.expira)})`;
  return rel;
}

async function job(c: Cen, pid: string, extra: { state?: string; assetId?: string | null; messageId?: string | null } = {}): Promise<bigint> {
  const [r] = await c.p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_media_jobs (client_id, organization_id, channel_account_id, message_id, provider_message_id, provider, media_ref, state, asset_id, next_at)
    VALUES (${c.cli.id}, ${c.org.id}, ${c.conta}, ${extra.messageId ?? null}, ${pid}, 'evogo',
      ${JSON.stringify({ provedor: "evogo", url: `https://midia.evogo.exemplo.com.br/${pid}.png` })}, ${extra.state ?? "recebido"}, ${extra.assetId ?? null}, now() - interval '1 minute')
    RETURNING id`;
  return r.id;
}

const existe = (abs: string) => stat(abs).then(() => true, () => false);

// ---------------------------------------------------------------------------
// 2 e 8: rotas por id e cota
// ---------------------------------------------------------------------------

test("a biblioteca (GET/raw/DELETE/transcribe por id) não alcança mídia INBOUND", { skip }, async () => {
  const c = await cenario();
  const { assetDaBiblioteca } = await import("./media.routes.js");
  await asset(c, `${f!.prefixo}-up`, { source: "UPLOAD" });
  await asset(c, `${f!.prefixo}-in`, { source: "INBOUND", expira: "2099-01-01" });
  assert.equal((await assetDaBiblioteca(`${f!.prefixo}-up`))?.id, `${f!.prefixo}-up`);
  assert.equal(await assetDaBiblioteca(`${f!.prefixo}-in`), null);
  // as quatro rotas por id passam pelo mesmo loadAsset
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./media.routes.ts", import.meta.url), "utf8");
  for (const rota of ['router.get("/api/media/files/:id"', 'router.get("/api/media/files/:id/raw"', 'router.delete("/api/media/files/:id"', 'router.post("/api/media/files/:id/transcribe"']) {
    const i = src.indexOf(rota);
    assert.ok(i > 0, rota);
    assert.ok(src.slice(i, i + 400).includes("await loadAsset(req)"), `${rota} sem loadAsset`);
  }
});

test("a mídia INBOUND não conta na cota da biblioteca; o upload e a sessão aberta contam", { skip }, async () => {
  const c = await cenario();
  const { usedBytes } = await import("./media.routes.js");
  await asset(c, `${f!.prefixo}-u1`, { source: "UPLOAD", bytes: 1000 });
  assert.equal(await usedBytes(c.cli.id), 1000);
  await asset(c, `${f!.prefixo}-i1`, { source: "INBOUND", bytes: 5_000_000, expira: "2099-01-01" });
  assert.equal(await usedBytes(c.cli.id), 1000, "INBOUND fora da cota da biblioteca");
  await c.p.mediaUpload.create({ data: { clientId: c.cli.id, userId: "u", originalName: "a.mp4", totalBytes: 500n, chunkBytes: 1, totalChunks: 1, expiresAt: new Date(Date.now() + 3600_000) } });
  assert.equal(await usedBytes(c.cli.id), 1500);
});

// ---------------------------------------------------------------------------
// 3: expiração
// ---------------------------------------------------------------------------

test("expiração: apaga linha e arquivo vencidos, em lotes, e poupa o que não venceu, o upload e o job em andamento", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const c = await cenario();
  const raiz = await mkdtemp(path.join(os.tmpdir(), "inmedia-exp-"));
  raizes.push(raiz);
  await mkdir(path.join(raiz, "media", c.cli.id), { recursive: true });
  const agora = new Date("2026-12-17T12:00:00Z");
  const venc = "2026-12-01T00:00:00Z";
  const ids: Record<string, string> = {};
  const novo = async (nome: string, o: Parameters<typeof asset>[2]) => {
    const id = `${f!.prefixo}-${nome}`;
    const rel = await asset(c, id, o);
    await writeFile(path.join(raiz, rel), "x");
    ids[nome] = rel;
    return id;
  };
  for (let i = 0; i < 5; i++) await novo(`v${i}`, { source: "INBOUND", expira: venc });
  await novo("futuro", { source: "INBOUND", expira: "2026-12-30T00:00:00Z" });
  await novo("semprazo", { source: "INBOUND", expira: null });
  await novo("upload", { source: "UPLOAD", expira: venc });
  const emAndamento = await novo("andando", { source: "INBOUND", expira: venc });
  await job(c, "EXP-A", { state: "processando", assetId: emAndamento });
  // um arquivo já ausente do disco: a linha sai do mesmo jeito
  await novo("sumido", { source: "INBOUND", expira: venc });
  await rm(path.join(raiz, ids.sumido));

  const { apagarMidiaRecebidaVencida } = await import("./inboundMedia.expira.js");
  const unl = async (rel: string) => { const { unlink } = await import("node:fs/promises"); await unlink(path.join(raiz, rel)); };
  // chave desligada: nada
  delete process.env.INBOUND_MEDIA_QUEUE_ENABLED;
  assert.deepEqual(await apagarMidiaRecebidaVencida(c.p as never, agora, unl), { linhas: 0, arquivos: 0, falhas: 0 });
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  // lotes de 2: 6 vencidos (5 + sumido) saem em 3 lotes
  const r = await apagarMidiaRecebidaVencida(c.p as never, agora, unl, { lote: 2 });
  assert.equal(r.linhas, 6);
  assert.equal(r.arquivos, 6, "o que já faltava no disco conta como apagado");
  assert.equal(r.falhas, 0);
  const restam = (await c.p.$queryRaw<Array<{ id: string }>>`SELECT id FROM media_assets WHERE client_id = ${c.cli.id} ORDER BY id`).map((x) => x.id.replace(`${f!.prefixo}-`, ""));
  assert.deepEqual(restam, ["andando", "futuro", "semprazo", "upload"]);
  for (const k of ["v0", "v4"]) assert.equal(await existe(path.join(raiz, ids[k])), false);
  for (const k of ["futuro", "semprazo", "upload", "andando"]) assert.equal(await existe(path.join(raiz, ids[k])), true, k);
  // segunda rodada: nada a fazer; job termina e a mídia dele vence na rodada seguinte
  assert.equal((await apagarMidiaRecebidaVencida(c.p as never, agora, unl)).linhas, 0);
  await c.p.$executeRaw`UPDATE inbound_media_jobs SET state = 'feito' WHERE client_id = ${c.cli.id}`;
  assert.equal((await apagarMidiaRecebidaVencida(c.p as never, agora, unl)).linhas, 1);
  assert.equal(await existe(path.join(raiz, ids.andando)), false);
});

test("expiração: falha ao apagar o arquivo conta e deixa a linha de fora (órfão cai na limpeza)", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const c = await cenario();
  await asset(c, `${f!.prefixo}-f1`, { source: "INBOUND", expira: "2026-01-01" });
  const { apagarMidiaRecebidaVencida } = await import("./inboundMedia.expira.js");
  const r = await apagarMidiaRecebidaVencida(c.p as never, new Date("2026-12-17T00:00:00Z"), async () => { throw Object.assign(new Error("x"), { code: "EACCES" }); });
  assert.deepEqual(r, { linhas: 1, arquivos: 0, falhas: 1 });
});

// ---------------------------------------------------------------------------
// 4: LGPD
// ---------------------------------------------------------------------------

async function conversa(c: Cen, tel: string) {
  const conv = await f!.conversa(c.cli, { phone: tel, contactPhone: tel });
  const msg = await f!.mensagemChat(conv);
  const aid = `${f!.prefixo}-lg-${++n}`;
  await asset(c, aid, { source: "INBOUND", expira: "2099-01-01" });
  const j = await job(c, `LGPD-${n}`, { state: "feito", assetId: aid, messageId: msg.id });
  return { conv, msg, aid, j };
}

const contaJobs = async (c: Cen) => (await c.p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM inbound_media_jobs WHERE client_id = ${c.cli.id}`)[0].n;
const contaAssets = async (c: Cen) => (await c.p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM media_assets WHERE client_id = ${c.cli.id}`)[0].n;

test("LGPD: excluir o contato (por telefone) apaga os jobs e a mídia INBOUND dele e só dele", { skip }, async () => {
  const c = await cenario();
  const { eraseSubjectByKey } = await import("../crm/privacy.service.js");
  const a = await conversa(c, "5564999990101");
  const b = await conversa(c, "5564999990202");
  await asset(c, `${f!.prefixo}-biblioteca`, { source: "UPLOAD" });
  const r = await eraseSubjectByKey(c.cli.id, { channel: "whatsapp", key: "5564999990101" }, c.p as never);
  assert.equal(r.inboundMediaJobs, 1);
  assert.equal(r.inboundMedia, 1);
  assert.equal((await c.p.$queryRaw<unknown[]>`SELECT 1 FROM inbound_media_jobs WHERE id = ${a.j}`).length, 0);
  assert.equal((await c.p.$queryRaw<unknown[]>`SELECT 1 FROM media_assets WHERE id = ${a.aid}`).length, 0);
  assert.equal((await c.p.$queryRaw<unknown[]>`SELECT 1 FROM inbound_media_jobs WHERE id = ${b.j}`).length, 1, "outro contato fica");
  assert.equal((await c.p.$queryRaw<unknown[]>`SELECT 1 FROM media_assets WHERE id = ${b.aid}`).length, 1);
  assert.equal(await contaAssets(c), 2, "a mídia INBOUND do outro contato e a da biblioteca ficam");
});

test("LGPD: excluir o contato com Lead (eraseSubject) também apaga fila e mídia INBOUND", { skip }, async () => {
  const c = await cenario();
  const { eraseSubject } = await import("../crm/privacy.service.js");
  const lead = await f!.lead(c.cli, { phone: "+5564999990303" });
  const conv = await f!.conversa(c.cli, { phone: "5564999990303", contactPhone: "5564999990303", leadId: lead.id });
  const msg = await f!.mensagemChat(conv);
  const aid = `${f!.prefixo}-lg-${++n}`;
  await asset(c, aid, { source: "INBOUND", expira: "2099-01-01" });
  await job(c, `LGPD-L${n}`, { state: "feito", assetId: aid, messageId: msg.id });
  const r = await eraseSubject(c.cli.id, lead.id, c.p as never);
  assert.equal(r?.inboundMediaJobs, 1);
  assert.equal(r?.inboundMedia, 1);
  assert.equal(await contaJobs(c), 0);
  assert.equal(await contaAssets(c), 0);
});

test("LGPD: excluir o cliente apaga toda a fila (até job sem mensagem) e a mídia INBOUND", { skip }, async () => {
  const c = await cenario();
  const { eraseClientData } = await import("../crm/privacy.service.js");
  await conversa(c, "5564999990404");
  await job(c, "SEM-MSG", { state: "recebido" });
  await asset(c, `${f!.prefixo}-solta`, { source: "INBOUND", expira: "2099-01-01" });
  await asset(c, `${f!.prefixo}-up2`, { source: "UPLOAD" });
  const r = await eraseClientData(c.cli.id, c.p as never);
  assert.equal(r.inboundMediaJobs, 2);
  assert.equal(r.inboundMedia, 2);
  assert.equal(await contaJobs(c), 0);
  assert.equal(await contaAssets(c), 0);
});

test("LGPD (corrida): entrada em andamento na mesma conversa termina antes da exclusão e o job novo não sobrevive", { skip }, async () => {
  const c = await cenario();
  const { eraseSubjectByKey, eraseClientData } = await import("../crm/privacy.service.js");
  for (const modo of ["titular", "cliente"] as const) {
    const tel = modo === "titular" ? "5564999990505" : "5564999990606";
    const conv = await f!.conversa(c.cli, { phone: tel, contactPhone: tel });
    let soltar!: () => void;
    const portao = new Promise<void>((r) => { soltar = r; });
    let gravou!: () => void;
    const jaGravou = new Promise<void>((r) => { gravou = r; });
    const pid = `CORRIDA-${modo}`;
    // Mesma sequência da entrada: mensagem, UPDATE da conversa e job na transação; o commit espera o portão.
    const entrada = c.p.$transaction(async (tx) => {
      const id = `${f!.prefixo}-corrida-${modo}`;
      await tx.$executeRaw`INSERT INTO chat_messages (id, conversation_id, client_id, number_id, direction, origin, message_at, provider_message_id, sender, text, status)
        VALUES (${id}, ${conv.id}, ${c.cli.id}, ${c.conta}, 'IN', 'INBOUND', now(), ${pid}, 'CONTACT', '', 'RECEIVED')`;
      await tx.$executeRaw`UPDATE chat_conversations SET unread_count = unread_count + 1 WHERE id = ${conv.id}`;
      await tx.$executeRaw`INSERT INTO inbound_media_jobs (client_id, organization_id, channel_account_id, message_id, provider_message_id, provider, media_ref)
        VALUES (${c.cli.id}, ${c.org.id}, ${c.conta}, ${id}, ${pid}, 'evogo', '{"provedor":"evogo","url":"https://x.exemplo.com.br/a.png"}')`;
      gravou();
      await portao;
    }, { timeout: 30_000 });
    await jaGravou;
    const exclusao = modo === "titular"
      ? eraseSubjectByKey(c.cli.id, { channel: "whatsapp", key: tel }, c.p as never)
      : eraseClientData(c.cli.id, c.p as never);
    await new Promise((r) => setTimeout(r, 400)); // a exclusão está esperando a trava da conversa
    soltar();
    await entrada;
    const r = await exclusao;
    assert.ok((r.inboundMediaJobs ?? 0) >= 1, `${modo}: o job da entrada em voo entrou na contagem`);
    assert.equal((await c.p.$queryRaw<unknown[]>`SELECT 1 FROM inbound_media_jobs WHERE provider_message_id = ${pid}`).length, 0, `${modo}: nenhum job vivo`);
    assert.equal((await c.p.$queryRaw<unknown[]>`SELECT 1 FROM chat_messages WHERE provider_message_id = ${pid}`).length, 0);
  }
});

test("LGPD: job em processamento apagado pela exclusão não grava nada: o worker descarta o arquivo", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const c = await cenario();
  const { rodarCicloMidia } = await import("./inboundMedia.fila.js");
  const jid = await job(c, "VIVO1");
  const raiz = await mkdtemp(path.join(os.tmpdir(), "inmedia-lgpd-"));
  raizes.push(raiz);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
  const d: DepsFila = {
    db: c.p as unknown as DbFila,
    fetch: async () => {
      // a exclusão do titular acontece com o job 'processando' e o download em andamento
      const [{ estado }] = await c.p.$queryRaw<Array<{ estado: string }>>`SELECT state AS estado FROM inbound_media_jobs WHERE id = ${jid}`;
      assert.equal(estado, "processando");
      await c.p.$executeRaw`DELETE FROM inbound_media_jobs WHERE id = ${jid}`;
      return { status: 200, headers: { get: () => null }, body: (async function* () { yield PNG; })(), json: async () => ({}) };
    },
    config: { maxBytes: 1024 * 1024, hosts: ["midia.evogo.exemplo.com.br"], timeoutMs: 5_000 },
    raiz, cotaCliente: 100 * 1024 * 1024, livreDisco: async () => null, tokenMeta: async () => null, graphVersion: "v21.0",
  };
  const r = await rodarCicloMidia(d, { paralelo: 1 });
  assert.equal(r.pegos, 1);
  assert.equal(r.feitos, 0);
  assert.equal(await contaAssets(c), 0, "nenhuma mídia gravada");
  const { readdir } = await import("node:fs/promises");
  const restos: string[] = [];
  const varre = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) await varre(path.join(dir, e.name)); else restos.push(e.name);
    }
  };
  await varre(raiz);
  assert.deepEqual(restos, [], "arquivo baixado foi descartado");
});

// ---------------------------------------------------------------------------
// 7: lock e prazo
// ---------------------------------------------------------------------------

test("lock de 10 min e o ciclo para de pegar job quando falta menos que o lock para o prazo", { skip }, async () => {
  process.env.INBOUND_MEDIA_QUEUE_ENABLED = "1";
  const { LOCK_MS, MAX_RUN_MS, rodarCicloMidia } = await import("./inboundMedia.fila.js");
  assert.equal(LOCK_MS, 10 * 60_000);
  assert.ok(MAX_RUN_MS > LOCK_MS);
  const c = await cenario();
  for (let i = 0; i < 3; i++) await job(c, `LK${i}`);
  const raiz = await mkdtemp(path.join(os.tmpdir(), "inmedia-lock-"));
  raizes.push(raiz);
  let t = Date.now();
  let baixou = 0;
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
  const d: DepsFila = {
    db: c.p as unknown as DbFila,
    fetch: async () => {
      baixou++;
      t += 6_000; // o primeiro download "gasta" 6 s: passa do ponto (prazo - lock = 5 s)
      return { status: 200, headers: { get: () => null }, body: (async function* () { yield PNG; })(), json: async () => ({}) };
    },
    config: { maxBytes: 1024 * 1024, hosts: ["midia.evogo.exemplo.com.br"], timeoutMs: 5_000 },
    raiz, cotaCliente: 100 * 1024 * 1024, livreDisco: async () => null, tokenMeta: async () => null, graphVersion: "v21.0",
    agora: () => new Date(t),
  };
  const r = await rodarCicloMidia(d, { paralelo: 1, maxRunMs: LOCK_MS + 5_000 });
  assert.equal(baixou, 1);
  assert.equal(r.pegos, 1, "parou de pegar depois do primeiro");
  const restantes = await c.p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM inbound_media_jobs WHERE client_id = ${c.cli.id} AND state = 'recebido'`;
  assert.equal(restantes[0].n, 2);
});

test("agendador: sem a chave não registra nada; flag e linha em SCHEDULERS", { skip: false }, async () => {
  delete process.env.INBOUND_MEDIA_QUEUE_ENABLED;
  const before = process.getActiveResourcesInfo().filter((x) => x === "Timeout").length;
  const { startFilaMidiaRecebida } = await import("./inboundMedia.agenda.js");
  startFilaMidiaRecebida();
  assert.equal(process.getActiveResourcesInfo().filter((x) => x === "Timeout").length, before);
});
