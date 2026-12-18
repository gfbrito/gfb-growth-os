/**
 * 6.5/1 (R6 da rev2, rev3) com banco: a exclusão LGPD contra escritores concorrentes, em ordens fixas (pausa por proxy
 * de `tx` ou por trava segurada pelo teste, e espera conferida em pg_stat_activity). Ordem canônica: cliente, lead, resto.
 * - exclusão do titular x ajuste de venda do funil (adsLeadLink), nas duas ordens;
 * - exclusão do titular x offboarding, nas duas ordens;
 * - offboarding x webhook de venda real (salesIngest), nas duas ordens (disputa pela barreira do cliente);
 * - deadlock real com escritor fora da ordem (pedido -> lead): a exclusão é a vítima e é refeita (tentativas contadas);
 * - falha controlada na transação real: conflito encapsulado refaz e desfaz; erro fora da lista não refaz.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/crm/privacy.concorrencia.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;

type P = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM capi_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM recovery_items WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM orders WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM checkout_intents WHERE capi_idx LIKE ${like}`;
  await f.limpar();
  await p.$disconnect();
});

/** Portão: `chegou` resolve quando o ponto de pausa é alcançado; `soltar` libera. */
function portao() {
  let soltar!: () => void;
  let avisar!: () => void;
  const aberto = new Promise<void>((r) => { soltar = r; });
  const chegou = new Promise<void>((r) => { avisar = r; });
  return { aberto, chegou, soltar, avisar };
}

type Tx = Record<string | symbol, unknown>;
const ligado = (t: object, k: string | symbol) => { const v = Reflect.get(t, k, t); return typeof v === "function" ? v.bind(t) : v; };

/** Envolve o `tx`: pausa depois de `modelo.metodo` (ou de um $executeRaw cujo SQL contém todos os trechos). */
function pausarTx(tx: object, alvo: { modelo: string; metodo: string } | { sql: string[] }, g: ReturnType<typeof portao>): Tx {
  let feito = false;
  const pausa = async <T>(x: T): Promise<T> => { if (!feito) { feito = true; g.avisar(); await g.aberto; } return x; };
  return new Proxy(tx, {
    get: (t, k) => {
      if ("modelo" in alvo && k === alvo.modelo) {
        const d = Reflect.get(t, k, t) as object;
        return new Proxy(d, { get: (dd, m) => m === alvo.metodo ? async (...a: unknown[]) => pausa(await (ligado(dd, m) as (...x: unknown[]) => Promise<unknown>)(...a)) : ligado(dd, m) });
      }
      if ("sql" in alvo && k === "$executeRaw") {
        return async (q: TemplateStringsArray, ...v: unknown[]) => {
          const n = await (ligado(t, k) as (q: TemplateStringsArray, ...v: unknown[]) => Promise<number>)(q, ...v);
          return alvo.sql.every((s) => q.join("?").includes(s)) ? pausa(n) : n;
        };
      }
      return ligado(t, k);
    },
  }) as Tx;
}

/** Cliente Prisma cujo $transaction entrega o `tx` envolvido por pausarTx. */
function comPausa(p: P, alvo: Parameters<typeof pausarTx>[1], g: ReturnType<typeof portao>): P {
  return new Proxy(p, {
    get: (t, k) => k === "$transaction"
      ? (fn: (tx: unknown) => Promise<unknown>, o?: unknown) => t.$transaction((tx) => fn(pausarTx(tx, alvo, g)), o as never)
      : ligado(t, k),
  }) as P;
}

async function esperarTrava(p: P, trecho: string) {
  for (let i = 0; i < 200; i++) {
    const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE ${`%${trecho}%`}`;
    if (n > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`ninguém esperou a trava (${trecho})`);
}

/** Cliente com um lead e um pedido do funil (META_LEADS, CONFIRMED) ligado a ele. */
async function cenario() {
  const p = await db();
  const { META_LEADS_PLATFORM } = await import("./adsLeadLink.js");
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const lead = await f!.lead(cli, { name: "Titular Teste", phone: "5511999990000", email: "titular@exemplo.com", purchaseCount: 1, totalSpentCents: 5000n });
  const adsLeadId = `${f!.prefixo}-ads-${lead.id.slice(-6)}`;
  const order = await p.order.create({ data: {
    id: `${lead.id}-ord`, clientId: cli.id, leadId: lead.id, leadName: "Titular Teste", leadEmail: "titular@exemplo.com", productName: "Venda do funil",
    grossAmountCents: 5000n, status: "CONFIRMED", platform: META_LEADS_PLATFORM, platformOrderId: `${adsLeadId}:ev1`, createdAt: new Date(),
  } });
  return { p, org, cli, lead, order, adsLeadId };
}

/** Estorno da venda do funil (pedido -> lead), como no traffic.pipeline. */
async function estornar(p: P, clientId: string, adsLeadId: string, alvo?: Parameters<typeof pausarTx>[1], g?: ReturnType<typeof portao>) {
  const { syncAdsLeadSaleTx } = await import("./adsLeadLink.js");
  return p.$transaction(async (tx) => {
    const t = alvo && g ? pausarTx(tx, alvo, g) : tx;
    await syncAdsLeadSaleTx(t as never, { clientId, adsLeadId, from: "VENDA", to: "LEAD", correcao: false, value: null, currency: null, stageEventId: "ev2", metaStatus: "PENDENTE" });
  }, { timeout: 30_000 });
}

test("rev2 R6: ajuste de venda segurando lead e pedido; a exclusão do titular espera e as duas terminam (sem deadlock)", { skip }, async () => {
  const { p, cli, lead, order, adsLeadId } = await cenario();
  const { eraseSubject } = await import("./privacy.service.js");
  const g = portao();
  const venda = estornar(p, cli.id, adsLeadId, { modelo: "order", metodo: "update" }, g);
  await g.chegou; // a venda já travou cliente, lead (rev3) e pedido, e ainda vai mexer no lead
  const apagando = eraseSubject(cli.id, lead.id, p);
  await esperarTrava(p, "FROM leads"); // a exclusão espera o lead (primeira linha que ela trava)
  g.soltar();
  await venda;
  assert.ok(await apagando, "a exclusão termina");
  assert.equal(await p.lead.count({ where: { id: lead.id } }), 0);
  const o = await p.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([o.status, o.leadId, o.leadName], ["REFUNDED", null, "[removido]"]);
});

test("rev2 R6: exclusão do titular segurando lead e pedido; o ajuste de venda espera, acha o lead apagado e termina", { skip }, async () => {
  const { p, cli, lead, order, adsLeadId } = await cenario();
  const { eraseSubject } = await import("./privacy.service.js");
  const g = portao();
  const apagando = eraseSubject(cli.id, lead.id, comPausa(p, { modelo: "order", metodo: "updateMany" }, g));
  await g.chegou; // a exclusão já travou o lead e anonimizou (travou) o pedido
  const venda = estornar(p, cli.id, adsLeadId);
  await esperarTrava(p, "FROM leads"); // a venda espera o lead antes de tocar no pedido (rev3)
  g.soltar();
  assert.ok(await apagando);
  await venda;
  assert.equal(await p.lead.count({ where: { id: lead.id } }), 0);
  const o = await p.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([o.status, o.leadId], ["REFUNDED", null]);
});

test("rev2 R6: offboarding segurando cliente e pedidos; a exclusão do titular espera e termina sem nada a apagar", { skip }, async () => {
  const { p, cli, lead } = await cenario();
  const { eraseSubject, eraseClientData } = await import("./privacy.service.js");
  const g = portao();
  const offboarding = eraseClientData(cli.id, comPausa(p, { modelo: "order", metodo: "deleteMany" }, g));
  await g.chegou;
  const titular = eraseSubject(cli.id, lead.id, p);
  await esperarTrava(p, "FROM clients");
  g.soltar();
  const c = await offboarding;
  assert.equal(c.leads, 1);
  assert.equal(c.orders, 1);
  assert.equal(await titular, null, "o titular já tinha saído com o offboarding");
});

test("rev2 R6: titular segurando o lead; o offboarding espera e termina", { skip }, async () => {
  const { p, cli, lead } = await cenario();
  const outro = await f!.lead(cli, { name: "Outro Teste" });
  const { eraseSubject, eraseClientData } = await import("./privacy.service.js");
  const g = portao();
  const titular = eraseSubject(cli.id, lead.id, comPausa(p, { sql: ["FROM leads", "FOR UPDATE"] }, g));
  await g.chegou; // o titular já travou o lead (primeira linha)
  const offboarding = eraseClientData(cli.id, p);
  await esperarTrava(p, "FROM clients");
  g.soltar();
  assert.ok(await titular);
  const c = await offboarding;
  assert.equal(c.leads, 1, "sobrou só o outro lead para o offboarding");
  assert.equal(await p.lead.count({ where: { id: { in: [lead.id, outro.id] } } }), 0);
});

/** Cliente Prisma que conta as transações abertas (tentativas da exclusão). */
function contando(p: P): { db: P; n: () => number } {
  let n = 0;
  const db = new Proxy(p, {
    get: (t, k) => k === "$transaction" ? (fn: (tx: unknown) => Promise<unknown>, o?: unknown) => { n++; return t.$transaction(fn as never, o as never); } : ligado(t, k),
  }) as P;
  return { db, n: () => n };
}

async function capturarAvisos(t: { mock: { method: (o: object, m: string, f: (...a: never[]) => void) => unknown } }) {
  const { logger } = await import("../../utils/logger.js");
  const avisos: Array<Record<string, unknown>> = [];
  const warn = logger.warn.bind(logger) as (...x: unknown[]) => void;
  t.mock.method(logger, "warn", ((o: Record<string, unknown>, ...r: unknown[]) => { if (o?.lgpd) avisos.push(o); else warn(o, ...r); }) as never);
  return avisos;
}

test("rev3: deadlock real com escritor fora da ordem (pedido -> lead); a exclusão é a vítima e é refeita", { skip }, async (t) => {
  const { p, cli, lead, order } = await cenario();
  const { eraseSubject } = await import("./privacy.service.js");
  const avisos = await capturarAvisos(t);
  const [{ deadlock_timeout: dt }] = await p.$queryRaw<Array<{ deadlock_timeout: string }>>`SELECT current_setting('deadlock_timeout') AS deadlock_timeout`;
  const dtMs = /ms$/.test(dt) ? Number.parseInt(dt, 10) : Number.parseFloat(dt) * 1000;
  const g = portao();
  // Escritor fora da ordem canônica: trava o pedido e, depois que a exclusão já segura o lead e espera o pedido, pede o lead.
  const escritor = p.$transaction(async (tx) => {
    await tx.order.update({ where: { id: order.id }, data: { productName: "Ajuste" } });
    g.avisar();
    await g.aberto;
    await tx.lead.update({ where: { id: lead.id }, data: { temperature: "HOT" } });
  }, { timeout: 30_000 }).then(() => "ok", (e: unknown) => `erro:${(e as { code?: string })?.code ?? "?"}`);
  await g.chegou;
  const c = contando(p);
  const apagando = eraseSubject(cli.id, lead.id, c.db);
  await esperarTrava(p, '"orders"'); // a exclusão já segura o lead e espera o pedido
  // O escritor entra na espera bem antes do deadlock_timeout da exclusão: quem detecta o ciclo (e é abortada) é ela.
  await new Promise((r) => setTimeout(r, Math.max(50, Math.floor(dtMs * 0.3))));
  g.soltar();
  const r = await apagando;
  assert.equal(await escritor, "ok", "o escritor não é a vítima");
  assert.ok(r, "a exclusão termina");
  assert.ok(c.n() >= 2, `a exclusão foi refeita (${c.n()} transações)`);
  const refeita = avisos.filter((a) => a.lgpd === "exclusao_retentativa");
  assert.ok(refeita.length >= 1);
  for (const a of refeita) {
    assert.deepEqual(Object.keys(a).sort(), ["clientId", "codigo", "lgpd", "op", "tentativa"]);
    assert.ok(["40P01", "P2034"].includes(String(a.codigo)), String(a.codigo));
  }
  assert.equal(await p.lead.count({ where: { id: lead.id } }), 0);
});

/** Faz a transação real lançar `erro` uma vez, logo depois de anonimizar os pedidos (já com escrita feita). */
function falhaUmaVez(p: P, erro: () => unknown): { db: P; n: () => number } {
  let n = 0;
  let falhou = false;
  const db = new Proxy(p, {
    get: (t, k) => k === "$transaction"
      ? (fn: (tx: unknown) => Promise<unknown>, o?: unknown) => {
        n++;
        return t.$transaction((tx) => fn(new Proxy(tx, {
          get: (tt, kk) => kk === "order"
            ? new Proxy(Reflect.get(tt, kk, tt) as object, {
              get: (d, m) => m === "updateMany"
                ? async (...a: unknown[]) => {
                  const x = await (ligado(d, m) as (...a: unknown[]) => Promise<unknown>)(...a);
                  if (!falhou) { falhou = true; throw erro(); }
                  return x;
                }
                : ligado(d, m),
            })
            : ligado(tt, kk),
        })), o as never);
      }
      : ligado(t, k),
  }) as P;
  return { db, n: () => n };
}

test("rev3: conflito encapsulado (cause) na transação real refaz, desfaz a 1ª e grava uma vez", { skip }, async (t) => {
  const { p, cli, lead, order } = await cenario();
  const { eraseSubject } = await import("./privacy.service.js");
  const avisos = await capturarAvisos(t);
  const c = falhaUmaVez(p, () => new Error("LGPD: privacy do módulo \"x\" falhou", { cause: Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" }) }));
  assert.ok(await eraseSubject(cli.id, lead.id, c.db));
  assert.equal(c.n(), 2, "duas transações");
  assert.deepEqual(avisos.map((a) => [a.op, a.codigo, a.tentativa]), [["apagar_titular", "P2034", 1]]);
  assert.equal(await p.lead.count({ where: { id: lead.id } }), 0);
  const o = await p.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([o.leadId, o.leadName], [null, "[removido]"]);
  assert.equal(await p.privacyRequest.count({ where: { clientId: cli.id } }), 1, "um registro do pedido");
});

test("rev3: erro fora da lista com texto de conflito na transação real não refaz e desfaz tudo", { skip }, async (t) => {
  const { p, cli, lead, order } = await cenario();
  const { eraseSubject } = await import("./privacy.service.js");
  const avisos = await capturarAvisos(t);
  const c = falhaUmaVez(p, () => Object.assign(new Error("deadlock detected 40P01 40001 23503 ai_suggestions_lead_id_client_id_fkey"), { code: "P2002", meta: { target: ["40P01"] } }));
  await assert.rejects(eraseSubject(cli.id, lead.id, c.db), { code: "P2002" });
  assert.equal(c.n(), 1, "uma transação só");
  assert.equal(avisos.length, 0);
  assert.equal(await p.lead.count({ where: { id: lead.id } }), 1, "rollback: o lead fica");
  const o = await p.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([o.leadId, o.leadName], [lead.id, "Titular Teste"], "rollback: o pedido não foi anonimizado");
  assert.equal(await p.privacyRequest.count({ where: { clientId: cli.id } }), 0);
});

/** Venda real pelo webhook (salesIngest) de um contato já existente, com intenção de checkout do cliente. */
async function vendaWebhook(cli: { id: string }, capiIdx: string, telefone: string) {
  const { ingestSaleEvent } = await import("../webhooks/salesIngest.js");
  return ingestSaleEvent(cli.id, {
    platform: "KIWIFY", kind: "ORDER", externalOrderId: `${capiIdx}-pedido`, status: "CONFIRMED", rawStatus: "paid",
    grossCents: 9900n, netCents: 9000n, currency: "BRL", customer: { name: "Titular Teste", email: "titular@exemplo.com", phone: telefone, cpf: null },
    productName: "Curso", paymentMethod: "pix", approvedAt: null, utms: {}, capiIdx, checkoutUrl: null,
  });
}

async function intencao(p: P, cli: { id: string }) {
  const capiIdx = `${f!.prefixo}-ci-${cli.id.slice(-4)}`;
  await p.client.update({ where: { id: cli.id }, data: { pixelKey: `${capiIdx}-px` } });
  await p.checkoutIntent.create({ data: { capiIdx, pixelKey: `${capiIdx}-px`, expiresAt: new Date(Date.now() + 3600_000) } });
  return capiIdx;
}

test("rev3: webhook de venda real segurando cliente e lead; o offboarding espera e termina (sem ciclo cliente/lead)", { skip }, async () => {
  const { p, cli } = await cenario();
  const { eraseClientData } = await import("./privacy.service.js");
  const capiIdx = await intencao(p, cli);
  // O teste segura a intenção: a venda resolve o lead (barreira do cliente + lead) e para ao marcar a intenção.
  const g = portao();
  const segura = p.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM checkout_intents WHERE capi_idx = ${capiIdx} FOR UPDATE`;
    g.avisar();
    await g.aberto;
  }, { timeout: 30_000 });
  await g.chegou;
  const venda = vendaWebhook(cli, capiIdx, "+5511999990000");
  await esperarTrava(p, '"checkout_intents"'); // a venda já tem a barreira do cliente e o lead
  const offboarding = eraseClientData(cli.id, p);
  await esperarTrava(p, "FROM clients"); // o offboarding espera a venda (barreira), não o contrário
  g.soltar();
  await segura;
  const v = await venda;
  assert.equal(v.action, "ORDER_CREATED");
  const c = await offboarding;
  assert.equal(c.orders, 2, "o pedido do funil e o da venda saem no offboarding");
  assert.ok(c.leads >= 1);
  assert.equal(await p.lead.count({ where: { clientId: cli.id } }), 0);
});

test("rev3: offboarding segurando o cliente; o webhook de venda real espera a barreira e termina depois", { skip }, async () => {
  const { p, cli } = await cenario();
  const { eraseClientData } = await import("./privacy.service.js");
  const capiIdx = await intencao(p, cli);
  const g = portao();
  const offboarding = eraseClientData(cli.id, comPausa(p, { modelo: "order", metodo: "deleteMany" }, g));
  await g.chegou;
  const venda = vendaWebhook(cli, capiIdx, "+5511999990000");
  await esperarTrava(p, "FROM clients"); // a venda espera a barreira antes de tocar no lead
  g.soltar();
  const c = await offboarding;
  assert.equal(c.leads, 1);
  const v = await venda; // depois do offboarding: contato novo e pedido novo, sem erro
  assert.equal(v.action, "ORDER_CREATED");
});
