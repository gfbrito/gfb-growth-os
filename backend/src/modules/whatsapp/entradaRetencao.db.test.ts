/**
 * 1.9/3 com banco: retenção de 14 dias da entrada do WhatsApp e contador por organização.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/whatsapp/entradaRetencao.db.test.ts
 */
import { test, after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const contas: string[] = [];
const eventos: bigint[] = [];
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const mod = () => import("./entradaRetencao.js");

const DIA = 24 * 3600_000;
const agora = new Date(Math.floor(Date.now() / 1000) * 1000);
const ha = (dias: number) => new Date(agora.getTime() - dias * DIA);

async function limparLinhas() {
  const p = await db();
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  if (eventos.length) await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos.map(String)}::bigint[])`;
}

after(async () => {
  if (!f) return;
  await limparLinhas();
  await f.limpar();
  await (await db()).$disconnect();
});
beforeEach(() => { delete process.env.WHATSAPP_INBOUND_RETENTION_ENABLED; });
afterEach(async () => { if (enabled) await limparLinhas(); });

function novaConta(): string {
  const id = `78${Date.now()}${++seq}`;
  contas.push(id);
  return id;
}

type Cli = { id: string; organizationId: string };
interface Item {
  canal?: "whatsapp" | "instagram";
  cli?: Cli | null;
  org?: string | null;
  scope?: string;
  state: string;
  criado: Date;
  lastError?: string | null;
  optout?: boolean;
  eventId?: bigint | null;
}

async function item(ext: string, key: string, i: Item) {
  const p = await db();
  const scope = i.scope ?? (i.cli ? "CLIENT" : "UNKNOWN");
  const org = i.org !== undefined ? i.org : i.cli?.organizationId ?? null;
  await p.$executeRaw`INSERT INTO inbound_items (channel, external_account_id, sender_external_id, client_id, organization_id,
      scope, kind, dedupe_key, state, last_error, optout_candidate, event_id, provider_at, created_at)
    VALUES (${i.canal ?? "whatsapp"}, ${ext}, ${`55119${seq}${key.length}`}, ${i.cli?.id ?? null}, ${org}, ${scope}, 'message',
      ${`message:${key}`}, ${i.state}, ${i.lastError ?? null}, ${i.optout ?? false}, ${i.eventId ?? null}, ${i.criado}, ${i.criado})`;
}

async function chaves(ext: string): Promise<string[]> {
  const p = await db();
  const r = await p.$queryRaw<Array<{ k: string }>>`SELECT dedupe_key k FROM inbound_items WHERE external_account_id = ${ext} ORDER BY dedupe_key`;
  return r.map((x) => x.k.replace("message:", ""));
}

test("retenção: só WhatsApp feito/ignorado com mais de 14 dias sai; o que ainda serve fica", { skip }, async () => {
  const { purgarEntradaWhatsapp } = await mod();
  const cli = (await f!.cliente()) as Cli;
  const ext = novaConta();
  await item(ext, "a_feito_velho", { cli, state: "feito", criado: ha(15) });
  await item(ext, "b_semdono_velho", { cli: null, state: "ignorado", criado: ha(15) });
  await item(ext, "c_status_velho", { cli, state: "ignorado", lastError: "adiado:status", criado: ha(20) });
  await item(ext, "d_feito_14", { cli, state: "feito", criado: ha(14) });
  await item(ext, "e_semdono_13", { cli: null, state: "ignorado", criado: ha(13) });
  await item(ext, "f_falhou_velho", { cli, state: "falhou", criado: ha(30) });
  await item(ext, "g_recebido_velho", { cli, state: "recebido", criado: ha(30) });
  await item(ext, "h_processando_velho", { cli, state: "processando", criado: ha(30) });
  await item(ext, "i_optout_adiado", { cli, state: "ignorado", lastError: "adiado:optout", optout: true, criado: ha(30) });
  await item(ext, "j_optout_ignorado", { cli, state: "ignorado", optout: true, criado: ha(30) });
  await item(ext, "k_optout_feito", { cli, state: "feito", optout: true, criado: ha(30) });
  const ig = novaConta();
  await item(ig, "l_instagram_velho", { canal: "instagram", cli, state: "feito", criado: ha(30) });

  const r = await purgarEntradaWhatsapp({ agora, limparCorpos: false });
  assert.equal(r.apagados, 4);
  assert.equal(r.parouNoTeto, false);
  assert.deepEqual(await chaves(ext), [
    "d_feito_14", "e_semdono_13", "f_falhou_velho", "g_recebido_velho", "h_processando_velho", "i_optout_adiado", "j_optout_ignorado",
  ]);
  assert.deepEqual(await chaves(ig), ["l_instagram_velho"]);
});

test("SKIP LOCKED: item travado por outra transação é pulado sem esperar e sai na chamada seguinte", { skip, timeout: 30_000 }, async () => {
  const { purgarEntradaWhatsapp } = await mod();
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const ext = novaConta();
  await item(ext, "travado", { cli, state: "feito", criado: ha(20) });
  await item(ext, "livre", { cli, state: "feito", criado: ha(20) });
  await p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM inbound_items WHERE external_account_id = ${ext} AND dedupe_key = 'message:travado' FOR UPDATE`;
    // Outra conexão (o prisma, fora da transação): sem SKIP LOCKED, isto esperaria a trava até o timeout.
    const r = await purgarEntradaWhatsapp({ agora, limparCorpos: false });
    assert.equal(r.apagados >= 1, true);
    assert.deepEqual(await chaves(ext), ["travado"]);
  }, { timeout: 20_000 });
  await purgarEntradaWhatsapp({ agora, limparCorpos: false });
  assert.deepEqual(await chaves(ext), []);
});

test("retenção em lotes com teto; a próxima chamada continua", { skip }, async () => {
  const { purgarEntradaWhatsapp } = await mod();
  const p = await db();
  const ext = novaConta();
  await p.$executeRaw`INSERT INTO inbound_items (channel, external_account_id, scope, kind, dedupe_key, state, created_at)
    SELECT 'whatsapp', ${ext}, 'UNKNOWN', 'message', 'message:t' || g, 'ignorado', ${ha(20)} FROM generate_series(1, 250) g`;
  const r1 = await purgarEntradaWhatsapp({ agora, lote: 100, maxLotes: 2, limparCorpos: false });
  assert.deepEqual(r1, { apagados: 200, lotes: 2, parouNoTeto: true, corposLimpos: 0, eventosApagados: 0 });
  const r2 = await purgarEntradaWhatsapp({ agora, lote: 100, maxLotes: 2, limparCorpos: false });
  assert.equal(r2.apagados, 50);
  assert.equal(r2.parouNoTeto, false);
});

test("sem dono fica só com metadados: o corpo do evento é limpo mesmo com o ciclo parado", { skip }, async () => {
  const { purgarEntradaWhatsapp } = await mod();
  const p = await db();
  const [ev] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, body, body_bytes, received_at) VALUES ('whatsapp', '{"x":1}'::jsonb, 7, ${ha(1)}) RETURNING id`;
  eventos.push(ev.id);
  const ext = novaConta();
  await item(ext, "semdono", { cli: null, state: "ignorado", criado: ha(1), eventId: ev.id });
  const r = await purgarEntradaWhatsapp({ agora });
  assert.ok(r.corposLimpos >= 1);
  const [e] = await p.$queryRaw<Array<{ body: unknown; purged: Date | null }>>`SELECT body, body_purged_at purged FROM inbound_events WHERE id = ${ev.id}`;
  assert.equal(e.body, null);
  assert.ok(e.purged);
  assert.deepEqual(await chaves(ext), ["semdono"]);
});

test("contador: cada organização vê só o seu; SUPER_ADMIN vê tudo e os sem organização", { skip }, async () => {
  const { getEntradaContador } = await mod();
  const orgA = await f!.organizacao();
  const orgB = await f!.organizacao();
  const cliA = (await f!.cliente(orgA)) as Cli;
  const cliB = (await f!.cliente(orgB)) as Cli;
  const extA = novaConta();
  const extB = novaConta();
  const extX = novaConta();
  const h = (n: number) => new Date(agora.getTime() - n * 3600_000);
  await item(extA, "a1", { cli: cliA, state: "feito", criado: h(1) });
  await item(extA, "a2", { cli: cliA, state: "ignorado", lastError: "adiado:status", criado: h(1) });
  await item(extA, "a3", { cli: null, org: orgA.id, state: "ignorado", criado: h(1) }); // chip da agência A sem cliente
  await item(extA, "a4", { cli: cliA, state: "falhou", lastError: "falha no processador (Error)", criado: h(1) });
  await item(extA, "a5", { cli: cliA, state: "feito", criado: h(30) }); // fora da janela de 24 h
  await item(extB, "b1", { cli: cliB, state: "feito", criado: h(1) });
  await item(extB, "b2", { cli: cliB, state: "ignorado", lastError: "sem_dono", criado: h(1) });
  await item(extX, "x1", { cli: null, org: null, state: "ignorado", criado: h(1) }); // conta não achada
  // Linha incoerente: organização A com cliente de B não entra na conta de A.
  await item(extB, "b3", { cli: cliB, org: orgA.id, state: "feito", criado: h(1) });

  process.env.WHATSAPP_INBOUND_RETENTION_ENABLED = "1";
  const chamar = async (user: Record<string, unknown>, query: Record<string, string> = {}) => {
    const r = { code: 200, body: undefined as any };
    const res: any = { status(c: number) { r.code = c; return res; }, json(b: unknown) { r.body = b; return res; } };
    await getEntradaContador({ user, query } as any, res);
    return r;
  };

  const a = await chamar({ role: "OWNER", organizationId: orgA.id });
  assert.equal(a.code, 200);
  assert.equal(a.body.entraram, 4);
  assert.equal(a.body.feitos, 1);
  assert.equal(a.body.falharam, 1);
  assert.equal(a.body.semDono, 1);
  assert.deepEqual(a.body.adiados, { echo: 0, status: 1, optout: 0 });
  assert.equal("semOrganizacao" in a.body, false);
  assert.equal(JSON.stringify(a.body).includes("5511"), false);

  const b = await chamar({ role: "OWNER", organizationId: orgB.id });
  assert.equal(b.body.entraram, 2); // b3 é da organização A no item e não entra em B
  assert.equal(b.body.semDono, 1);
  assert.deepEqual(b.body.ignoradosPorMotivo, { sem_dono: 1 });

  const a48 = await chamar({ role: "OWNER", organizationId: orgA.id }, { horas: "48" });
  assert.equal(a48.body.entraram, 5);

  const g = await chamar({ role: "SUPER_ADMIN" });
  assert.equal(g.code, 200);
  assert.ok(g.body.entraram >= 8); // a5 tem 30 h, fora da janela
  assert.ok(g.body.semOrganizacao >= 1);

  delete process.env.WHATSAPP_INBOUND_RETENTION_ENABLED;
  assert.equal((await chamar({ role: "OWNER", organizationId: orgA.id })).code, 404);
});
