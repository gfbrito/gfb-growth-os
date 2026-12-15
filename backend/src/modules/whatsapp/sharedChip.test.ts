/**
 * Chip da agência só para clientes listados (1.3-x), com Prisma falso.
 *   cd backend && node --import tsx --test src/modules/whatsapp/sharedChip.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { chipCompartilhadoServe, chipPertenceAoCliente, clientesDoChipCompartilhado, SHARED_CHIP_REFUSED, TIPOS_DE_SISTEMA } = await import("./sharedChip.js");
const { processOutboxRow } = await import("./outbox.executor.js");
const { notSentText, NOT_SENT_WHY } = await import("./sendGate.js");
type OutboxDeps = import("./outbox.executor.js").OutboxDeps;
type TickContext = import("./tickContext.js").TickContext;
type Row = Record<string, unknown>;

const NOW = new Date("2026-12-10T15:00:00Z"); // 12h BRT

beforeEach(() => {
  delete process.env.WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED;
  delete process.env.WHATSAPP_SHARED_CHIP_CLIENTS;
  delete process.env.WHATSAPP_SENDS_DISABLED;
  delete process.env.SEND_SWITCHES_ENABLED;
  delete process.env.OUTBOX_RESERVE_AFTER_CLAIM;
});

const ligar = (lista?: string) => {
  process.env.WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED = "1";
  if (lista !== undefined) process.env.WHATSAPP_SHARED_CHIP_CLIENTS = lista;
};

test("chip compartilhado exige a organização do cliente", () => {
  const client = { organizationId: "org1" };
  assert.equal(chipPertenceAoCliente({ clientId: null, organizationId: "org1" }, client), true);
  assert.equal(chipPertenceAoCliente({ clientId: null, organizationId: "org2" }, client), false);
  assert.equal(chipPertenceAoCliente({ clientId: null, organizationId: null }, client), false);
  assert.equal(chipPertenceAoCliente({ clientId: "A", organizationId: null }, client), true);
  assert.equal(chipPertenceAoCliente({ clientId: "A", organizationId: "org2" }, client), false);
  assert.equal(chipPertenceAoCliente({ clientId: null, organizationId: "org1" }, null), false);
});

test("regra pura: chip com cliente só serve o mesmo cliente, com a chave ligada ou não", () => {
  for (const on of [false, true]) {
    if (on) ligar("A,B");
    assert.equal(chipCompartilhadoServe({ chipClientId: "A", rowClientId: "A", sourceType: "CHAT" }), true);
    assert.equal(chipCompartilhadoServe({ chipClientId: "B", rowClientId: "A", sourceType: "CHAT" }), false);
  }
});

test("regra pura: chave desligada, chip sem cliente serve qualquer um (mesmo com lista)", () => {
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A", sourceType: "CHAT" }), true);
  process.env.WHATSAPP_SHARED_CHIP_CLIENTS = "B";
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A", sourceType: "LAUNCH_MESSAGE" }), true);
  process.env.WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED = "true";
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A", sourceType: "CHAT" }), true, "só \"1\" liga");
});

test("regra pura: chave ligada, lista vazia ou ausente não serve ninguém", () => {
  ligar();
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A", sourceType: "CHAT" }), false);
  for (const lista of ["", " ", ",, ,"]) {
    process.env.WHATSAPP_SHARED_CHIP_CLIENTS = lista;
    assert.equal(clientesDoChipCompartilhado().size, 0);
    assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A", sourceType: "CHAT" }), false);
  }
});

test("regra pura: lista com espaços e vírgulas sobrando é limpa", () => {
  ligar(" A , ,B,, ");
  assert.deepEqual([...clientesDoChipCompartilhado()].sort(), ["A", "B"]);
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A", sourceType: "CHAT" }), true);
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "B", sourceType: "LAUNCH_INBOX" }), true);
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "C", sourceType: "CHAT" }), false);
  assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A ", sourceType: "CHAT" }), false, "id exato");
});

test("tipos de sistema nascem vazios: nenhum tipo da fila passa sem lista", () => {
  ligar("");
  assert.deepEqual([...TIPOS_DE_SISTEMA], []);
  for (const t of ["LAUNCH_MESSAGE", "LAUNCH_INBOX", "CHAT"]) {
    assert.equal(chipCompartilhadoServe({ chipClientId: null, rowClientId: "A", sourceType: t }), false);
  }
});

test("motivo próprio, diferente de chip não cadastrado", () => {
  assert.equal(SHARED_CHIP_REFUSED, "não enviado: o chip da agência não atende este cliente");
  assert.notEqual(SHARED_CHIP_REFUSED, notSentText(NOT_SENT_WHY.CHIP_NOT_FOUND));
});

// Executor com Prisma falso: só o que processOutboxRow usa
function cenario(chipClientId: string | null, rowClientId = "A", o: { chipStatus?: string; expiresAt?: Date; chipOrg?: string | null } = {}) {
  const calls: string[] = [];
  const row: Row = {
    id: "ob1", clientId: rowClientId, instanceKey: "agencia", sourceType: "CHAT", sourceId: "m1", recipient: "+5564999998888",
    recipientKind: "CONTACT", recipientName: "Ana", text: "Oi", mediaUrl: null, mediaType: null, status: "PENDING", attempts: 0,
    expiresAt: o.expiresAt ?? new Date(NOW.getTime() + 3600_000), nextAttemptAt: NOW, statusReason: null,
  };
  const db = {
    whatsAppOutbox: {
      updateMany: async (a: { where: Row; data: Row }) => {
        calls.push(`outbox:${String(a.data.status ?? "hold")}`);
        for (const [k, v] of Object.entries(a.data)) {
          row[k] = v && typeof v === "object" && "increment" in v ? (row[k] as number) + (v as { increment: number }).increment : v;
        }
        return { count: 1 };
      },
    },
    whatsAppInstance: { findUnique: async () => ({ status: o.chipStatus ?? "CONNECTED", clientId: chipClientId, organizationId: o.chipOrg === undefined ? "o1" : o.chipOrg }) },
    chatMessage: { updateMany: async () => ({ count: 1 }) },
    launchInboxMessage: { updateMany: async () => ({ count: 0 }) },
  };
  const gw = {
    sendText: async () => (calls.push("sendText"), { providerMessageId: "wamid-1" }),
    sendMedia: async () => (calls.push("sendMedia"), { providerMessageId: "wamid-1" }),
  };
  const ctx = {
    client: async () => ({ organizationId: "o1", paused: false }),
    gateway: async () => ({ ok: true, gateway: gw }),
  } as unknown as TickContext;
  const deps: OutboxDeps = {
    db: db as unknown as OutboxDeps["db"],
    gate: {
      reserveSlot: async () => (calls.push("reserveSlot"), { ok: true }),
      recordInstanceResult: async (_k: string, ok: boolean) => (calls.push(`recordInstanceResult:${ok}`), { quarantined: false }),
      isOptedOut: async () => false,
    } as unknown as OutboxDeps["gate"],
    sendAllowed: async () => ({ ok: true }),
    ensureSystemTask: (async () => (calls.push("ensureSystemTask"), {})) as unknown as OutboxDeps["ensureSystemTask"],
  };
  return { run: () => processOutboxRow({ ...row } as never, ctx, NOW, deps), row, calls };
}

test("executor recusa chip compartilhado de outra organização com gateway por chip desligado", async () => {
  delete process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED;
  for (const chipOrg of ["o2", null]) {
    const c = cenario(null, "A", { chipOrg });
    assert.equal(await c.run(), "NOT_SENT");
    assert.deepEqual(c.calls, ["outbox:NOT_SENT"]);
  }
});

test("executor, chave ligada e lista vazia: chip da agência vira NOT_SENT sem envio, sem vaga e sem falha no chip", async () => {
  ligar("");
  const c = cenario(null);
  assert.equal(await c.run(), "NOT_SENT");
  assert.equal(c.row.status, "NOT_SENT");
  assert.equal(c.row.statusReason, SHARED_CHIP_REFUSED);
  assert.equal(c.row.attempts, 0);
  assert.deepEqual(c.calls, ["outbox:NOT_SENT"]);
});

test("executor, chave ligada e cliente A na lista: envia pelo chip da agência", async () => {
  ligar("B, A");
  const c = cenario(null);
  assert.equal(await c.run(), "SENT");
  assert.deepEqual(c.calls, ["reserveSlot", "outbox:SENDING", "sendText", "recordInstanceResult:true", "outbox:SENT"]);
});

test("executor, chave ligada e A fora da lista: recusa também com o chip desconectado (não fica segurado)", async () => {
  ligar("B");
  const c = cenario(null, "A", { chipStatus: "DISCONNECTED" });
  assert.equal(await c.run(), "NOT_SENT");
  assert.equal(c.row.statusReason, SHARED_CHIP_REFUSED);
});

test("executor, chave ligada: linha vencida mantém o motivo de vencida", async () => {
  ligar("");
  const c = cenario(null, "A", { expiresAt: new Date(NOW.getTime() - 1000) });
  assert.equal(await c.run(), "NOT_SENT");
  assert.equal(c.row.statusReason, "não enviado: ficou segurado até expirar");
});

test("executor: chip do cliente B numa linha de A continua recusado como chip não cadastrado (chave ligada ou não)", async () => {
  for (const on of [false, true]) {
    if (on) ligar("A,B");
    const c = cenario("B", "A");
    assert.equal(await c.run(), "NOT_SENT");
    assert.equal(c.row.statusReason, notSentText(NOT_SENT_WHY.CHIP_NOT_FOUND));
    assert.deepEqual(c.calls, ["outbox:NOT_SENT"]);
  }
});

test("executor, chave desligada: chip da agência envia como hoje, mesmo com lista que não tem A", async () => {
  process.env.WHATSAPP_SHARED_CHIP_CLIENTS = "B";
  const c = cenario(null);
  assert.equal(await c.run(), "SENT");
  assert.deepEqual(c.calls, ["reserveSlot", "outbox:SENDING", "sendText", "recordInstanceResult:true", "outbox:SENT"]);
});
