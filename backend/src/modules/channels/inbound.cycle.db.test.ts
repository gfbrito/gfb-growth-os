/**
 * Ciclo de entrada (IG.2q) com banco: aluguel, ordem por contato, item veneno, try_lock, limpeza do corpo.
 * Linhas por SQL cru: o cliente Prisma gerado pode não ter as tabelas inbound_*.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/channels/inbound.cycle.db.test.ts
 */
import { test, after, afterEach, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { InboundItem, InboundResult } from "./inbound.cycle.js";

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
const cycle = () => import("./inbound.cycle.js");

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos.map(String)}::bigint[])`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE external_id = ANY(${contas})`;
  await f.limpar();
  await p.$disconnect();
});

beforeEach(async () => {
  if (enabled) (await cycle()).resetInboundHandlersForTest();
});

// Item pendente de um teste não pode cair no ciclo do seguinte.
afterEach(async () => {
  if (enabled) await (await db()).$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
});

const MIN = 60_000;
const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);

function novaConta(): string {
  const id = `88${Date.now()}${++seq}`;
  contas.push(id);
  return id;
}

async function contaCanal(ext: string, cli: { id: string; organizationId: string }): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ca-${ext}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  return id;
}

type ItemOpts = {
  ext: string; cli: { id: string; organizationId: string }; sender?: string | null; caId?: string | null;
  providerAt?: Date | null; optout?: boolean; state?: string; attempts?: number; lockedUntil?: Date | null;
  createdAt?: Date; eventId?: bigint | null; channel?: "instagram" | "whatsapp";
};

async function item(o: ItemOpts): Promise<string> {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, optout_candidate, provider_at, attempts, locked_until, created_at)
    VALUES (${o.eventId ?? null}, ${o.channel ?? 'instagram'}, ${o.caId ?? null}, ${o.ext}, ${o.sender === undefined ? "s1" : o.sender}, ${o.cli.id},
      ${o.cli.organizationId}, 'CLIENT', 'dm', ${`k${++seq}`}, ${o.state ?? "recebido"}, ${o.optout ?? false},
      ${o.providerAt === undefined ? T0 : o.providerAt}, ${o.attempts ?? 0}, ${o.lockedUntil ?? null}, ${o.createdAt ?? T0})
    RETURNING id`;
  return r.id.toString();
}

async function linha(id: string) {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ state: string; attempts: number; last_error: string | null }>>`
    SELECT state, attempts, last_error FROM inbound_items WHERE id = ${id}::bigint`;
  return r;
}

/** Processador de teste: anota cada id; `falha(id, n)` decide se lança na n-ésima chamada daquele id. */
function processador(falha: (id: string, n: number) => boolean = () => false, demoraMs = 0) {
  const chamados: string[] = [];
  const vezes = new Map<string, number>();
  const fn = async (it: InboundItem): Promise<InboundResult> => {
    if (!contas.includes(it.externalAccountId)) return "feito"; // sobra de outro arquivo de teste
    const n = (vezes.get(it.id) ?? 0) + 1;
    vezes.set(it.id, n);
    chamados.push(it.id);
    if (demoraMs) await sleep(demoraMs);
    if (falha(it.id, n)) throw new Error("erro com dado pessoal 5511999999999");
    return "feito";
  };
  return { fn, chamados };
}

async function cliente() {
  return (await f!.cliente()) as { id: string; organizationId: string };
}

test("item veneno no meio de 3: o 2º falha de vez com 5 tentativas, 1º e 3º saem", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const ext = novaConta();
  const ids = [await item({ ext, cli, sender: "a" }), await item({ ext, cli, sender: "b" }), await item({ ext, cli, sender: "c" })];
  const h = processador((id) => id === ids[1]);
  c.registerInboundHandler("instagram", h.fn);

  let falhouDeVez = 0;
  for (let i = 0; i < 5; i++) falhouDeVez += (await c.runInboundCycleOnce({ now: at(i * 30 * MIN) })).falhouDeVez;
  const [a, b, d] = await Promise.all(ids.map(linha));
  assert.equal(a.state, "feito");
  assert.equal(d.state, "feito");
  assert.equal(b.state, "falhou");
  assert.equal(b.attempts, 5);
  assert.ok(!b.last_error!.includes("5511"), "last_error sem dado pessoal");
  assert.equal(falhouDeVez, 1);
  assert.equal(h.chamados.filter((x) => x === ids[1]).length, 5);
});

test("espera crescente depois da falha: locked_until = agora + base * 2^(n-1)", { skip }, async () => {
  const c = await cycle();
  const p = await db();
  const cli = await cliente();
  const ext = novaConta();
  const id = await item({ ext, cli });
  c.registerInboundHandler("instagram", processador(() => true).fn);
  await c.runInboundCycleOnce({ now: at(0) });
  let [r] = await p.$queryRaw<Array<{ locked_until: Date; state: string }>>`SELECT locked_until, state FROM inbound_items WHERE id = ${id}::bigint`;
  assert.equal(r.state, "recebido");
  assert.equal(r.locked_until.getTime(), at(c.RETRY_BASE_MS).getTime());
  await c.runInboundCycleOnce({ now: at(c.RETRY_BASE_MS) });
  [r] = await p.$queryRaw<Array<{ locked_until: Date; state: string }>>`SELECT locked_until, state FROM inbound_items WHERE id = ${id}::bigint`;
  assert.equal(r.locked_until.getTime(), at(c.RETRY_BASE_MS + 2 * c.RETRY_BASE_MS).getTime());
});

test("ordem do contato: o 2º espera o 1º que falhou; falhou não segura o contato", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const ext = novaConta();
  const ca = await contaCanal(ext, cli);
  const i1 = await item({ ext, cli, caId: ca, providerAt: at(0) });
  const i2 = await item({ ext, cli, caId: ca, providerAt: at(1000) });
  const h = processador((id, n) => id === i1 && n === 1);
  c.registerInboundHandler("instagram", h.fn);

  await c.runInboundCycleOnce({ now: at(0) });
  assert.deepEqual(h.chamados, [i1]);
  const r2 = await c.runInboundCycleOnce({ now: at(10_000) }); // antes da espera vencer
  assert.equal(r2.alugados, 0);
  assert.equal((await linha(i2)).state, "recebido");
  await c.runInboundCycleOnce({ now: at(2 * MIN) });
  assert.equal((await linha(i1)).state, "feito");
  await c.runInboundCycleOnce({ now: at(3 * MIN) });
  assert.equal((await linha(i2)).state, "feito");
  assert.deepEqual(h.chamados, [i1, i1, i2]);

  // falhou definitivo não segura o próximo do contato
  const i3 = await item({ ext, cli, caId: ca, providerAt: at(500), state: "falhou", attempts: 5 });
  const i4 = await item({ ext, cli, caId: ca, providerAt: at(2000) });
  await c.runInboundCycleOnce({ now: at(4 * MIN) });
  assert.equal((await linha(i3)).state, "falhou");
  assert.equal((await linha(i4)).state, "feito");
});

test("mesmo remetente com channel_account_id nulo nos dois: saem em ordem (3.04)", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const ext = novaConta();
  const i1 = await item({ ext, cli, caId: null, sender: "mesmo", providerAt: at(0) });
  const i2 = await item({ ext, cli, caId: null, sender: "mesmo", providerAt: at(1000) });
  const h = processador((id, n) => id === i1 && n === 1);
  c.registerInboundHandler("instagram", h.fn);
  await c.runInboundCycleOnce({ now: at(0) });
  await c.runInboundCycleOnce({ now: at(10_000) });
  assert.deepEqual(h.chamados, [i1]);
  await c.runInboundCycleOnce({ now: at(2 * MIN) });
  await c.runInboundCycleOnce({ now: at(3 * MIN) });
  assert.deepEqual(h.chamados, [i1, i1, i2]);
});

test("descadastro mais novo passa na frente do item parado do mesmo contato", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const ext = novaConta();
  // 1º do contato esperando nova tentativa: segura os normais, não o descadastro
  const parado = await item({ ext, cli, providerAt: at(0), attempts: 1, lockedUntil: at(30 * MIN) });
  const normal = await item({ ext, cli, providerAt: at(1000) });
  const sair = await item({ ext, cli, providerAt: at(2000), optout: true });
  const h = processador();
  c.registerInboundHandler("instagram", h.fn);
  await c.runInboundCycleOnce({ now: at(0) });
  assert.deepEqual(h.chamados, [sair]);
  assert.equal((await linha(sair)).state, "feito");
  assert.equal((await linha(normal)).state, "recebido");
  assert.equal((await linha(parado)).state, "recebido");
});

test("divisão justa: 2.000 itens da conta A e 1 da B; o de B sai no primeiro ciclo", { skip }, async () => {
  const c = await cycle();
  const p = await db();
  const cli = await cliente();
  const a = novaConta();
  const b = novaConta();
  await p.$executeRaw`
    INSERT INTO inbound_items (channel, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, provider_at, created_at)
    SELECT 'instagram', ${a}, 'r' || g, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'dm', ${a} || '-' || g, ${T0}::timestamptz + g * interval '1 ms', ${T0}
    FROM generate_series(1, 2000) g`;
  const ib = await item({ ext: b, cli, providerAt: at(10_000) });
  const h = processador();
  c.registerInboundHandler("instagram", h.fn);
  const r = await c.runInboundCycleOnce({ now: at(20_000) });
  assert.equal((await linha(ib)).state, "feito");
  const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM inbound_items WHERE external_account_id = ${a} AND state = 'feito'`;
  assert.equal(n, c.PER_ACCOUNT);
  assert.ok(r.alugados <= c.BATCH);
});

test("dois ciclos ao mesmo tempo: 20 itens do mesmo contato e 1 de outro cliente", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const outro = await cliente();
  const ext = novaConta();
  const extOutro = novaConta();
  const doContato: string[] = [];
  for (let i = 0; i < 20; i++) doContato.push(await item({ ext, cli, sender: "mesmo", providerAt: at(i * 1000) }));
  const deOutro = await item({ ext: extOutro, cli: outro, sender: "x" });
  const h = processador(() => false, 5);
  c.registerInboundHandler("instagram", h.fn);

  await Promise.all([c.runInboundCycleOnce({ now: at(MIN) }), c.runInboundCycleOnce({ now: at(MIN) })]);
  assert.equal((await linha(deOutro)).state, "feito", "o item do outro cliente sai no mesmo ciclo");
  for (let i = 0; i < 25; i++) {
    await Promise.all([c.runInboundCycleOnce({ now: at(MIN) }), c.runInboundCycleOnce({ now: at(MIN) })]);
  }
  const meus = h.chamados.filter((id) => doContato.includes(id));
  assert.equal(new Set(h.chamados).size, h.chamados.length, "nenhum item processado duas vezes");
  assert.deepEqual(meus, doContato, "ordem do contato mantida");
});

test("aluguel vencido volta e é processado uma vez", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const ext = novaConta();
  const id = await item({ ext, cli, state: "processando", attempts: 1, lockedUntil: at(-MIN) });
  const preso = await item({ ext, cli, sender: "outro", state: "processando", attempts: 1, lockedUntil: at(5 * MIN) });
  const h = processador();
  c.registerInboundHandler("instagram", h.fn);
  await c.runInboundCycleOnce({ now: at(0) });
  await c.runInboundCycleOnce({ now: at(MIN) });
  assert.deepEqual(h.chamados, [id]);
  assert.deepEqual(await linha(id), { state: "feito", attempts: 2, last_error: null });
  assert.equal((await linha(preso)).state, "processando", "aluguel em dia não é tomado");
});

test("teto de 24 h: item parado há mais de 24 h vira falhou; descadastro loga erro", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const ext = novaConta();
  const velho = await item({ ext, cli, sender: "v", createdAt: at(-25 * 60 * MIN) });
  const sair = await item({ ext, cli, sender: "w", optout: true, createdAt: at(-25 * 60 * MIN), state: "processando", attempts: 2, lockedUntil: at(-MIN) });
  c.registerInboundHandler("instagram", processador().fn);
  const { logger } = await import("../../utils/logger.js");
  const erro = mock.method(logger, "error", () => {});
  const aviso = mock.method(logger, "warn", () => {});
  let r;
  try {
    r = await c.runInboundCycleOnce({ now: at(0) });
  } finally {
    erro.mock.restore();
    aviso.mock.restore();
  }
  assert.ok(r.falhouDeVez >= 2);
  const msgs = (m: typeof erro) => m.mock.calls.map((x) => [(x.arguments[0] as { itemId: string }).itemId, x.arguments[1]]);
  assert.deepEqual(msgs(erro).filter(([id]) => id === sair), [[sair, "Entrada: descadastro falhou de vez"]]);
  assert.deepEqual(msgs(aviso).filter(([id]) => id === velho), [[velho, "Entrada: item falhou de vez"]]);
  assert.deepEqual(await linha(velho), { state: "falhou", attempts: 0, last_error: "passou de 24 h" });
  assert.equal((await linha(sair)).state, "falhou");
});

/** Mesmo caminho da IG.2r: evento e itens na transação; evento sem item novo é apagado. */
async function gravar(body: object, chaves: string[], ext: string, cli: { id: string; organizationId: string }) {
  const p = await db();
  return p.$transaction(async (tx) => {
    const [ev] = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes) VALUES ('instagram', 'instagram', ${JSON.stringify(body)}::jsonb, 10)
      RETURNING id`;
    let novos = 0;
    for (const k of chaves) {
      novos += await tx.$executeRaw`
        INSERT INTO inbound_items (event_id, channel, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, provider_at)
        VALUES (${ev.id}, 'instagram', ${ext}, ${k}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'dm', ${k}, ${T0})
        ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING`;
    }
    if (novos === 0) await tx.$executeRaw`DELETE FROM inbound_events WHERE id = ${ev.id}`;
    else eventos.push(ev.id);
  });
}

test("corpo: mesmo POST 3 vezes deixa 1 corpo até o processamento e 0 depois", { skip }, async () => {
  const c = await cycle();
  const p = await db();
  const cli = await cliente();
  const ext = novaConta();
  const tag = `${f!.prefixo}-post`;
  for (let i = 0; i < 3; i++) await gravar({ tag }, ["m1", "m2"], ext, cli);
  const corpos = async () => {
    const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM inbound_events WHERE body->>'tag' = ${tag}`;
    return n;
  };
  assert.equal(await corpos(), 1);
  await c.cleanupInboundBodies(at(0));
  assert.equal(await corpos(), 1, "itens ainda pendentes seguram o corpo");
  c.registerInboundHandler("instagram", processador().fn);
  const r = await c.runInboundCycleOnce({ now: at(0) });
  assert.ok(r.corposLimpos >= 1);
  assert.equal(await corpos(), 0);
  const [ev] = await p.$queryRaw<Array<{ body_purged_at: Date | null }>>`
    SELECT e.body_purged_at FROM inbound_events e JOIN inbound_items i ON i.event_id = e.id WHERE i.external_account_id = ${ext} LIMIT 1`;
  assert.equal(ev.body_purged_at?.getTime(), at(0).getTime());
});

test("corpo: evento de 8 dias com item pendente perde o corpo; evento sem item de 25 h é apagado", { skip }, async () => {
  const c = await cycle();
  const p = await db();
  const cli = await cliente();
  const ext = novaConta();
  const [velho] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, body, received_at) VALUES ('instagram', '{"a":1}'::jsonb, ${at(-8 * 24 * 60 * MIN)}) RETURNING id`;
  const [semItem] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, body, received_at) VALUES ('instagram', '{"a":2}'::jsonb, ${at(-25 * 60 * MIN)}) RETURNING id`;
  const [semItemNovo] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, body, received_at) VALUES ('instagram', '{"a":3}'::jsonb, ${at(-60 * MIN)}) RETURNING id`;
  eventos.push(velho.id, semItem.id, semItemNovo.id);
  const pend = await item({ ext, cli, eventId: velho.id });

  const r = await c.cleanupInboundBodies(at(0));
  assert.ok(r.corposLimpos >= 2 && r.eventosApagados >= 1);
  const rows = await p.$queryRaw<Array<{ id: bigint; body: unknown }>>`
    SELECT id, body FROM inbound_events WHERE id = ANY(${[velho.id, semItem.id, semItemNovo.id].map(String)}::bigint[]) ORDER BY id`;
  assert.deepEqual(rows.map((x) => [x.id, x.body]), [[velho.id, null], [semItemNovo.id, null]]);
  assert.equal((await linha(pend)).state, "recebido");
});

test("sem processador registrado: zero aluguéis e o item segue recebido", { skip }, async () => {
  const c = await cycle();
  const cli = await cliente();
  const ext = novaConta();
  const id = await item({ ext, cli, createdAt: at(-25 * 60 * MIN) });
  const r = await c.runInboundCycleOnce({ now: at(0) });
  assert.equal(r.alugados, 0);
  assert.equal(r.falhouDeVez, 0);
  assert.deepEqual(await linha(id), { state: "recebido", attempts: 0, last_error: null });
});

test("stopClaiming: com o desligamento em curso nada é alugado", { skip }, async () => {
  const c = await cycle();
  const sh = await import("../../utils/shutdown.js");
  const cli = await cliente();
  const ext = novaConta();
  const id = await item({ ext, cli });
  c.registerInboundHandler("instagram", processador().fn);
  const prev = process.env.SHUTDOWN_WAIT_TICKS;
  process.env.SHUTDOWN_WAIT_TICKS = "1";
  sh.stopTrackedTimers();
  try {
    const r = await c.runInboundCycleOnce({ now: at(0) });
    assert.equal(r.alugados, 0);
    assert.equal((await linha(id)).state, "recebido");
  } finally {
    sh.resetShutdownForTest();
    if (prev === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
    else process.env.SHUTDOWN_WAIT_TICKS = prev;
  }
  await c.runInboundCycleOnce({ now: at(0) });
  assert.equal((await linha(id)).state, "feito");
});


test("WhatsApp processa itens do mesmo evento independentemente, sem processar Instagram", { skip }, async () => {
  const p = await db();
  const cli = await cliente();
  const ext = novaConta();
  const [ev] = await p.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, body, body_bytes) VALUES ('whatsapp', '{}'::jsonb, 2) RETURNING id`;
  eventos.push(ev.id);
  const bad = await item({ ext, cli, sender: "a", eventId: ev.id, channel: "whatsapp" });
  const good = await item({ ext, cli, sender: "b", eventId: ev.id, channel: "whatsapp" });
  const ig = await item({ ext, cli, sender: "c" });
  const { runWhatsAppInboundOnce, TRATAMENTOS_EXIGIDOS } = await import("./whatsappInbound.cycle.js");
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  try {
    // 1.9/1: sem os tratamentos prontos o ciclo fica parado; aqui o teste é do ciclo, então declara todos
    await runWhatsAppInboundOnce(async it => { if (it.id === bad) throw new Error("erro"); return "feito"; }, undefined, TRATAMENTOS_EXIGIDOS);
    assert.equal((await linha(bad)).state, "recebido");
    assert.equal((await linha(bad)).attempts, 1);
    assert.equal((await linha(good)).state, "feito");
    assert.equal((await linha(ig)).state, "recebido");
  } finally { delete process.env.WHATSAPP_INBOUND_CYCLE_ENABLED; }
});

test("WhatsApp mestre nunca entrega mensagens ao processador de atendimento", { skip }, async () => {
  const p = await db();
  const ext = novaConta();
  const cli = await cliente();
  const c = await cycle();
  let chamadas = 0;
  c.registerInboundHandler("whatsapp", async () => { chamadas++; return "feito"; });
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (channel, external_account_id, sender_external_id, organization_id, scope, kind, dedupe_key, state)
    VALUES ('whatsapp', ${ext}, '5511999999999', ${cli.organizationId}, 'MASTER', 'message', ${`master-${seq}`}, 'recebido') RETURNING id`;
  await c.runInboundCycleOnce({ db: p, now: new Date() });
  assert.equal(chamadas, 0);
  assert.equal((await linha(String(r.id))).state, 'ignorado');
});
