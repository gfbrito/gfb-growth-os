/**
 * Caracterização de processOutboxRow com Prisma falso (sem banco, sem rede).
 *   cd backend && node --import tsx --test src/modules/whatsapp/outbox.executor.test.ts
 *
 * Fixa o comportamento de hoje: estado gravado e ordem das chamadas (portão, reserva, claim, envio, settle).
 * O falso entende só updateMany/findUnique com os filtros que o executor usa. reserveSlot e
 * recordInstanceResult são falsos: a contagem de sent_today_count fica para o teste com banco (0.26a).
 */
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const ex = await import("./outbox.executor.js");
const { processOutboxRow, MAX_ATTEMPTS, LEASE_MS, RETRY_DELAYS_MS, GATEWAY_LOAD_HOLD } = ex;
const { GatewayUnsupportedError, ProviderSendError } = await import("./gateway.js");
const { logger } = await import("../../utils/logger.js");
const { QUARANTINE_AFTER } = await import("./sendGate.js");
const { NOT_CONFIGURED } = await import("./sendGate.js");
const { TEXTO_PRONTO } = await import("./descadastroConfirmacao.js");
type OutboxDeps = import("./outbox.executor.js").OutboxDeps;
type TickContext = import("./tickContext.js").TickContext;

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  for (const [k, cond] of Object.entries(where)) {
    const v = row[k];
    if (cond instanceof Date) {
      if (!(v instanceof Date) || v.getTime() !== cond.getTime()) return false;
    } else if (cond === null ? v != null : v !== cond) return false;
  }
  return true;
}

function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    row[k] = v && typeof v === "object" && "increment" in v ? (row[k] as number) + (v as { increment: number }).increment : v;
  }
}

interface World {
  outbox: Row[];
  instances: Row[];
  chats: Row[];
  calls: string[];
}

function fakeDb(w: World) {
  const updateMany = (table: string, rows: Row[], label: (d: Row) => string) => async (a: { where: Row; data: Row }) => {
    w.calls.push(`${table}.updateMany:${label(a.data)}`);
    let count = 0;
    for (const r of rows) {
      if (!matches(r, a.where)) continue;
      apply(r, a.data);
      count++;
    }
    return { count };
  };
  return {
    whatsAppOutbox: { updateMany: updateMany("outbox", w.outbox, (d) => String(d.status ?? "hold")) },
    whatsAppInstance: {
      findUnique: async (a: { where: { instanceKey: string }; select: Record<string, boolean> }) => {
        w.calls.push("instance.findUnique");
        const r = w.instances.find((i) => i.instanceKey === a.where.instanceKey);
        return r ? Object.fromEntries(Object.keys(a.select).map((k) => [k, k === "organizationId" ? (r[k] ?? "o1") : r[k]])) : null;
      },
    },
    chatMessage: { updateMany: updateMany("chat", w.chats, (d) => String(d.status)) },
    launchInboxMessage: { updateMany: updateMany("inbox", [], (d) => String(d.status)) },
  };
}

interface Opts {
  client?: { organizationId: string; paused: boolean } | null;
  gateway?: "ok" | "none" | Error;
  optedOut?: boolean;
  slot?: { ok: true } | { ok: false; reason: string; until: Date };
  quarantined?: boolean;
  switchVerdict?: { ok: true } | { ok: false; motivo: "SENDS_ALL" | "CANAL" | "CLIENTE_PAUSADO" | "CONTA_PAUSADA" };
  loadError?: boolean;
}

function setup(w: World, o: Opts = {}) {
  const sends: Array<{ instanceKey: string; to: string; text: string }> = [];
  const results: Array<{ instanceKey: string; ok: boolean }> = [];
  const reserves: Array<{ instanceKey: string; clientId: string }> = [];
  const tasks: Array<Record<string, unknown>> = [];
  const switchCalls: Array<Record<string, unknown>> = [];
  const gw = {
    sendText: async (instanceKey: string, to: string, text: string) => {
      w.calls.push("gateway.sendText");
      sends.push({ instanceKey, to, text });
      if (o.gateway instanceof Error) throw o.gateway;
      return { providerMessageId: "wamid-1" };
    },
  };
  const ctx = {
    client: async () => (w.calls.push("ctx.client"), o.client === undefined ? { organizationId: "o1", paused: false } : o.client),
    gateway: async () => (w.calls.push("ctx.gateway"), o.loadError ? { ok: false } : { ok: true, gateway: o.gateway === "none" ? null : gw }),
  } as unknown as TickContext;
  const deps: OutboxDeps = {
    db: fakeDb(w) as unknown as OutboxDeps["db"],
    gate: {
      reserveSlot: async (instanceKey: string, clientId: string) => {
        w.calls.push("reserveSlot");
        reserves.push({ instanceKey, clientId });
        return o.slot ?? { ok: true };
      },
      recordInstanceResult: async (instanceKey: string, ok: boolean) => {
        w.calls.push(`recordInstanceResult:${ok}`);
        results.push({ instanceKey, ok });
        return { quarantined: !ok && !!o.quarantined };
      },
      isOptedOut: async () => (w.calls.push("isOptedOut"), !!o.optedOut),
    },
    sendAllowed: async (a: Record<string, unknown>) => {
      w.calls.push("sendAllowed");
      switchCalls.push(a);
      return o.switchVerdict ?? { ok: true };
    },
    ensureSystemTask: (async (p: Record<string, unknown>) => {
      w.calls.push("ensureSystemTask");
      tasks.push(p);
      return {};
    }) as unknown as OutboxDeps["ensureSystemTask"],
  };
  return { ctx, deps, sends, results, reserves, tasks, switchCalls };
}

const NOW = new Date("2026-12-10T15:00:00Z"); // 12h BRT

function outboxRow(o: Row = {}): Row {
  return {
    id: "ob1", clientId: "c1", instanceKey: "chip1", sourceType: "CHAT", sourceId: "m1", recipient: "+5564999998888",
    recipientKind: "CONTACT", recipientName: "Ana Souza", text: "Oi {nome}", mediaUrl: null, mediaType: null,
    status: "PENDING", attempts: 0, expiresAt: new Date(NOW.getTime() + 3600_000), nextAttemptAt: NOW, statusReason: null,
    sentAt: null, providerMessageId: null, ...o,
  };
}

function world(row: Row = outboxRow(), instance: Row | null = { instanceKey: "chip1", status: "CONNECTED", clientId: "c1" }): World {
  return { outbox: [row], instances: instance ? [instance] : [], chats: [{ outboxId: row.id, status: "PENDING", statusReason: null }], calls: [] };
}

// Cópia da linha como o executor recebe do findMany (o falso muda o objeto do "banco").
const input = (w: World) => ({ ...w.outbox[0] }) as never;

beforeEach(() => {
  delete process.env.WHATSAPP_SENDS_DISABLED;
  delete process.env.SEND_SWITCHES_ENABLED;
  delete process.env.OUTBOX_RESERVE_AFTER_CLAIM;
  delete process.env.PROVIDER_ERROR_CLASSES_ENABLED;
});

test("SENDING com attempts >= MAX_ATTEMPTS vira FAILED sem tocar portão nem envio", async () => {
  const w = world(outboxRow({ status: "SENDING", attempts: MAX_ATTEMPTS }));
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "FAILED");
  const r = w.outbox[0];
  assert.equal(r.status, "FAILED");
  assert.equal(r.statusReason, "envio interrompido (reinício do servidor) na última tentativa");
  assert.equal(r.attempts, MAX_ATTEMPTS);
  assert.deepEqual(w.calls, ["outbox.updateMany:FAILED", "chat.updateMany:FAILED"]);
  assert.equal(w.chats[0].status, "FAILED");
});

test("freio global: HOLD sem gastar tentativa; SENDING volta a RETRY", async () => {
  process.env.WHATSAPP_SENDS_DISABLED = "1";
  const w = world(outboxRow({ status: "SENDING", attempts: 2 }));
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "RETRY");
  assert.equal(r.statusReason, "envios de WhatsApp desligados (WHATSAPP_SENDS_DISABLED)");
  assert.equal(r.attempts, 2);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + 5 * 60_000);
  assert.deepEqual(w.calls, ["ctx.client", "ctx.gateway", "instance.findUnique", "isOptedOut", "outbox.updateMany:RETRY"]);
  assert.equal(s.reserves.length, 0);
  assert.equal(s.results.length, 0);
});

test("cliente pausado: HOLD; linha PENDING continua PENDING", async () => {
  const w = world();
  const s = setup(w, { client: { organizationId: "o1", paused: true } });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "PENDING");
  assert.equal(r.statusReason, "envios do cliente pausados (freio de emergência)");
  assert.equal(r.attempts, 0);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + 5 * 60_000);
  assert.deepEqual(w.calls.slice(-1), ["outbox.updateMany:hold"]);
  assert.equal(s.reserves.length, 0);
});

test("sem gateway: NOT_SENT com NOT_CONFIGURED", async () => {
  const w = world();
  const s = setup(w, { gateway: "none" });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  const r = w.outbox[0];
  assert.equal(r.status, "NOT_SENT");
  assert.equal(r.statusReason, NOT_CONFIGURED);
  assert.equal(r.attempts, 0);
  assert.deepEqual(w.calls, ["ctx.client", "ctx.gateway", "instance.findUnique", "isOptedOut", "outbox.updateMany:NOT_SENT", "chat.updateMany:NOT_SENT"]);
  assert.equal(w.chats[0].statusReason, NOT_CONFIGURED);
  assert.equal(s.reserves.length, 0);
  assert.equal(s.results.length, 0);
});

test("erro ao carregar o gateway: linha aberta, sem tentativa, 1 min de espera, sem reserva nem envio", async () => {
  const w = world(outboxRow({ status: "SENDING", attempts: 1 }));
  const s = setup(w, { loadError: true });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "RETRY");
  assert.equal(r.statusReason, GATEWAY_LOAD_HOLD);
  assert.equal(r.attempts, 1);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + 60_000);
  assert.equal(s.reserves.length, 0);
  assert.equal(s.sends.length, 0);
  assert.ok(!w.calls.includes("reserveSlot") && !w.calls.includes("gateway.sendText"));
});

test("erro ao carregar com a linha vencida: o portão encerra, sem segurar para sempre", async () => {
  const w = world(outboxRow({ expiresAt: new Date(NOW.getTime() - 1000) }));
  const s = setup(w, { loadError: true });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  assert.equal(w.outbox[0].status, "NOT_SENT");
});

test("erro na leitura da instância: segura linha válida por 60 s sem tentativa nem envio", async () => {
  const w = world(outboxRow({ status: "SENDING", attempts: 1 }));
  const s = setup(w);
  s.deps.db.whatsAppInstance.findUnique = (async () => {
    w.calls.push("instance.findUnique:err");
    throw new Error("falha transitória ao ler instância");
  }) as unknown as typeof s.deps.db.whatsAppInstance.findUnique;

  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "RETRY");
  assert.equal(r.statusReason, GATEWAY_LOAD_HOLD);
  assert.equal(r.attempts, 1);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + 60_000);
  assert.equal(s.reserves.length, 0);
  assert.equal(s.sends.length, 0);
  assert.ok(!w.calls.includes("reserveSlot") && !w.calls.includes("gateway.sendText"));
});

test("erro na leitura da instância com linha vencida: termina como vencida sem enviar", async () => {
  const w = world(outboxRow({ expiresAt: new Date(NOW.getTime() - 1000) }));
  const s = setup(w);
  s.deps.db.whatsAppInstance.findUnique = (async () => {
    w.calls.push("instance.findUnique:err");
    throw new Error("falha transitória ao ler instância");
  }) as unknown as typeof s.deps.db.whatsAppInstance.findUnique;

  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  const r = w.outbox[0];
  assert.equal(r.status, "NOT_SENT");
  assert.equal(r.statusReason, "não enviado: ficou segurado até expirar");
  assert.equal(w.chats[0].status, "NOT_SENT");
  assert.equal(s.reserves.length, 0);
  assert.equal(s.sends.length, 0);
});

test("opt-out: SKIPPED sem reserva nem envio", async () => {
  const w = world();
  const s = setup(w, { optedOut: true });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SKIP");
  const r = w.outbox[0];
  assert.equal(r.status, "SKIPPED");
  assert.equal(r.statusReason, "não enviado: contato pediu para não receber (opt-out)");
  assert.equal(r.attempts, 0);
  assert.equal(s.reserves.length, 0);
  assert.equal(s.sends.length, 0);
});

test("1.21: com WHATSAPP_MARKETING_PROOF_ENABLED=1, marketing sem prova de permissão vira SKIPPED sem reserva nem envio", async () => {
  process.env.WHATSAPP_MARKETING_PROOF_ENABLED = "1";
  try {
    for (const sourceType of ["CRM_BROADCAST", "LAUNCH_MESSAGE"]) {
      const w = world(outboxRow({ sourceType, sourceId: "b1" }));
      const s = setup(w);
      const pedidos: string[] = [];
      s.deps.gate.temProvaDeMarketing = async (c, p) => (pedidos.push(`${c}:${p}`), false);
      assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SKIP", sourceType);
      assert.equal(w.outbox[0].status, "SKIPPED");
      assert.equal(w.outbox[0].statusReason, "não enviado: contato sem permissão registrada para receber promoções");
      assert.deepEqual(pedidos, ["c1:+5564999998888"]);
      assert.equal(s.reserves.length, 0);
      assert.equal(s.sends.length, 0);

      // com prova de marketing sai normalmente
      const w2 = world(outboxRow({ sourceType, sourceId: "b2" }));
      const s2 = setup(w2);
      s2.deps.gate.temProvaDeMarketing = async () => true;
      assert.equal(await processOutboxRow(input(w2), s2.ctx, NOW, s2.deps), "SENT", sourceType);
    }
    // resposta e grupo não pedem prova de marketing (AUTOMATION: teste puro em permissaoWhatsapp.test.ts)
    for (const extra of [{ sourceType: "CHAT" }, { sourceType: "LAUNCH_INBOX" }, { sourceType: "LAUNCH_MESSAGE", recipientKind: "GROUP", recipient: "1203630@g.us" }]) {
      const w = world(outboxRow(extra));
      const s = setup(w);
      s.deps.gate.temProvaDeMarketing = async () => assert.fail(`não deveria consultar prova: ${JSON.stringify(extra)}`);
      assert.notEqual(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SKIP", JSON.stringify(extra));
    }
    // opt-out vem antes: motivo do descadastro, sem consultar prova
    const w3 = world(outboxRow({ sourceType: "CRM_BROADCAST" }));
    const s3 = setup(w3, { optedOut: true });
    s3.deps.gate.temProvaDeMarketing = async () => assert.fail("não deveria consultar prova");
    assert.equal(await processOutboxRow(input(w3), s3.ctx, NOW, s3.deps), "SKIP");
    assert.equal(w3.outbox[0].statusReason, "não enviado: contato pediu para não receber (opt-out)");
  } finally {
    delete process.env.WHATSAPP_MARKETING_PROOF_ENABLED;
  }
});

test("1.21: chave desligada (padrão), marketing sem prova sai como antes e nada é consultado", async () => {
  delete process.env.WHATSAPP_MARKETING_PROOF_ENABLED;
  const w = world(outboxRow({ sourceType: "CRM_BROADCAST", sourceId: "b1" }));
  const s = setup(w);
  s.deps.gate.temProvaDeMarketing = async () => assert.fail("chave desligada não consulta prova");
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
});

test("1.10b-1: confirmação do descadastro (OPTOUT_DONE) sai para quem acabou de se descadastrar; a pergunta (OPTOUT_ASK) não", async () => {
  const w = world(outboxRow({ sourceType: "OPTOUT_DONE", sourceId: "item:1", text: TEXTO_PRONTO, recipientName: null }));
  const s = setup(w, { optedOut: true });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
  assert.equal(w.outbox[0].status, "SENT");
  assert.ok(!w.calls.includes("isOptedOut"));
  assert.equal(s.sends.length, 1);

  // exceção estrita: texto diferente do aprovado ou origem fora de item: não fura o opt-out
  for (const extra of [{ text: "Outro texto" }, { sourceId: "lead:1" }]) {
    const w3 = world(outboxRow({ sourceType: "OPTOUT_DONE", sourceId: "item:3", text: TEXTO_PRONTO, recipientName: null, ...extra }));
    const s3 = setup(w3, { optedOut: true });
    assert.equal(await processOutboxRow(input(w3), s3.ctx, NOW, s3.deps), "SKIP");
    assert.equal(s3.sends.length, 0);
  }

  const w2 = world(outboxRow({ sourceType: "OPTOUT_ASK", sourceId: "item:2", text: "Quer?", recipientName: null }));
  const s2 = setup(w2, { optedOut: true });
  assert.equal(await processOutboxRow(input(w2), s2.ctx, NOW, s2.deps), "SKIP");
  assert.equal(s2.sends.length, 0);
});

test("reserva recusada: HOLD até o fim do intervalo, sem tentativa", async () => {
  const w = world();
  const until = new Date(NOW.getTime() + 30_000);
  const s = setup(w, { slot: { ok: false, reason: "aguardando o intervalo mínimo entre envios do chip", until } });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "PENDING");
  assert.equal(r.statusReason, "aguardando o intervalo mínimo entre envios do chip");
  assert.equal(r.attempts, 0);
  assert.equal((r.nextAttemptAt as Date).getTime(), until.getTime());
  assert.deepEqual(s.reserves, [{ instanceKey: "chip1", clientId: "c1" }]);
  assert.deepEqual(w.calls.slice(-2), ["reserveSlot", "outbox.updateMany:hold"]);
  assert.equal(s.sends.length, 0);
});

test("reserva recusada além do expiresAt: NOT_SENT", async () => {
  const w = world();
  const s = setup(w, { slot: { ok: false, reason: "limite diário do chip atingido (50 envios)", until: new Date(NOW.getTime() + 2 * 3600_000) } });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  const r = w.outbox[0];
  assert.equal(r.status, "NOT_SENT");
  assert.equal(r.statusReason, "não enviado: limite diário do chip atingido (50 envios) até expirar");
  assert.equal(r.attempts, 0);
  assert.deepEqual(w.calls.slice(-3), ["reserveSlot", "outbox.updateMany:NOT_SENT", "chat.updateMany:NOT_SENT"]);
});

test("claim perdido (outra linha já mudou): SKIP_CLAIM sem envio, depois da reserva", async () => {
  const w = world();
  const s = setup(w);
  const row = input(w) as Row;
  w.outbox[0].attempts = 1; // outro processo já pegou a linha
  assert.equal(await processOutboxRow(row as never, s.ctx, NOW, s.deps), "SKIP_CLAIM");
  assert.deepEqual(w.calls.slice(-2), ["reserveSlot", "outbox.updateMany:SENDING"]);
  assert.equal(w.outbox[0].status, "PENDING");
  assert.equal(s.sends.length, 0);
  assert.equal(s.results.length, 0);
});

test("gateway ok: SENT, providerMessageId gravado, recordInstanceResult(true); ordem portão→reserva→claim→envio→settle", async () => {
  const w = world();
  const s = setup(w);
  const before = Date.now();
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
  const r = w.outbox[0];
  assert.equal(r.status, "SENT");
  assert.equal(r.statusReason, null);
  assert.equal(r.attempts, 1);
  assert.equal(r.providerMessageId, "wamid-1");
  assert.ok((r.sentAt as Date).getTime() >= before);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + LEASE_MS);
  assert.deepEqual(s.sends, [{ instanceKey: "chip1", to: "+5564999998888", text: "Oi Ana" }]);
  assert.deepEqual(s.results, [{ instanceKey: "chip1", ok: true }]);
  assert.deepEqual(w.calls, [
    "ctx.client", "ctx.gateway", "instance.findUnique", "isOptedOut",
    "reserveSlot", "outbox.updateMany:SENDING", "gateway.sendText", "recordInstanceResult:true",
    "outbox.updateMany:SENT", "chat.updateMany:SENT",
  ]);
  assert.equal(w.chats[0].status, "SENT");
});

test("erro do gateway na 1ª tentativa: RETRY com RETRY_DELAYS_MS[0]", async () => {
  const w = world();
  const s = setup(w, { gateway: new Error("EvoGo 500") });
  const before = Date.now();
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "RETRY");
  const after = Date.now();
  const r = w.outbox[0];
  assert.equal(r.status, "RETRY");
  assert.equal(r.statusReason, "falhou (tentativa 1): EvoGo 500");
  assert.equal(r.attempts, 1);
  const next = (r.nextAttemptAt as Date).getTime();
  assert.ok(next >= before + RETRY_DELAYS_MS[0] && next <= after + RETRY_DELAYS_MS[0]);
  assert.deepEqual(s.results, [{ instanceKey: "chip1", ok: false }]);
  assert.deepEqual(w.calls.slice(-4), ["outbox.updateMany:SENDING", "gateway.sendText", "recordInstanceResult:false", "outbox.updateMany:RETRY"]);
  assert.equal(w.chats[0].status, "PENDING");
});

test("erro do gateway na 3ª tentativa: espera RETRY_DELAYS_MS[2]", async () => {
  const w = world(outboxRow({ status: "RETRY", attempts: 2 }));
  const s = setup(w, { gateway: new Error("timeout") });
  const before = Date.now();
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "RETRY");
  const after = Date.now();
  const next = (w.outbox[0].nextAttemptAt as Date).getTime();
  assert.ok(next >= before + RETRY_DELAYS_MS[2] && next <= after + RETRY_DELAYS_MS[2]);
  assert.equal(w.outbox[0].attempts, 3);
});

test("erro do gateway na 4ª tentativa: FAILED", async () => {
  const w = world(outboxRow({ status: "RETRY", attempts: MAX_ATTEMPTS - 1 }));
  const s = setup(w, { gateway: new Error("EvoGo 500") });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "FAILED");
  const r = w.outbox[0];
  assert.equal(r.status, "FAILED");
  assert.equal(r.statusReason, `falhou ${MAX_ATTEMPTS} vezes: EvoGo 500`);
  assert.equal(r.attempts, MAX_ATTEMPTS);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + LEASE_MS);
  assert.deepEqual(w.calls.slice(-2), ["outbox.updateMany:FAILED", "chat.updateMany:FAILED"]);
  assert.equal(w.chats[0].status, "FAILED");
});

test("GatewayUnsupportedError: NOT_SENT sem somar falha no chip", async () => {
  const w = world();
  const s = setup(w, { gateway: new GatewayUnsupportedError("só texto") });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  const r = w.outbox[0];
  assert.equal(r.status, "NOT_SENT");
  assert.equal(r.statusReason, "não enviado: só texto");
  assert.equal(r.attempts, 1);
  assert.equal(s.results.length, 0);
  assert.ok(!w.calls.includes("recordInstanceResult:false"));
});

test("chip entra em quarentena: ensureSystemTask instance-quarantine:<chip> antes do settle", async () => {
  const w = world();
  const s = setup(w, { gateway: new Error("EvoGo 500"), quarantined: true });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "RETRY");
  assert.equal(s.tasks.length, 1);
  assert.equal(s.tasks[0].sourceRef, "instance-quarantine:chip1");
  assert.equal(s.tasks[0].clientId, "c1");
  assert.equal(s.tasks[0].priority, "URGENT");
  assert.deepEqual(w.calls.slice(-3), ["recordInstanceResult:false", "ensureSystemTask", "outbox.updateMany:RETRY"]);
});

test("SEND_SWITCHES_ENABLED desligada: envia sem chamar sendAllowed", async () => {
  const w = world();
  const s = setup(w, { switchVerdict: { ok: false, motivo: "SENDS_ALL" } });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
  assert.equal(s.switchCalls.length, 0);
});

test("chave geral desligada: HOLD como o freio geral, sem tentativa, reserva nem envio", async () => {
  process.env.SEND_SWITCHES_ENABLED = "1";
  const w = world(outboxRow({ status: "SENDING", attempts: 2 }));
  const s = setup(w, { switchVerdict: { ok: false, motivo: "SENDS_ALL" } });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "RETRY");
  assert.equal(r.statusReason, "envios desligados pela chave geral");
  assert.equal(r.attempts, 2);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + 5 * 60_000);
  assert.deepEqual(s.switchCalls, [{ channel: "whatsapp", clientId: "c1", channelAccountId: "chip1" }]);
  assert.equal(s.reserves.length, 0);
  assert.equal(s.sends.length, 0);
});

test("chave geral desligada perto do expiresAt: NOT_SENT com o motivo até expirar", async () => {
  process.env.SEND_SWITCHES_ENABLED = "1";
  const w = world(outboxRow({ expiresAt: new Date(NOW.getTime() + 60_000) }));
  const s = setup(w, { switchVerdict: { ok: false, motivo: "SENDS_ALL" } });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  assert.equal(w.outbox[0].statusReason, "não enviado: envios desligados pela chave geral até expirar");
  assert.equal(s.sends.length, 0);
});

test("chave ligada e liberada: envia normal, uma consulta por linha", async () => {
  process.env.SEND_SWITCHES_ENABLED = "1";
  const w = world();
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
  assert.equal(s.switchCalls.length, 1);
  assert.equal(s.sends.length, 1);
});

test("OUTBOX_RESERVE_AFTER_CLAIM=1: claim antes da reserva; claim perdido não reserva", async () => {
  process.env.OUTBOX_RESERVE_AFTER_CLAIM = "1";
  const w = world();
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
  assert.deepEqual(w.calls.slice(4, 7), ["outbox.updateMany:SENDING", "reserveSlot", "gateway.sendText"]);

  const w2 = world();
  const s2 = setup(w2);
  const row = input(w2) as Row;
  w2.outbox[0].attempts = 1;
  assert.equal(await processOutboxRow(row as never, s2.ctx, NOW, s2.deps), "SKIP_CLAIM");
  assert.equal(s2.reserves.length, 0);
  assert.equal(s2.sends.length, 0);
});

test("OUTBOX_RESERVE_AFTER_CLAIM=1 e reserva recusada: linha volta como estava (status, attempts), espera o intervalo", async () => {
  process.env.OUTBOX_RESERVE_AFTER_CLAIM = "1";
  const until = new Date(NOW.getTime() + 30_000);
  const w = world(outboxRow({ status: "RETRY", attempts: 2 }));
  const s = setup(w, { slot: { ok: false, reason: "aguardando o intervalo mínimo entre envios do chip", until } });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.deepEqual(
    { status: r.status, attempts: r.attempts, nextAttemptAt: (r.nextAttemptAt as Date).getTime(), statusReason: r.statusReason },
    { status: "RETRY", attempts: 2, nextAttemptAt: until.getTime(), statusReason: "aguardando o intervalo mínimo entre envios do chip" },
  );
  assert.equal(s.sends.length, 0);

  const w2 = world();
  const s2 = setup(w2, { slot: { ok: false, reason: "limite diário do chip atingido (50 envios)", until: new Date(NOW.getTime() + 2 * 3600_000) } });
  assert.equal(await processOutboxRow(input(w2), s2.ctx, NOW, s2.deps), "NOT_SENT");
  assert.equal(w2.outbox[0].status, "NOT_SENT");
  assert.equal(w2.outbox[0].attempts, 0);
  assert.equal(w2.chats[0].status, "NOT_SENT");
});

// 0.8: classe do erro do provedor atrás de PROVIDER_ERROR_CLASSES_ENABLED
type Kind = "RECIPIENT" | "AUTH_OR_CONFIG" | "RATE" | "SERVER" | "TIMEOUT";
const CLASSES: Array<[Kind, number | null, string]> = [
  ["RECIPIENT", 400, "EvoGo 400: numero invalido"],
  ["AUTH_OR_CONFIG", 401, "EvoGo 401: sem permissao"],
  ["RATE", 429, "EvoGo 429: devagar"],
  ["SERVER", 503, "EvoGo 503: fora do ar"],
  ["TIMEOUT", null, "fetch failed"],
];
const erroProvedor = (kind: Kind, status: number | null, msg: string) => new ProviderSendError(msg, status, kind);

test("0.8 chave ligada: RECIPIENT vira NOT_SENT com motivo simples, sem somar falha no chip", async () => {
  process.env.PROVIDER_ERROR_CLASSES_ENABLED = "1";
  const w = world();
  const s = setup(w, { gateway: erroProvedor("RECIPIENT", 400, "EvoGo 400: numero invalido") });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  const r = w.outbox[0];
  assert.equal(r.status, "NOT_SENT");
  assert.equal(r.statusReason, "não enviado: o WhatsApp recusou o número (erro 400)");
  assert.equal(r.attempts, 1);
  assert.equal(s.results.length, 0);
  assert.equal(s.sends.length, 1);
  assert.equal(w.chats[0].status, "NOT_SENT");
  assert.equal(w.chats[0].statusReason, "não enviado: o WhatsApp recusou o número (erro 400)");
});

for (const [kind, status, msg] of CLASSES.slice(1)) {
  test(`0.8 chave ligada: ${kind} segue em RETRY e soma falha no chip`, async () => {
    process.env.PROVIDER_ERROR_CLASSES_ENABLED = "1";
    const w = world();
    const s = setup(w, { gateway: erroProvedor(kind, status, msg) });
    assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "RETRY");
    assert.equal(w.outbox[0].statusReason, `falhou (tentativa 1): ${msg}`);
    assert.deepEqual(s.results, [{ instanceKey: "chip1", ok: false }]);
  });
}

for (const [kind, status, msg] of CLASSES) {
  test(`0.8 chave desligada: ${kind} dá o resultado de hoje (RETRY, soma falha)`, async () => {
    const w = world();
    const s = setup(w, { gateway: erroProvedor(kind, status, msg) });
    assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "RETRY");
    assert.equal(w.outbox[0].statusReason, `falhou (tentativa 1): ${msg}`);
    assert.deepEqual(s.results, [{ instanceKey: "chip1", ok: false }]);
    assert.equal(w.chats[0].status, "PENDING");
  });
}

/** Cinco linhas seguidas no mesmo chip, cada uma com 400; conta falhas como o recordInstanceResult real. */
async function cincoNumerosInvalidos() {
  let falhas = 0;
  let quarentena = false;
  for (let i = 0; i < 5; i++) {
    const w = world(outboxRow({ id: `ob${i}` }));
    const s = setup(w, { gateway: erroProvedor("RECIPIENT", 400, "EvoGo 400: numero invalido") });
    s.deps.gate.recordInstanceResult = async (_k: string, ok: boolean) => {
      falhas = ok ? 0 : falhas + 1;
      quarentena ||= falhas >= QUARANTINE_AFTER;
      return { quarantined: quarentena };
    };
    await processOutboxRow(input(w), s.ctx, NOW, s.deps);
  }
  return { falhas, quarentena };
}

test("0.8 chave ligada: cinco números inválidos seguidos não põem o chip em quarentena", async () => {
  process.env.PROVIDER_ERROR_CLASSES_ENABLED = "1";
  assert.deepEqual(await cincoNumerosInvalidos(), { falhas: 0, quarentena: false });
});

test("0.8 chave desligada: cinco números inválidos seguidos põem o chip em quarentena (como hoje)", async () => {
  assert.deepEqual(await cincoNumerosInvalidos(), { falhas: 5, quarentena: true });
});

test("0.8 sem chave: settle(SENT) lança depois do envio ok: SENT_UNSAVED, sem falha no chip, linha em SENDING, log SENT_NAO_GRAVADO", async () => {
  const w = world();
  const s = setup(w);
  const real = s.deps.db.whatsAppOutbox.updateMany;
  s.deps.db.whatsAppOutbox.updateMany = async (a: { data: { status?: string } }) => {
    if (a.data.status === "SENT") throw new Error("banco caiu");
    return real(a);
  };
  const logs: unknown[][] = [];
  const spy = mock.method(logger, "error", (...args: unknown[]) => void logs.push(args));
  try {
    assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT_UNSAVED");
  } finally {
    spy.mock.restore();
  }
  assert.equal(s.sends.length, 1);
  assert.deepEqual(s.results, [{ instanceKey: "chip1", ok: true }]);
  const r = w.outbox[0];
  assert.equal(r.status, "SENDING");
  assert.equal(r.attempts, 1);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + LEASE_MS);
  assert.equal(w.chats[0].status, "PENDING");
  assert.equal(logs.length, 1);
  const [campos, texto] = logs[0] as [Record<string, unknown>, string];
  assert.match(texto, /SENT_NAO_GRAVADO/);
  assert.equal(campos.outboxId, "ob1");
  assert.equal(campos.providerMessageId, "wamid-1");
});

test("0.8 sem chave: recordInstanceResult(true) lança: SENT_UNSAVED, sem settle nem falha no chip", async () => {
  const w = world();
  const s = setup(w);
  s.deps.gate.recordInstanceResult = async (_k: string, ok: boolean) => {
    w.calls.push(`recordInstanceResult:${ok}`);
    throw new Error("banco caiu");
  };
  const spy = mock.method(logger, "error", () => undefined);
  try {
    assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT_UNSAVED");
  } finally {
    spy.mock.restore();
  }
  assert.deepEqual(w.calls.slice(-2), ["gateway.sendText", "recordInstanceResult:true"]);
  assert.equal(w.outbox[0].status, "SENDING");
});

// 23:00 BRT
const NIGHT = new Date("2026-12-14T02:00:00.000Z");
const NEXT_WINDOW = new Date("2026-12-14T11:05:00.000Z"); // 08:05 BRT

test("0.17-b tipo novo às 23h: HOLD até 08:05, sem chamar o gateway", async () => {
  const w = world(outboxRow({ sourceType: "TIPO_NOVO", expiresAt: new Date(NIGHT.getTime() + 24 * 3600_000), nextAttemptAt: NIGHT }));
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NIGHT, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "PENDING");
  assert.equal(r.statusReason, "fora da janela de envio (08h–21h)");
  assert.equal((r.nextAttemptAt as Date).getTime(), NEXT_WINDOW.getTime());
  assert.equal(s.sends.length, 0);
});

for (const [tipo, esperado] of [["CHAT", "SENT"], ["LAUNCH_INBOX", "SENT"], ["LAUNCH_MESSAGE", "HOLD"], ["CRM_BROADCAST", "HOLD"]] as const) {
  test(`0.17-b ${tipo} às 23h: ${esperado}`, async () => {
    const w = world(outboxRow({ sourceType: tipo, expiresAt: new Date(NIGHT.getTime() + 24 * 3600_000), nextAttemptAt: NIGHT }));
    const s = setup(w);
    assert.equal(await processOutboxRow(input(w), s.ctx, NIGHT, s.deps), esperado);
    if (esperado === "HOLD") {
      assert.equal(w.outbox[0].statusReason, "fora da janela de envio (08h–21h)");
      assert.equal((w.outbox[0].nextAttemptAt as Date).getTime(), NEXT_WINDOW.getTime());
      assert.equal(s.sends.length, 0);
    } else assert.equal(s.sends.length, 1);
  });
}

// 0.21-a: lote de 20 com sinal depois da 7ª reserva
const { resetShutdownForTest, stopTrackedTimers } = await import("../../utils/shutdown.js");
type RunOutboxDeps = import("./outbox.executor.js").RunOutboxDeps;

async function runBatchOf20(key: string | undefined) {
  const prev = process.env.SHUTDOWN_WAIT_TICKS;
  if (key === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
  else process.env.SHUTDOWN_WAIT_TICKS = key;
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `o${i}` })) as unknown as Awaited<ReturnType<RunOutboxDeps["findRows"]>>;
  let claims = 0;
  let afterSignal = 0;
  const deps: RunOutboxDeps = {
    findRows: async () => rows,
    process: async () => {
      if (claims >= 7) afterSignal++;
      claims++;
      if (claims === 7) stopTrackedTimers();
      return "SENT";
    },
  };
  try {
    const stats = await ex.runOutboxOnce(new Date(), deps);
    return { stats, claims, afterSignal };
  } finally {
    if (prev === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
    else process.env.SHUTDOWN_WAIT_TICKS = prev;
    resetShutdownForTest();
  }
}

test("0.21-a desligando com SHUTDOWN_WAIT_TICKS=1: zero reservas depois do sinal, 13 ficam abertas", async () => {
  const r = await runBatchOf20("1");
  assert.equal(r.claims, 7);
  assert.equal(r.afterSignal, 0);
  assert.deepEqual(r.stats, { SENT: 7, PARADO_DESLIGANDO: 13 });
});

test("0.21-a desligando sem a chave: o lote de 20 sai inteiro, como hoje", async () => {
  const r = await runBatchOf20(undefined);
  assert.equal(r.claims, 20);
  assert.deepEqual(r.stats, { SENT: 20 });
});

// 1.2-b: EvoGo com token por chip (gateway de verdade com fetch falso)
const { createGateway } = await import("./gateway.js");
const { CHIP_SEM_TOKEN_HOLD, CHIP_SEM_TOKEN_RETRY_MS, CHIP_SEM_TOKEN_NOT_SENT } = ex;

function evoGoComTokens(chipTokens?: Record<string, string>) {
  const apikeys: string[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    apikeys.push((init.headers as Record<string, string>).apikey);
    return new Response(JSON.stringify({ data: { key: { id: "wamid-evogo" } } }), { status: 200 });
  }) as unknown as typeof fetch;
  const g = createGateway({ provider: "evogo", url: "https://evogo.teste", token: "tA", instanceKey: "A", ...(chipTokens ? { chipTokens } : {}) }, fetchFn);
  return { g, apikeys };
}

function ctxCom(w: World, gateway: unknown) {
  return {
    client: async () => (w.calls.push("ctx.client"), { organizationId: "o1", paused: false }),
    gateway: async () => (w.calls.push("ctx.gateway"), { ok: true, gateway }),
  } as unknown as TickContext;
}

test("1.2-b dois chips EvoGo: a linha do chip B reserva em B e sai com o token de B", async () => {
  const w = world(outboxRow({ instanceKey: "B" }), { instanceKey: "B", status: "CONNECTED", clientId: "c1" });
  const s = setup(w);
  const evo = evoGoComTokens({ A: "tA", B: "tB" });
  assert.equal(await processOutboxRow(input(w), ctxCom(w, evo.g), NOW, s.deps), "SENT");
  assert.deepEqual(s.reserves, [{ instanceKey: "B", clientId: "c1" }]);
  assert.deepEqual(evo.apikeys, ["tB"]);
  assert.deepEqual(s.results, [{ instanceKey: "B", ok: true }]);
  assert.equal(w.outbox[0].status, "SENT");
});

test("1.2-b chip sem token: HOLD 15 min sem vaga, claim, tentativa nem falha no chip", async () => {
  const w = world(outboxRow({ instanceKey: "C", status: "SENDING", attempts: 1 }), { instanceKey: "C", status: "CONNECTED", clientId: "c1" });
  const s = setup(w);
  const evo = evoGoComTokens({ A: "tA", B: "tB" });
  assert.equal(await processOutboxRow(input(w), ctxCom(w, evo.g), NOW, s.deps), "HOLD");
  const r = w.outbox[0];
  assert.equal(r.status, "RETRY");
  assert.equal(r.statusReason, CHIP_SEM_TOKEN_HOLD);
  assert.equal(r.attempts, 1);
  assert.equal((r.nextAttemptAt as Date).getTime(), NOW.getTime() + CHIP_SEM_TOKEN_RETRY_MS);
  assert.equal(s.reserves.length, 0);
  assert.equal(s.results.length, 0);
  assert.equal(evo.apikeys.length, 0);
  assert.ok(!w.calls.includes("outbox.updateMany:SENDING"));
  assert.ok(!String(r.statusReason).includes("tA"));
});

test("1.2-b chip sem token com a reserva depois do claim: também não pega a linha", async () => {
  process.env.OUTBOX_RESERVE_AFTER_CLAIM = "1";
  const w = world(outboxRow({ instanceKey: "C" }), { instanceKey: "C", status: "CONNECTED", clientId: "c1" });
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), ctxCom(w, evoGoComTokens({ A: "tA" }).g), NOW, s.deps), "HOLD");
  assert.equal(w.outbox[0].status, "PENDING");
  assert.equal(w.outbox[0].attempts, 0);
  assert.equal(s.reserves.length, 0);
  assert.ok(!w.calls.includes("outbox.updateMany:SENDING"));
});

test("1.2-b chip sem token perto do expiresAt: NOT_SENT com o motivo", async () => {
  const w = world(outboxRow({ instanceKey: "C", expiresAt: new Date(NOW.getTime() + 10 * 60_000) }), { instanceKey: "C", status: "CONNECTED", clientId: "c1" });
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), ctxCom(w, evoGoComTokens({ A: "tA" }).g), NOW, s.deps), "NOT_SENT");
  assert.equal(w.outbox[0].status, "NOT_SENT");
  assert.equal(w.outbox[0].statusReason, CHIP_SEM_TOKEN_NOT_SENT);
  assert.equal(w.chats[0].status, "NOT_SENT");
  assert.equal(s.reserves.length, 0);
  assert.equal(s.results.length, 0);
});

test("1.2-b sem chipTokens (chave desligada): chip C sai pelo token geral, como hoje", async () => {
  const w = world(outboxRow({ instanceKey: "C" }), { instanceKey: "C", status: "CONNECTED", clientId: "c1" });
  const s = setup(w);
  const evo = evoGoComTokens();
  assert.equal(await processOutboxRow(input(w), ctxCom(w, evo.g), NOW, s.deps), "SENT");
  assert.deepEqual(evo.apikeys, ["tA"]);
  assert.deepEqual(s.reserves, [{ instanceKey: "C", clientId: "c1" }]);
});

test("1.2-b gateway sem servesChip: caminho de hoje", async () => {
  const w = world();
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
  assert.equal(s.reserves.length, 1);
  assert.equal(s.sends.length, 1);
});

test("1.11 chave alterna execução em série e paralela", async () => {
  const previous = process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED;
  try {
    for (const enabled of [false, true]) {
      if (enabled) process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED = "1";
      else delete process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED;
      let active = 0; let max = 0; const order: string[] = [];
      const rows = Array.from({ length: 20 }, (_, i) => ({ id: String(i), clientId: String(i), instanceKey: String(i) })) as unknown as Awaited<ReturnType<RunOutboxDeps["findRows"]>>;
      const stats = await ex.runOutboxOnce(new Date(), { findRows: async () => rows, process: async row => {
        order.push(row.id); max = Math.max(max, ++active); await new Promise<void>(r => setImmediate(r)); active--; return "SENT";
      } });
      assert.deepEqual(stats, { SENT: 20 }); assert.equal(max, enabled ? 4 : 1);
      if (!enabled) assert.deepEqual(order, rows.map(row => row.id));
    }
  } finally {
    if (previous === undefined) delete process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED;
    else process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED = previous;
  }
});

test("1.11 seleção padrão preserva lote e ordem com chave desligada", async () => {
  const calls: Array<{ take?: number; orderBy?: unknown }> = [];
  const db = { whatsAppOutbox: { findMany: async (args: { take?: number; orderBy?: unknown }) => { calls.push(args); return []; } } } as never;
  const previous = process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED;
  try {
    delete process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED; await ex.findOutboxRows(NOW, db);
    process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED = "1"; await ex.findOutboxRows(NOW, db);
    assert.deepEqual(calls.map(c => [c.take, c.orderBy]), [[10, { nextAttemptAt: "asc" }], [40, { nextAttemptAt: "asc" }]]);
  } finally { if (previous === undefined) delete process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED; else process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED = previous; }
});

test("1.11 desligamento durante claim reverte aluguel; durante reserva conclui envio", async () => {
  const prev = { parallel: process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED, shutdown: process.env.SHUTDOWN_WAIT_TICKS, after: process.env.OUTBOX_RESERVE_AFTER_CLAIM };
  process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED = "1"; process.env.SHUTDOWN_WAIT_TICKS = "1";
  try {
    for (const after of [true, false]) {
      resetShutdownForTest(); if (after) process.env.OUTBOX_RESERVE_AFTER_CLAIM = "1"; else delete process.env.OUTBOX_RESERVE_AFTER_CLAIM;
      const w = world(outboxRow(after ? { status: "SENDING", attempts: 1 } : {})); const s = setup(w);
      if (after) {
        const original = s.deps.db.whatsAppOutbox.updateMany.bind(s.deps.db.whatsAppOutbox);
        s.deps.db.whatsAppOutbox.updateMany = (async (...args: Parameters<typeof original>) => { const result = await original(...args); stopTrackedTimers(); return result; }) as typeof original;
      } else {
        const original = s.deps.gate.reserveSlot;
        s.deps.gate.reserveSlot = async (...args) => { const result = await original(...args); stopTrackedTimers(); return result; };
      }
      const row = input(w);
      const stats = await ex.runOutboxOnce(NOW, { findRows: async () => [row], process: r => processOutboxRow(r, s.ctx, NOW, s.deps) });
      if (after) { assert.deepEqual(stats, { PARADO_DESLIGANDO: 1 }); assert.equal(w.outbox[0].status, "RETRY"); assert.equal(w.outbox[0].attempts, 1); assert.deepEqual(w.outbox[0].nextAttemptAt, NOW); assert.equal(s.reserves.length, 0); }
      else { assert.deepEqual(stats, { SENT: 1 }); assert.equal(s.reserves.length, 1); assert.equal(s.sends.length, 1); }
    }
  } finally {
    resetShutdownForTest();
    for (const [key, value] of Object.entries({ WHATSAPP_OUTBOX_PARALLEL_ENABLED: prev.parallel, SHUTDOWN_WAIT_TICKS: prev.shutdown, OUTBOX_RESERVE_AFTER_CLAIM: prev.after })) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("ordem da fila respeita a chave nas duas rotas", () => {
  const priority = process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
  const parallel = process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED;
  try {
    for (const mode of ["0", "1"]) {
      process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED = mode;
      delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
      assert.deepEqual(ex.outboxOrderBy(), { nextAttemptAt: "asc" });
      process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = "1";
      assert.deepEqual(ex.outboxOrderBy(), [{ priority: { sort: "asc", nulls: "last" } }, { nextAttemptAt: "asc" }]);
    }
  } finally {
    if (priority === undefined) delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED; else process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = priority;
    if (parallel === undefined) delete process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED; else process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED = parallel;
  }
});

test("1.8a copia o id ao chat somente com a chave ligada e envio aceito", async () => {
  const previous = process.env.WHATSAPP_CHAT_IDENTITY_ENABLED;
  try {
    for (const enabled of [false, true]) {
      if (enabled) process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = "1"; else delete process.env.WHATSAPP_CHAT_IDENTITY_ENABLED;
      const w = world(); const s = setup(w);
      assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
      assert.equal(w.outbox[0].providerMessageId, "wamid-1");
      assert.equal(w.chats[0].providerMessageId, enabled ? "wamid-1" : undefined);
    }
    process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = "1";
    const w = world(); const s = setup(w, { gateway: "none" });
    assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(w.chats[0].providerMessageId, undefined);
    // id já gravado (eco/Receipt) não é sobrescrito
    const w2 = world(); w2.chats[0].providerMessageId = "wamid-eco"; const s2 = setup(w2);
    assert.equal(await processOutboxRow(input(w2), s2.ctx, NOW, s2.deps), "SENT");
    assert.equal(w2.chats[0].providerMessageId, "wamid-eco");
  } finally { if (previous === undefined) delete process.env.WHATSAPP_CHAT_IDENTITY_ENABLED; else process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = previous; }
});

test("1B.10 conta Cloud com janela fechada encerra fila sem reserva ou envio; chave desligada mantém envio", async () => {
  const prev = process.env.WHATSAPP_OFFICIAL_WINDOW_ENABLED;
  const key = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  try {
    for (const enabled of [false, true]) {
      if (enabled) process.env.WHATSAPP_OFFICIAL_WINDOW_ENABLED = "1"; else delete process.env.WHATSAPP_OFFICIAL_WINDOW_ENABLED;
      const w = world(outboxRow({ channelAccountId: "cloud1" })); const s = setup(w);
      let reads = 0;
      s.deps.db.whatsAppCloudAccount = { findUnique: async () => { reads++; return { channelAccount: { clientId: "c1", channel: "whatsapp", status: "active" } }; } };
      s.deps.db.chatConversation = { findFirst: async (args: any) => { assert.equal(args.where.clientId, "c1"); assert.equal(args.where.numberId, "cloud1"); return { lastInboundAt: new Date(NOW.getTime() - 24 * 3600_000) }; } };
      assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), enabled ? "NOT_SENT" : "SENT");
      assert.equal(reads, enabled ? 1 : 0);
      if (enabled) { assert.equal(w.outbox[0].statusReason, "não enviado: janela de atendimento de 24 horas fechada"); assert.equal(w.outbox[0].attempts, 0); assert.equal(s.reserves.length, 0); assert.equal(s.sends.length, 0); }
    }
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_OFFICIAL_WINDOW_ENABLED; else process.env.WHATSAPP_OFFICIAL_WINDOW_ENABLED = prev;
    if (key === undefined) delete process.env.APP_ENCRYPTION_KEY; else process.env.APP_ENCRYPTION_KEY = key;
  }
});

// 6.8/2: resposta da IA aprovada (AI_REPLY). Reconferida no despacho, sai como aprovada e nunca é reenviada.
const iaRow = (o: Row = {}) => outboxRow({ sourceType: "AI_REPLY", sourceId: "ia:sug1", text: "Oi {nome}, atendemos de seg a sex.", ...o });

test("6.8/2 AI_REPLY: reconferência no despacho recusa e a linha vira SKIPPED sem vaga nem envio", async () => {
  const w = world(iaRow());
  const s = setup(w);
  const vistos: string[] = [];
  s.deps.reconferirIa = async (row) => (vistos.push(row.sourceId), "o contato pediu para sair (descadastrado)");
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SKIPPED");
  assert.deepEqual(vistos, ["ia:sug1"]);
  assert.equal(w.outbox[0].status, "SKIPPED");
  assert.equal(w.outbox[0].statusReason, "não enviado: o contato pediu para sair (descadastrado)");
  assert.equal(w.chats[0].status, "SKIPPED");
  assert.equal(s.reserves.length, 0);
  assert.equal(s.sends.length, 0);
});

test("6.8/2 AI_REPLY: liberada, sai com o texto exato (sem {nome}) e passa pelo opt-out da fila", async () => {
  const w = world(iaRow());
  const s = setup(w);
  s.deps.reconferirIa = async () => null;
  s.deps.despacharIa = async () => ({ acao: "enviar" });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "SENT");
  assert.deepEqual(s.sends.map((x) => x.text), ["Oi {nome}, atendemos de seg a sex."]);
  assert.ok(w.calls.includes("isOptedOut"));
  assert.equal(w.chats[0].status, "SENT");
});

test("6.8/2 AI_REPLY: opt-out da fila vence antes da reconferência", async () => {
  const w = world(iaRow());
  const s = setup(w, { optedOut: true });
  let chamou = false;
  s.deps.reconferirIa = async () => ((chamou = true), null);
  const r = await processOutboxRow(input(w), s.ctx, NOW, s.deps);
  assert.notEqual(r, "SENT");
  assert.equal(s.sends.length, 0);
  assert.equal(chamou, false);
});

test("6.8/2 AI_REPLY: erro do gateway vira envio incerto, sem nova tentativa", async () => {
  const w = world(iaRow());
  const s = setup(w, { gateway: new Error("timeout") });
  s.deps.reconferirIa = async () => null;
  s.deps.despacharIa = async () => ({ acao: "enviar" });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "FAILED");
  const r = w.outbox[0];
  assert.equal(r.status, "FAILED");
  assert.match(String(r.statusReason), /^envio incerto: o WhatsApp não confirmou o envio \(timeout\)\. Nada foi reenviado\.$/);
  assert.equal(r.attempts, 1);
  assert.equal(w.chats[0].status, "FAILED");
  assert.equal(s.sends.length, 1);
});

test("6.8/2 AI_REPLY: linha em SENDING (aluguel vencido) não manda de novo: envio incerto", async () => {
  const w = world(iaRow({ status: "SENDING", attempts: 1 }));
  const s = setup(w);
  s.deps.reconferirIa = async () => null;
  s.deps.despacharIa = async () => ({ acao: "enviar" });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "FAILED");
  assert.match(String(w.outbox[0].statusReason), /^envio incerto: o envio foi interrompido/);
  assert.deepEqual(w.calls, ["outbox.updateMany:FAILED", "chat.updateMany:FAILED"]);
  assert.equal(s.sends.length, 0);
});

test("6.8/2 AI_REPLY: recusa clara do provedor (número recusado) fica como não enviado, não como envio incerto", async () => {
  process.env.PROVIDER_ERROR_CLASSES_ENABLED = "1";
  const w = world(iaRow());
  const s = setup(w, { gateway: new ProviderSendError("número sem WhatsApp", 400, "RECIPIENT") });
  s.deps.reconferirIa = async () => null;
  s.deps.despacharIa = async () => ({ acao: "enviar" });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "NOT_SENT");
  assert.match(String(w.outbox[0].statusReason), /^não enviado: o WhatsApp recusou o número/);
  assert.equal(w.chats[0].status, "NOT_SENT");
});

test("6.8/2 B1: AI_REPLY com tentativa gasta (RETRY de um hold) não volta ao gateway: envio incerto", async () => {
  const w = world(iaRow({ status: "RETRY", attempts: 1 }));
  const s = setup(w);
  s.deps.reconferirIa = async () => null;
  s.deps.despacharIa = async () => ({ acao: "enviar" });
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "FAILED");
  assert.match(String(w.outbox[0].statusReason), /^envio incerto:/);
  assert.equal(s.sends.length, 0);
});

test("6.8/2 N1: fronteira do despacho recusa depois da vaga: CANCELED, sem gateway, vaga devolvida", async () => {
  const w = world(iaRow());
  const s = setup(w);
  const devolvidas: string[] = [];
  s.deps.gate.releaseSlot = (async (k: string) => { devolvidas.push(k); w.calls.push("releaseSlot"); }) as never;
  s.deps.reconferirIa = async () => null;
  // registra no mesmo array do fake (w.calls): a ordem entre a vaga, o claim, a fronteira e a devolução fica provada
  s.deps.despacharIa = async (_r, attempt) => { w.calls.push(`despachar:${attempt}`); return { acao: "cancelada", motivo: "não enviado: descadastrado" }; };
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, s.deps), "CANCELED");
  assert.equal(s.sends.length, 0);
  const iVaga = w.calls.indexOf("reserveSlot");
  const iFronteira = w.calls.indexOf("despachar:1");
  const iDevolve = w.calls.indexOf("releaseSlot");
  assert.ok(iVaga >= 0 && iFronteira > iVaga, `a fronteira vem depois da vaga: ${w.calls.join(", ")}`);
  assert.ok(iDevolve > iFronteira, "a vaga é devolvida depois da recusa");
  assert.ok(!w.calls.includes("gateway.sendText"));
  assert.deepEqual(devolvidas, ["chip1"]);
  assert.equal(w.chats[0].status, "CANCELED");
  // cancelada por outro (sumiu): também não envia
  const w2 = world(iaRow());
  const s2 = setup(w2);
  s2.deps.gate.releaseSlot = (async () => undefined) as never;
  s2.deps.reconferirIa = async () => null;
  s2.deps.despacharIa = async () => ({ acao: "sumiu" });
  assert.equal(await processOutboxRow(input(w2), s2.ctx, NOW, s2.deps), "CANCELED");
  assert.equal(s2.sends.length, 0);
});

// ---------------------------------------------------------------------------
// FIX-lead-cliente (R3): aviso de lead já na fila confere o dono do lead na hora do envio
// ---------------------------------------------------------------------------
test("R3: LEAD_NOTIFY de lead de outro cliente é CANCELED antes do portão; nada sai", async () => {
  const w = world(outboxRow({ sourceType: "LEAD_NOTIFY", sourceId: "L1#rabc", text: "Novo lead" }));
  const s = setup(w);
  const asked: string[] = [];
  const deps = { ...s.deps, leadOwner: async (c: string, src: string) => (asked.push(`${c}:${src}`), "não enviado: o anúncio do lead pertence a outro cliente (roteamento)") };
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, deps), "CANCELED");
  assert.deepEqual(asked, ["c1:L1#rabc"]);
  assert.equal(w.outbox[0].status, "CANCELED");
  assert.match(String(w.outbox[0].statusReason), /outro cliente/);
  assert.equal(s.sends.length, 0);
  assert.equal(s.reserves.length, 0);
});

test("R3: conferência do dono falhou: HOLD de 1 min, nunca envia sem conferir; dono confere: segue o envio", async () => {
  const w = world(outboxRow({ sourceType: "LEAD_NOTIFY", sourceId: "L1", text: "Novo lead" }));
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, { ...s.deps, leadOwner: async () => { throw new Error("db"); } }), "HOLD");
  assert.equal(s.sends.length, 0);
  assert.equal((w.outbox[0].nextAttemptAt as Date).getTime(), NOW.getTime() + 60_000);
  const w2 = world(outboxRow({ sourceType: "LEAD_NOTIFY", sourceId: "L1", text: "Novo lead" }));
  const s2 = setup(w2);
  assert.equal(await processOutboxRow(input(w2), s2.ctx, NOW, { ...s2.deps, leadOwner: async () => null }), "SENT");
  assert.equal(s2.sends.length, 1);
});

test("V4-2c: retenção que confirma durante a reserva da vaga: LEAD_NOTIFY não chega ao gateway (CANCELED, vaga devolvida)", async () => {
  const w = world(outboxRow({ sourceType: "LEAD_NOTIFY", sourceId: "L1", text: "Novo lead" }));
  const s = setup(w);
  let retido = false;
  const released: string[] = [];
  const deps = {
    ...s.deps,
    gate: { ...s.deps.gate, reserveSlot: async (k: string, c: string, n: Date) => { const r = await s.deps.gate.reserveSlot(k, c, n); retido = true; return r; }, releaseSlot: async (k: string) => void released.push(k) },
    leadOwner: async () => (retido ? "não enviado: retido pelo roteamento (o anúncio do lead pertence a outro cliente)" : null),
  };
  const r = await processOutboxRow(input(w), s.ctx, NOW, deps as never);
  assert.equal(s.sends.length, 0, "o texto da cópia bloqueada chegou ao gateway");
  assert.equal(r, "CANCELED");
  assert.equal(w.outbox[0].status, "CANCELED");
  assert.deepEqual(released, ["chip1"]);
});

test("V4-2c: automação de lead que perde a prova durante a reserva volta a RETRY sem gastar tentativa, nada sai", async () => {
  const w = world(outboxRow({ sourceType: "AUTOMATION", sourceId: "run1:step1", text: "Oi" }));
  const s = setup(w);
  let retido = false;
  const deps = {
    ...s.deps,
    gate: { ...s.deps.gate, reserveSlot: async (k: string, c: string, n: Date) => { const r = await s.deps.gate.reserveSlot(k, c, n); retido = true; return r; }, releaseSlot: async () => undefined },
    automationLead: async () => (retido ? { acao: "segurar" as const } : null),
  };
  const r = await processOutboxRow(input(w), s.ctx, NOW, deps as never);
  assert.equal(s.sends.length, 0, "a automação da cópia sem prova chegou ao gateway");
  assert.equal(r, "HOLD");
  assert.equal(w.outbox[0].status, "RETRY");
  assert.equal(w.outbox[0].attempts, 0);
});

test("R3: o executor de produção confere o dono (defaultOutboxDeps tem leadOwner)", async () => {
  const { defaultOutboxDeps } = await import("./outbox.executor.js");
  assert.equal(typeof defaultOutboxDeps().leadOwner, "function");
});

// ---------------------------------------------------------------------------
// FIX-lead-cliente (rodada 3): estado persistido do lead na fila; nada termina por retenção
// ---------------------------------------------------------------------------
function leadDb(lead: Record<string, unknown> | null) {
  const updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  return {
    updates,
    db: {
      adsLead: {
        findUnique: async () => (lead ? { ...lead } : null),
        updateMany: async (a: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          updates.push(a);
          if (!lead || (a.where.notifyStatus && a.where.notifyStatus !== lead.notifyStatus)) return { count: 0 };
          Object.assign(lead, a.data);
          return { count: 1 };
        },
      },
    },
  };
}

test("rodada 3: aviso na fila de lead sem prova: linha cancelada com a marca e o lead volta a PENDING (retido), com sourceId novo", async () => {
  const { queuedLeadOwnerHold, routingRetryTag } = await import("../notifications/leadNotify.js");
  for (const state of [null, "QUARANTINED", "BLOCKED_OTHER_OWNER"]) {
    const lead = { id: "L1", routingState: state, notifyStatus: "QUEUED" };
    const f = leadDb(lead);
    const why = await queuedLeadOwnerHold("c1", "L1", f.db as never, NOW.getTime());
    assert.match(String(why), /retido pelo roteamento/, String(state));
    assert.equal(lead.notifyStatus, "PENDING", "nada fica FAILED/PARTIAL por retenção");
    assert.ok(routingRetryTag((lead as Record<string, unknown>).notifyChannels), "marca nova para a fila");
  }
  // OWNED: segue o envio; nada mexe no lead
  const ok = leadDb({ id: "L1", routingState: "OWNED", notifyStatus: "QUEUED" });
  assert.equal(await queuedLeadOwnerHold("c1", "L1#rabc", ok.db as never), null);
  assert.equal(ok.updates.length, 0);
  // lead sumiu: cancela
  assert.match(String(await queuedLeadOwnerHold("c1", "L1", leadDb(null).db as never)), /não encontrado/);
});

test("V6-3: destino da geração antiga não coexiste com a nova: retenção reabre, liberação e reabertura não deixam a linha antiga sair", async () => {
  const { queuedLeadOwnerHold } = await import("../notifications/leadNotify.js");
  // aviso sourceId=L1 com dois destinos na fila
  const lead: Record<string, unknown> = { id: "L1", routingState: null, notifyStatus: "QUEUED", notifyChannels: { whatsapp: { status: "QUEUED", sourceId: "L1", destinos: 2 } } };
  const f = leadDb(lead);
  // destino 1: a cópia perdeu a prova: cancela e reabre o lead
  assert.match(String(await queuedLeadOwnerHold("c1", "L1", f.db as never, NOW.getTime())), /retido pelo roteamento/);
  assert.equal(lead.notifyStatus, "PENDING");
  // a reavaliação libera de novo ANTES do destino 2 ser examinado
  lead.routingState = "OWNED";
  const before = f.updates.length;
  assert.match(String(await queuedLeadOwnerHold("c1", "L1", f.db as never)), /substituído/, "destino 2 da geração antiga saiu com o lead reaberto");
  // o despachante reabre com marca nova (geração corrente na fila)
  lead.notifyStatus = "QUEUED";
  lead.notifyChannels = { whatsapp: { status: "QUEUED", sourceId: "L1#rrotx1", destinos: 1 } };
  assert.match(String(await queuedLeadOwnerHold("c1", "L1", f.db as never)), /substituído/, "linha antiga autorizada junto com a nova");
  assert.equal(await queuedLeadOwnerHold("c1", "L1#rrotx1", f.db as never), null, "a geração corrente sai");
  assert.equal(f.updates.length, before, "linha antiga cancelada sem mexer no lead");
});

test("rodada 3: automação aberta por lead de formulário sem prova: sem estado segura 10 min; outro dono/quarentena cancela; OWNED segue", async () => {
  const { automationLeadHold } = await import("./outbox.executor.js");
  const q = (r: unknown[]) => ({ $queryRaw: async () => r }) as never;
  const row = { clientId: "c1", sourceId: "passo1" };
  assert.deepEqual(await automationLeadHold(q([{ achou: true, routing_state: null }]), row), { acao: "segurar" });
  assert.equal((await automationLeadHold(q([{ achou: true, routing_state: "QUARANTINED" }]), row))?.acao, "cancelar");
  assert.equal((await automationLeadHold(q([{ achou: true, routing_state: "BLOCKED_OTHER_OWNER" }]), row))?.acao, "cancelar");
  assert.equal(await automationLeadHold(q([{ achou: true, routing_state: "OWNED" }]), row), null);
  assert.equal(await automationLeadHold(q([{ achou: false, routing_state: null }]), row), null, "lead do CRM (tabela leads): não é deste roteamento");
  assert.equal(await automationLeadHold(q([]), row), null, "execução sem lead_ref");

  const w = world(outboxRow({ sourceType: "AUTOMATION", sourceId: "passo1", text: "Oi" }));
  const s = setup(w);
  assert.equal(await processOutboxRow(input(w), s.ctx, NOW, { ...s.deps, automationLead: async () => ({ acao: "segurar" }) }), "HOLD");
  assert.equal((w.outbox[0].nextAttemptAt as Date).getTime(), NOW.getTime() + 10 * 60_000);
  assert.equal(s.sends.length, 0);
  const w2 = world(outboxRow({ sourceType: "AUTOMATION", sourceId: "passo1", text: "Oi" }));
  const s2 = setup(w2);
  assert.equal(await processOutboxRow(input(w2), s2.ctx, NOW, { ...s2.deps, automationLead: async () => ({ acao: "cancelar", motivo: "não enviado: retido pelo roteamento (x)" }) }), "CANCELED");
  assert.equal(s2.sends.length, 0);
  const { defaultOutboxDeps } = await import("./outbox.executor.js");
  assert.equal(typeof defaultOutboxDeps().automationLead, "function", "o executor de produção confere");
});
