/**
 * V3.3-b: organização e provedor pelo chip da linha (regras puras, cache do ciclo e executor com Prisma falso).
 *   cd backend && node --import tsx --test src/modules/whatsapp/chipGateway.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { chipGatewayEnabled, decidirGatewayDoChip, provedorConfere, MOTIVOS_CHIP } = await import("./chipGateway.js");
const { processOutboxRow, GATEWAY_LOAD_HOLD } = await import("./outbox.executor.js");
const { TickContext } = await import("./tickContext.js");
type ChipConta = import("./chipGateway.js").ChipConta;
type OutboxDeps = import("./outbox.executor.js").OutboxDeps;
type Ctx = import("./tickContext.js").TickContext;
type Row = Record<string, unknown>;

const chip = (o: Partial<ChipConta> = {}): ChipConta => ({
  client_id: "c1", provider: null, organization_id: null, channel_account_id: null, conta_org: null, conta_status: null, ...o,
});

beforeEach(() => {
  delete process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED;
  delete process.env.WHATSAPP_SENDS_DISABLED;
  delete process.env.SEND_SWITCHES_ENABLED;
  delete process.env.OUTBOX_RESERVE_AFTER_CLAIM;
  delete process.env.WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED;
});

test("chave: só \"1\" liga", () => {
  assert.equal(chipGatewayEnabled(), false);
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "true";
  assert.equal(chipGatewayEnabled(), false);
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  assert.equal(chipGatewayEnabled(), true);
});

test("org do chip: organization_id, depois a da conta", () => {
  assert.deepEqual(decidirGatewayDoChip({ chip: chip({ organization_id: "o1", conta_org: "o1" }), clientOrg: "o1" }), { ok: true, org: "o1" });
  assert.deepEqual(decidirGatewayDoChip({ chip: chip({ conta_org: "o1", conta_status: "active" }), clientOrg: "o1" }), { ok: true, org: "o1" });
  assert.deepEqual(decidirGatewayDoChip({ chip: chip(), clientOrg: "o1" }), { ok: false, motivo: MOTIVOS_CHIP.SEM_ORG });
});

test("chip de outra organização: recusa, venha a org do chip ou da conta", () => {
  const outra = { ok: false, motivo: MOTIVOS_CHIP.OUTRA_ORG };
  assert.deepEqual(decidirGatewayDoChip({ chip: chip({ organization_id: "oB" }), clientOrg: "oA" }), outra);
  assert.deepEqual(decidirGatewayDoChip({ chip: chip({ conta_org: "oB" }), clientOrg: "oA" }), outra);
  // chip e conta discordam: não escolhe uma das duas
  assert.deepEqual(decidirGatewayDoChip({ chip: chip({ organization_id: "oA", conta_org: "oB" }), clientOrg: "oA" }), outra);
});

test("conta released: recusa; nunca devolve org vazia", () => {
  assert.deepEqual(decidirGatewayDoChip({ chip: chip({ organization_id: "o1", conta_org: "o1", conta_status: "released" }), clientOrg: "o1" }), {
    ok: false, motivo: MOTIVOS_CHIP.CONTA_DESLIGADA,
  });
  assert.deepEqual(decidirGatewayDoChip({ chip: chip(), clientOrg: null }), { ok: false, motivo: MOTIVOS_CHIP.SEM_ORG });
  assert.deepEqual(decidirGatewayDoChip({ chip: chip({ organization_id: "" }), clientOrg: "" }), { ok: false, motivo: MOTIVOS_CHIP.SEM_ORG });
});

test("provedor: nulo confere; diferente recusa", () => {
  assert.equal(provedorConfere(null, "evogo"), true);
  assert.equal(provedorConfere("evolution", "evolution"), true);
  assert.equal(provedorConfere("evogo", "evolution"), false);
  assert.equal(provedorConfere("cloud_api", "evogo"), false);
});

test("textos: todos começam com \"não enviado:\"", () => {
  for (const t of Object.values(MOTIVOS_CHIP)) assert.match(t, /^não enviado: \S/);
});

test("TickContext.chip: cache por instance_key; erro não entra no cache; chips não se misturam", async () => {
  let calls = 0;
  const ctx = new TickContext(async () => null, async (k) => {
    if (++calls === 1) throw new Error("banco fora");
    return chip({ organization_id: `org-${k}` });
  });
  assert.deepEqual(await ctx.chip("A"), { ok: false });
  assert.deepEqual(await ctx.chip("A"), { ok: true, chip: chip({ organization_id: "org-A" }) });
  assert.deepEqual(await ctx.chip("B"), { ok: true, chip: chip({ organization_id: "org-B" }) });
  assert.deepEqual(await ctx.chip("A"), { ok: true, chip: chip({ organization_id: "org-A" }) });
  assert.equal(calls, 3);
});

// ---- executor com Prisma falso ----

const NOW = new Date("2026-12-10T15:00:00Z"); // 12h BRT

function harness(o: { chip?: ChipConta | null | Error; gwProvider?: "evogo" | "evolution"; expired?: boolean; paused?: boolean; instanceExists?: boolean; master?: boolean; scope?: "MASTER" | "CLIENT" | "AGENCY_SHARED"; instanceClientId?: string | null; sourceType?: string } = {}) {
  const row: Row = {
    id: "ob1", clientId: "c1", instanceKey: "chip1", sourceType: o.sourceType ?? "CHAT", sourceId: "m1", recipient: "+5564999998888",
    recipientKind: "CONTACT", recipientName: "Ana", text: "Oi", mediaUrl: null, mediaType: null, status: "PENDING", attempts: 0,
    expiresAt: new Date(NOW.getTime() + (o.expired ? -1 : 3600_000)), nextAttemptAt: NOW, statusReason: null,
  };
  const calls: string[] = [];
  const gatewayOrgs: string[] = [];
  let chipLoads = 0;
  const sends: string[] = [];
  const upd = (label: string, rows: Row[]) => async (a: { where: Row; data: Row }) => {
    calls.push(`${label}:${String(a.data.status ?? "hold")}`);
    let count = 0;
    for (const r of rows) {
      if (Object.entries(a.where).some(([k, v]) => (v instanceof Date ? (r[k] as Date)?.getTime() !== v.getTime() : r[k] !== v))) continue;
      for (const [k, v] of Object.entries(a.data)) r[k] = v && typeof v === "object" && "increment" in v ? (r[k] as number) + 1 : v;
      count++;
    }
    return { count };
  };
  const chats: Row[] = [{ outboxId: "ob1", status: "PENDING" }];
  const db = {
    whatsAppOutbox: { updateMany: upd("outbox", [row]) },
    whatsAppInstance: {
      findUnique: async () => {
        calls.push("instance.findUnique");
        const scope = o.scope ?? (o.master ? "MASTER" : null);
        const clientId = o.instanceClientId === undefined ? "c1" : o.instanceClientId;
        return (o.instanceExists ?? o.chip !== null)
          ? { status: "CONNECTED", clientId, organizationId: "oA", channelAccount: scope ? { scope } : null }
          : null;
      },
    },
    chatMessage: { updateMany: upd("chat", chats) },
    launchInboxMessage: { updateMany: upd("inbox", []) },
  };
  const gw = {
    provider: o.gwProvider ?? "evogo",
    sendText: async (k: string) => (calls.push("gateway.sendText"), sends.push(k), { providerMessageId: "w1" }),
  };
  const ctx = {
    client: async () => (calls.push("ctx.client"), { organizationId: "oA", paused: !!o.paused }),
    gateway: async (org: string) => (calls.push("ctx.gateway"), gatewayOrgs.push(org), { ok: true, gateway: gw }),
    chip: async () => {
      calls.push("ctx.chip");
      chipLoads++;
      if (o.chip instanceof Error) return { ok: false };
      return { ok: true, chip: o.chip === undefined ? chip({ organization_id: "oA", provider: "evogo" }) : o.chip };
    },
  } as unknown as Ctx;
  const deps: OutboxDeps = {
    db: db as unknown as OutboxDeps["db"],
    gate: {
      reserveSlot: async () => (calls.push("reserveSlot"), { ok: true }),
      recordInstanceResult: async (_k: string, ok: boolean) => (calls.push(`recordInstanceResult:${ok}`), { quarantined: false }),
      isOptedOut: async () => (calls.push("isOptedOut"), false),
    } as unknown as OutboxDeps["gate"],
    sendAllowed: async () => ({ ok: true }),
    ensureSystemTask: (async () => ({})) as unknown as OutboxDeps["ensureSystemTask"],
  };
  const run = () => processOutboxRow({ ...row } as never, ctx, NOW, deps);
  return { row, chats, calls, sends, gatewayOrgs, chipLoads: () => chipLoads, run };
}

const HOJE = [
  "ctx.client", "ctx.gateway", "instance.findUnique", "isOptedOut", "reserveSlot", "outbox:SENDING",
  "gateway.sendText", "recordInstanceResult:true", "outbox:SENT", "chat:SENT",
];

test("chave desligada: não lê a conta do chip e usa o gateway do cliente", async () => {
  const h = harness({ chip: chip({ organization_id: "oB", provider: "evolution" }) });
  assert.equal(await h.run(), "SENT");
  assert.equal(h.chipLoads(), 0);
  assert.deepEqual(h.calls, HOJE);
  assert.deepEqual(h.gatewayOrgs, ["oA"]);
});

test("chave ligada, chip da mesma organização e provedor: envia pelo gateway da org do chip", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness();
  assert.equal(await h.run(), "SENT");
  assert.equal(h.chipLoads(), 1);
  assert.deepEqual(h.gatewayOrgs, ["oA"]);
  assert.deepEqual(h.sends, ["chip1"]);
});

test("chave ligada, chip de outra organização: NOT_SENT sem gateway, sem envio, sem falha no chip", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: chip({ organization_id: "oB" }) });
  assert.equal(await h.run(), "NOT_SENT");
  assert.equal(h.row.status, "NOT_SENT");
  assert.equal(h.row.statusReason, MOTIVOS_CHIP.OUTRA_ORG);
  assert.equal(h.chats[0].status, "NOT_SENT");
  assert.deepEqual(h.calls, ["ctx.client", "ctx.chip", "outbox:NOT_SENT", "chat:NOT_SENT"]);
  assert.deepEqual(h.gatewayOrgs, []);
  assert.deepEqual(h.sends, []);
});

test("chave ligada, conta released: NOT_SENT sem envio", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: chip({ organization_id: "oA", conta_org: "oA", conta_status: "released" }) });
  assert.equal(await h.run(), "NOT_SENT");
  assert.equal(h.row.statusReason, MOTIVOS_CHIP.CONTA_DESLIGADA);
  assert.deepEqual(h.sends, []);
});

test("chave ligada, provedor diferente do gateway: NOT_SENT sem sendText nem falha no chip", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: chip({ organization_id: "oA", provider: "evolution" }), gwProvider: "evogo" });
  assert.equal(await h.run(), "NOT_SENT");
  assert.equal(h.row.statusReason, MOTIVOS_CHIP.OUTRO_PROVEDOR);
  assert.deepEqual(h.calls, ["ctx.client", "ctx.chip", "ctx.gateway", "outbox:NOT_SENT", "chat:NOT_SENT"]);
  assert.deepEqual(h.sends, []);
});

test("chave ligada, erro ao ler o chip: HOLD de 1 min, sem gateway e sem envio", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: new Error("coluna não existe") });
  assert.equal(await h.run(), "HOLD");
  assert.equal(h.row.status, "PENDING");
  assert.equal(h.row.statusReason, GATEWAY_LOAD_HOLD);
  assert.equal((h.row.nextAttemptAt as Date).getTime(), NOW.getTime() + 60_000);
  assert.deepEqual(h.gatewayOrgs, []);
  assert.deepEqual(h.sends, []);
});

test("chave ligada, erro ao ler o chip com a linha vencida: o portão encerra, sem envio", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: new Error("fora"), expired: true });
  assert.equal(await h.run(), "NOT_SENT");
  assert.match(String(h.row.statusReason), /até expirar/);
  assert.deepEqual(h.gatewayOrgs, []);
  assert.deepEqual(h.sends, []);
});

test("chave ligada, leitura sem linha do chip: portão recusa", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: null });
  assert.equal(await h.run(), "NOT_SENT");
  assert.equal(h.row.statusReason, "não enviado: chip não cadastrado");
  assert.deepEqual(h.sends, []);
});

test("TickContext não guarda ausência de chip em cache", async () => {
  let calls = 0;
  const ctx = new TickContext(async () => null, async () => ++calls === 1 ? null : chip({ organization_id: "oA" }));
  assert.deepEqual(await ctx.chip("A"), { ok: true, chip: null });
  assert.deepEqual(await ctx.chip("A"), { ok: true, chip: chip({ organization_id: "oA" }) });
  assert.equal(calls, 2);
});

test("leitura divergente: chip ausente e instância encontrada nunca envia", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: null, instanceExists: true });
  assert.equal(await h.run(), "NOT_SENT");
  assert.equal(h.row.statusReason, "não enviado: chip não cadastrado");
  assert.deepEqual(h.sends, []);
});

test("executor recusa chip sem organização", async () => {
  process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
  const h = harness({ chip: chip() });
  assert.equal(await h.run(), "NOT_SENT");
  assert.equal(h.row.statusReason, MOTIVOS_CHIP.SEM_ORG);
  assert.deepEqual(h.sends, []);
});

for (const [nome, c] of [["conta desligada", chip({ organization_id: "oA", conta_status: "released" })], ["provedor divergente", chip({ organization_id: "oA", provider: "evolution" })]] as const) {
  for (const freio of ["global", "pausa", "vencida"] as const) {
    test(`${nome}: respeita ${freio}`, async () => {
      process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
      if (freio === "global") process.env.WHATSAPP_SENDS_DISABLED = "1";
      const h = harness({ chip: c, paused: freio === "pausa", expired: freio === "vencida" });
      assert.equal(await h.run(), freio === "vencida" ? "NOT_SENT" : "HOLD");
      if (freio === "vencida") assert.equal(h.row.statusReason, "não enviado: ficou segurado até expirar");
      else assert.equal(h.row.status, "PENDING");
      assert.deepEqual(h.sends, []);
    });
  }
}

for (const sourceType of ["CHAT", "FLOW", "CRM_BROADCAST", "LAUNCH_MESSAGE", "LAUNCH_INBOX"]) {
  for (const enabled of [false, true]) {
    test(`conta mestre bloqueia ${sourceType} com gateway por chip ${enabled ? "ligado" : "desligado"}`, async () => {
      if (enabled) process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
      const h = harness({ master: true, sourceType });
      assert.equal(await h.run(), "NOT_SENT");
      assert.equal(h.row.statusReason, "não enviado: chip vinculado à conta mestre");
      assert.deepEqual(h.sends, []);
    });
  }
}

for (const [scope, instanceClientId] of [["CLIENT", "c1"], ["AGENCY_SHARED", null]] as const) {
  for (const enabled of [false, true]) {
    test(`chip com channelAccount de escopo ${scope} continua enviando com gateway por chip ${enabled ? "ligado" : "desligado"}`, async () => {
      if (enabled) process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED = "1";
      const h = harness({
        scope,
        instanceClientId,
        chip: chip({ client_id: instanceClientId, organization_id: "oA", provider: "evogo" }),
      });
      assert.equal(await h.run(), "SENT");
      assert.equal(h.row.status, "SENT");
      assert.deepEqual(h.sends, ["chip1"]);
    });
  }
}
