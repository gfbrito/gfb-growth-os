/**
 * Exclusão e exportação LGPD com um banco falso em memória (sem banco, sem rede).
 *   cd backend && node --import tsx --test src/modules/crm/privacy.erase.test.ts
 *
 * O falso entende só os filtros que privacy.service usa: igualdade, null, { in },
 * { equals, mode: "insensitive" } e OR. Teste com banco real fica para a 0.25a.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { eraseSubject, eraseSubjectByKey, exportSubject, eraseClientData } = await import("./privacy.service.js");
const { contactKey, phoneVariants } = await import("../../utils/phone.js");
const { registerModules } = await import("../registry/index.js");
type Db = Parameters<typeof eraseClientData>[1];

type Row = Record<string, unknown>;

function matchOne(v: unknown, cond: unknown): boolean {
  if (cond === null) return v === null || v === undefined;
  if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
  if (typeof cond === "object") {
    const c = cond as { in?: unknown[]; equals?: string; mode?: string };
    if (c.in) return c.in.includes(v);
    if (c.equals !== undefined) {
      return c.mode === "insensitive" ? typeof v === "string" && v.toLowerCase() === c.equals.toLowerCase() : v === c.equals;
    }
    throw new Error(`filtro não suportado pelo falso: ${JSON.stringify(cond)}`);
  }
  return v === cond;
}

function matches(row: Row, where: Row = {}): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (k === "OR") {
      if (!(cond as Row[]).some((w) => matches(row, w))) return false;
    } else if (!matchOne(row[k], cond)) return false;
  }
  return true;
}

function table(rows: Row[]) {
  const apply = (r: Row, data: Row) => {
    for (const [k, v] of Object.entries(data)) if (v !== undefined) r[k] = v;
  };
  return {
    rows,
    findFirst: async (a: { where: Row }) => {
      const r = rows.find((x) => matches(x, a.where));
      return r ? { ...r, identities: [] } : null;
    },
    findUnique: async (a: { where: Row }) => {
      const r = rows.find((x) => matches(x, a.where));
      return r ? { ...r } : null;
    },
    create: async (a: { data: Row }) => {
      const r = { id: `PR${rows.length + 1}`, ...a.data };
      rows.push(r);
      return { ...r };
    },
    findMany: async (a: { where?: Row } = {}) => rows.filter((x) => matches(x, a.where)).map((x) => ({ ...x })),
    updateMany: async (a: { where: Row; data: Row }) => {
      let count = 0;
      for (const r of rows) if (matches(r, a.where)) (apply(r, a.data), count++);
      return { count };
    },
    update: async (a: { where: Row; data: Row }) => {
      const r = rows.find((x) => matches(x, a.where));
      if (!r) throw new Error("registro não encontrado");
      apply(r, a.data);
      return { ...r };
    },
    deleteMany: async (a: { where?: Row } = {}) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], a.where)) rows.splice(i, 1);
      return { count: before - rows.length };
    },
    delete: async (a: { where: Row }) => {
      const i = rows.findIndex((x) => matches(x, a.where));
      if (i < 0) throw new Error("registro não encontrado");
      return rows.splice(i, 1)[0];
    },
  };
}

const MODELS = [
  "client", "lead", "launch", "order", "capiOutbox", "recoveryItem", "subscriptionItem", "chatConversation", "chatMessage",
  "whatsAppOutbox", "crmBroadcast", "launchParticipant", "launchInboxMessage", "checkoutIntent", "conversionReviewQueueItem",
  "conversionAuditLog", "dispatchedRule", "operationalNotification", "adsLead", "mediaAsset", "mediaUpload", "clientPixel",
  "chatConversationNote", "aiSuggestion", "hubRetroAccountHour", "hubBackfillProgress",
  "hubStoreUnit", "hubIdentity", "hubFieldClaim", "hubBudgetTarget", "hubEconomicGroupMember", "hubEconomicGroup", "hubEpisodeLedger",
] as const;
type Model = (typeof MODELS)[number];
// privacyRequest fica fora de MODELS: os retratos de antes e depois comparam só os dados do titular.
type FakeDb = Record<Model | "privacyRequest", ReturnType<typeof table>> & { $transaction: (fn: (tx: unknown) => Promise<unknown>, opts?: unknown) => Promise<unknown> };

const PHONE = "+5564999990001";
// Mesmo telefone nos dois clientes: a exclusão em A não pode tocar em B.
const PHONE_DIGITS = PHONE.replace(/\D/g, "");
const PHONE_SEM_55 = PHONE_DIGITS.slice(2);

function seed(): FakeDb {
  const data: Record<Model, Row[]> = Object.fromEntries(MODELS.map((m) => [m, []])) as unknown as Record<Model, Row[]>;
  for (const cid of ["cA", "cB"]) {
    const lid = `L-${cid}`;
    const other = `L2-${cid}`;
    const launch = `LA-${cid}`;
    data.client.push({ id: cid, organizationId: `org-${cid}`, salesWebhookSecret: "s", metaToken: "t" });
    data.lead.push({ id: lid, clientId: cid, email: "Ana@Ex.com", secondaryEmails: [], phone: PHONE });
    data.lead.push({ id: other, clientId: cid, email: "outro@ex.com", secondaryEmails: [], phone: "+5511988887777" });
    data.launch.push({ id: launch, clientId: cid });
    data.order.push({ id: `O-${cid}`, clientId: cid, leadId: lid, leadEmail: "ana@ex.com", capiIdxMatched: null });
    data.order.push({ id: `O2-${cid}`, clientId: cid, leadId: other, leadEmail: "outro@ex.com", capiIdxMatched: null });
    data.recoveryItem.push({ id: `R-${cid}`, clientId: cid, customerEmail: "ANA@ex.com", customerPhone: null });
    data.subscriptionItem.push({ id: `S-${cid}`, clientId: cid, leadId: null, customerEmail: null, customerPhone: PHONE_DIGITS });
    // Conversa pelo leadId e conversa achada só pelo telefone sem o 55
    data.chatConversation.push({ id: `CV1-${cid}`, clientId: cid, leadId: lid, phone: PHONE_DIGITS, notes: "nota", messages: [{ t: "antiga" }] });
    data.chatConversation.push({ id: `CV2-${cid}`, clientId: cid, leadId: null, phone: PHONE_SEM_55, notes: "", messages: [] });
    data.chatConversation.push({ id: `CV3-${cid}`, clientId: cid, leadId: other, phone: "5511988887777", notes: "", messages: [] });
    for (let i = 1; i <= 3; i++) data.chatMessage.push({ id: `M${i}-CV1-${cid}`, conversationId: `CV1-${cid}`, sender: "CONTACT", text: `oi ${i}`, status: "RECEIVED" });
    data.chatMessage.push({ id: `M1-CV2-${cid}`, conversationId: `CV2-${cid}`, sender: "AGENT", text: "olá", status: "SENT" });
    data.chatMessage.push({ id: `M1-CV3-${cid}`, conversationId: `CV3-${cid}`, sender: "CONTACT", text: "de outro", status: "RECEIVED" });
    // 2.1c: nota interna na conversa do titular e na de outro contato
    data.chatConversationNote.push({ id: `NT1-${cid}`, clientId: cid, organizationId: `org-${cid}`, conversationId: `CV1-${cid}`, authorId: null, text: "nota do titular" });
    data.chatConversationNote.push({ id: `NT3-${cid}`, clientId: cid, organizationId: `org-${cid}`, conversationId: `CV3-${cid}`, authorId: null, text: "nota de outro" });
    data.whatsAppOutbox.push({ id: `W-BC-${cid}`, clientId: cid, sourceType: "CRM_BROADCAST", recipient: PHONE_DIGITS, status: "SENT" });
    data.whatsAppOutbox.push({ id: `W-CHAT-${cid}`, clientId: cid, sourceType: "CHAT", recipient: PHONE_DIGITS, status: "PENDING" });
    data.whatsAppOutbox.push({ id: `W-LI-${cid}`, clientId: cid, sourceType: "LAUNCH_INBOX", recipient: PHONE_DIGITS, status: "RETRY" });
    data.whatsAppOutbox.push({ id: `W-LM-${cid}`, clientId: cid, sourceType: "LAUNCH_MESSAGE", recipient: PHONE_SEM_55, status: "SENT" });
    data.whatsAppOutbox.push({ id: `W-OUT-${cid}`, clientId: cid, sourceType: "CHAT", recipient: "5511988887777", status: "PENDING" });
    data.crmBroadcast.push({ id: `B-${cid}`, clientId: cid });
    data.launchParticipant.push({ id: `P-${cid}`, launchId: launch, phone: PHONE, name: "Ana", crmLeadId: lid });
    data.launchParticipant.push({ id: `P2-${cid}`, launchId: launch, phone: "+5511988887777", name: "Outro", crmLeadId: other });
    data.launchInboxMessage.push({ id: `I-${cid}`, launchId: launch, participantPhone: PHONE_DIGITS, messageText: "dúvida" });
    data.launchInboxMessage.push({ id: `I2-${cid}`, launchId: launch, participantPhone: "5511988887777", messageText: "outra" });
    data.conversionReviewQueueItem.push({ id: `Q-${cid}`, clientId: cid, leadId: lid });
    data.conversionAuditLog.push({ id: `AL-${cid}`, clientId: cid, leadId: lid, leadName: "Ana" });
    data.dispatchedRule.push({ leadId: lid, ruleId: "r1", cycle: 1 });
    data.operationalNotification.push({ id: `N-${cid}`, clientId: cid, leadId: lid });
    data.adsLead.push({ id: `AD-${cid}`, clientId: cid, crmLeadId: lid, email: "ana@ex.com", phone: PHONE, name: "Ana", fieldData: [], routingState: "OWNED" });
    data.adsLead.push({ id: `AD2-${cid}`, clientId: cid, crmLeadId: null, email: "x@ex.com", phone: null, name: "X", fieldData: [], routingState: "OWNED" });
    data.mediaAsset.push({ id: `MA-${cid}`, clientId: cid });
    data.mediaUpload.push({ id: `MU-${cid}`, clientId: cid });
    // HUB.6: retro horário e progresso do backfill (só números); saem no offboarding, nunca no titular
    data.hubRetroAccountHour.push({ id: `HR-${cid}`, clientId: cid, adAccountId: `act_${cid}`, hour: 20 });
    data.hubBackfillProgress.push({ id: `HP-${cid}`, clientId: cid, adAccountId: `act_${cid}`, status: "ok" });
    // HUB.10: cadastro do hub (só no offboarding)
    data.hubStoreUnit.push({ id: `HU-${cid}`, clientId: cid });
    data.hubIdentity.push({ id: `HI-${cid}`, clientId: cid });
    data.hubFieldClaim.push({ id: `HC-${cid}`, clientId: cid });
    data.hubBudgetTarget.push({ id: `HB-${cid}`, clientId: cid });
    data.hubEconomicGroupMember.push({ clientId: cid, groupId: `HG-${cid}` });
    data.hubEpisodeLedger.push({ id: `HE-${cid}`, clientId: cid }); // HUB.20
  }
  const db = Object.fromEntries(MODELS.map((m) => [m, table(data[m])])) as unknown as FakeDb;
  db.privacyRequest = table([]);
  db.$transaction = async (fn) => fn(db);
  // 2.1c: trava das conversas antes de apagar as notas (SELECT ... FOR UPDATE); o falso só aceita
  (db as unknown as { $executeRaw: () => Promise<number> }).$executeRaw = async () => 0;
  (db as unknown as { $queryRaw: () => Promise<unknown[]> }).$queryRaw = async () => [];
  return db;
}

const asDb = (db: FakeDb) => db as unknown as Db;
const of = (db: FakeDb, m: Model, f: (r: Row) => boolean) => db[m].rows.filter(f);
const cidOf = (r: Row) => String(r.clientId ?? r.launchId ?? r.conversationId ?? r.leadId ?? "").split("-").pop();

function snapshotB(db: FakeDb): string {
  return JSON.stringify(MODELS.map((m) => [m, db[m].rows.filter((r) => r.id === "cB" || cidOf(r) === "cB")]));
}

test("seed: variantes do telefone cobrem a forma sem o 55", () => {
  const vs = phoneVariants(PHONE).map((p) => p.replace(/\D/g, ""));
  assert.ok(vs.includes(PHONE_SEM_55));
});

test("caracterização: eraseSubject mantém as contagens de hoje", async () => {
  const db = seed();
  const c = await eraseSubject("cA", "L-cA", asDb(db));
  assert.ok(c);
  const hoje = {
    orders: 1, capiOutbox: 0, recoveryItems: 1, subscriptions: 1, chats: 2, broadcastItems: 1, launchParticipants: 1, launchInbox: 1,
    checkoutIntents: 0, reviewQueue: 1, auditLogs: 1, dispatchedRules: 1, notifications: 1, adsLeads: 1, leads: 1,
  };
  for (const [k, v] of Object.entries(hoje)) assert.equal(c[k], v, `chave ${k}`);
});

test("caracterização: eraseSubject devolve null para lead de outro cliente", async () => {
  const db = seed();
  assert.equal(await eraseSubject("cA", "L-cB", asDb(db)), null);
});

test("caracterização: exportSubject mantém as seções de hoje", async () => {
  const db = seed();
  const out = await exportSubject("cA", "L-cA", asDb(db));
  assert.ok(out);
  for (const k of ["geradoEm", "titular", "pedidos", "recuperacao", "assinaturas", "conversasWhatsApp", "participacoesEmLancamentos", "leadsDeAnuncio", "conversoesEnviadas"]) {
    assert.ok(k in out, `seção ${k}`);
  }
  assert.equal((out.conversasWhatsApp as Row[]).length, 2);
  assert.equal((out.pedidos as Row[]).length, 1);
});

test("caracterização: eraseClientData mantém as contagens de hoje", async () => {
  const db = seed();
  const c = await eraseClientData("cA", asDb(db));
  const hoje = {
    capiOutbox: 0, orders: 2, recoveryItems: 1, subscriptions: 1, chats: 3, broadcastItems: 1, broadcasts: 1, reviewQueue: 1,
    auditLogs: 1, notifications: 1, dispatchedRules: 1, leads: 2,
  };
  for (const [k, v] of Object.entries(hoje)) assert.equal(c[k], v, `chave ${k}`);
  const cli = db.client.rows.find((r) => r.id === "cA")!;
  assert.equal(cli.salesWebhookSecret, null);
  assert.equal(cli.metaToken, null);
});

const msgsOf = (db: FakeDb, convIds: string[]) => of(db, "chatMessage", (r) => convIds.includes(r.conversationId as string));

test("caso 1: exportSubject traz as mensagens e eraseSubject apaga mensagens e conversas do titular", async () => {
  const db = seed();
  const out = await exportSubject("cA", "L-cA", asDb(db));
  const conv = (out!.conversasWhatsApp as Row[]).find((c) => c.id === "CV1-cA")!;
  assert.deepEqual((conv.mensagens as Row[]).map((m) => m.text), ["oi 1", "oi 2", "oi 3"]);

  const c = await eraseSubject("cA", "L-cA", asDb(db));
  assert.equal(c!.chatMessages, 4);
  assert.equal(msgsOf(db, ["CV1-cA", "CV2-cA"]).length, 0);
  assert.equal(of(db, "chatConversation", (r) => r.id === "CV1-cA" || r.id === "CV2-cA").length, 0);
  // Conversa de outro contato do mesmo cliente fica
  assert.equal(msgsOf(db, ["CV3-cA"]).length, 1);
});

test("caso 2: eraseSubject apaga o outbox do titular de qualquer sourceType, inclusive pendente", async () => {
  const db = seed();
  const c = await eraseSubject("cA", "L-cA", asDb(db));
  const sobra = of(db, "whatsAppOutbox", (r) => r.clientId === "cA" && r.id !== "W-OUT-cA");
  assert.deepEqual(sobra, []);
  assert.equal(c!.broadcastItems, 1);
  assert.equal(c!.outboxItems, 3);
  assert.equal(of(db, "whatsAppOutbox", (r) => r.id === "W-OUT-cA").length, 1);
});

test("caso 3: apagar o titular ou o cliente A não muda nada do cliente B", async () => {
  const db = seed();
  const antes = snapshotB(db);
  await eraseSubject("cA", "L-cA", asDb(db));
  assert.equal(snapshotB(db), antes);
  await eraseClientData("cA", asDb(db));
  assert.equal(snapshotB(db), antes);
  assert.equal(of(db, "chatMessage", (r) => cidOf(r) === "cA").length, 0);
  assert.equal(of(db, "whatsAppOutbox", (r) => r.clientId === "cA").length, 0);
  assert.equal(msgsOf(db, ["CV1-cB", "CV2-cB", "CV3-cB"]).length, 5);
});

test("caso 4: eraseClientData zera cada tabela nova do cliente e devolve a contagem", async () => {
  const db = seed();
  const c = await eraseClientData("cA", asDb(db));
  assert.equal(c.chatMessages, 5);
  assert.equal(c.outboxItems, 4);
  assert.equal(c.adsLeads, 2);
  assert.equal(c.launchParticipants, 2);
  assert.equal(c.launchInbox, 2);
  assert.equal(c.mediaAssets, 1);
  assert.equal(c.mediaUploads, 1);
  assert.equal(msgsOf(db, ["CV1-cA", "CV2-cA", "CV3-cA"]).length, 0);
  for (const m of ["whatsAppOutbox", "adsLead", "mediaAsset", "mediaUpload", "chatConversation"] as const) {
    assert.equal(of(db, m, (r) => r.clientId === "cA").length, 0, m);
    assert.ok(of(db, m, (r) => r.clientId === "cB").length > 0, `${m} de B`);
  }
  for (const m of ["launchParticipant", "launchInboxMessage"] as const) {
    assert.equal(of(db, m, (r) => r.launchId === "LA-cA").length, 0, m);
    assert.equal(of(db, m, (r) => r.launchId === "LA-cB").length, 2, `${m} de B`);
  }
});

test("caso 5: mensagens em lotes de 1.000 conversas", async () => {
  const db = seed();
  for (let i = 0; i < 2500; i++) {
    db.chatConversation.rows.push({ id: `CVX${i}-cA`, clientId: "cA", leadId: null, phone: `55119000${String(i).padStart(5, "0")}`, notes: "", messages: [] });
    db.chatMessage.rows.push({ id: `MX${i}-cA`, conversationId: `CVX${i}-cA`, sender: "CONTACT", text: "x", status: "RECEIVED" });
  }
  const inSizes: number[] = [];
  const del = db.chatMessage.deleteMany;
  db.chatMessage.deleteMany = async (a: { where?: Row } = {}) => {
    inSizes.push(((a.where?.conversationId as { in: unknown[] }) ?? { in: [] }).in.length);
    return del(a);
  };
  const opts: unknown[] = [];
  db.$transaction = async (fn, o) => (opts.push(o), fn(db));
  const c = await eraseClientData("cA", asDb(db));
  assert.deepEqual(opts, [{ timeout: 120_000, maxWait: 30_000 }]);
  assert.equal(c.chatMessages, 2505);
  assert.ok(inSizes.every((n) => n <= 1000), String(inSizes));
});

// IG.4-d: privacy de cada módulo registrado. O registro é global e não tem limpeza:
// os dois módulos de teste entram uma vez só (nomes únicos) e o comportamento vem de `mod`.
// O teste sem módulo roda antes do primeiro registro (node:test roda em ordem no arquivo).

/** Transação falsa que desfaz: guarda as linhas e devolve se fn lançar. */
function withRollback(db: FakeDb): FakeDb {
  db.$transaction = async (fn) => {
    const saved = MODELS.map((m) => [m, structuredClone(db[m].rows)] as const);
    try {
      return await fn(db);
    } catch (err) {
      for (const [m, rows] of saved) db[m].rows.splice(0, db[m].rows.length, ...rows);
      throw err;
    }
  };
  return db;
}

const mod = {
  calls: [] as { module: string; fn: string; args: unknown[]; leadsA: number; ordersA: number }[],
  failB: false,
  /** rev3: erros que o MOD_B lança, um por chamada, antes de responder normal. */
  erros: [] as unknown[],
  /** rev3: transações abertas (tentativas da exclusão). */
  transacoes: 0,
  db: null as FakeDb | null,
};
const MOD_A = "ig4d-teste-a";
const MOD_B = "ig4d-teste-b";
let registered = false;

function ensureModules(): void {
  if (registered) return;
  registered = true;
  const spy = (module: string, fn: string, ret: unknown) => async (...args: unknown[]) => {
    const db = mod.db!;
    mod.calls.push({
      module, fn, args,
      leadsA: db.lead.rows.filter((r) => r.clientId === "cA").length,
      ordersA: db.order.rows.filter((r) => r.clientId === "cA").length,
    });
    if (module === MOD_B && mod.failB) throw new Error("falha de teste");
    if (module === MOD_B && mod.erros.length) throw mod.erros.shift();
    return ret;
  };
  registerModules([
    { name: MOD_A, privacy: { tables: ["ig_a"], eraseClient: spy(MOD_A, "eraseClient", 7), eraseContact: spy(MOD_A, "eraseContact", 2) } },
    { name: MOD_B, privacy: { tables: ["ig_b"], eraseClient: spy(MOD_B, "eraseClient", { contatos: 3, eventos: 4 }), eraseContact: spy(MOD_B, "eraseContact", { contatos: 1 }) } },
  ]);
}

function freshDb(): FakeDb {
  const db = withRollback(seed());
  const tx = db.$transaction;
  db.$transaction = async (fn, o) => { mod.transacoes++; return tx(fn, o); };
  mod.db = db;
  mod.calls = [];
  mod.failB = false;
  mod.erros = [];
  mod.transacoes = 0;
  return db;
}

test("IG.4-d caso 4: sem módulo registrado o retorno é o da 0.1", async () => {
  const s = await eraseSubject("cA", "L-cA", asDb(freshDb()));
  assert.deepEqual(s, {
    orders: 1, capiOutbox: 0, recoveryItems: 1, subscriptions: 1, chatMessages: 4, chatNotes: 1, chats: 2, broadcastItems: 1, outboxItems: 3,
    launchParticipants: 1, launchInbox: 1, checkoutIntents: 0, reviewQueue: 1, auditLogs: 1, dispatchedRules: 1, notifications: 1,
    adsLeads: 1, leads: 1, inboundMediaJobs: 0, inboundMedia: 0, aiSuggestions: 0,
  });
  const c = await eraseClientData("cA", asDb(freshDb()));
  assert.deepEqual(c, {
    capiOutbox: 0, orders: 2, recoveryItems: 1, subscriptions: 1, chatMessages: 5, chatNotes: 2, chats: 3, broadcastItems: 1, outboxItems: 4,
    launchParticipants: 2, launchInbox: 2, adsLeads: 2, mediaAssets: 1, mediaUploads: 1, broadcasts: 1, reviewQueue: 1, auditLogs: 1,
    notifications: 1, dispatchedRules: 1, leads: 2, inboundMediaJobs: 0, inboundMedia: 0, aiSuggestions: 0,
    hubRetroHoras: 1, hubBackfillProgresso: 1, // HUB.6: só no offboarding; o titular não as toca
    hubLojas: 1, hubIdentidades: 1, hubAfirmacoes: 1, hubMetas: 1, hubGrupoMembros: 1, // HUB.10: idem
    hubEpisodios: 1, // HUB.20: idem
  });
});

test("0.1d caso 3b: Instagram sem módulo registrado devolve contagens vazias", async () => {
  const db = freshDb();
  const antes = JSON.stringify(MODELS.map((m) => [m, db[m].rows]));
  assert.deepEqual(await eraseSubjectByKey("cA", { channel: "instagram", key: "17841400000000000" }, asDb(db)), { aiSuggestions: 0 });
  assert.deepEqual(await eraseSubjectByKey("cA", { channel: "instagram", key: "@fulano" }, asDb(db)), { aiSuggestions: 0 });
  assert.equal(JSON.stringify(MODELS.map((m) => [m, db[m].rows])), antes);
});

test("IG.4-d caso 1: eraseClientData chama eraseClient de cada módulo, em ordem, depois do CRM e antes dos leads", async () => {
  ensureModules();
  const db = freshDb();
  const c = await eraseClientData("cA", asDb(db));
  const ours = mod.calls.filter((x) => x.module === MOD_A || x.module === MOD_B);
  assert.deepEqual(ours.map((x) => `${x.module}:${x.fn}`), [`${MOD_A}:eraseClient`, `${MOD_B}:eraseClient`]);
  for (const x of ours) {
    assert.equal(x.args[0], db, "tx da transação");
    assert.equal(x.args[1], "cA");
    assert.equal(x.ordersA, 0, "pedidos já apagados");
    assert.equal(x.leadsA, 2, "leads ainda lá");
  }
  assert.equal(c[MOD_A], 7);
  assert.equal(c[`${MOD_B}.contatos`], 3);
  assert.equal(c[`${MOD_B}.eventos`], 4);
  assert.equal(c.leads, 2);
});

test("IG.4-d caso 2: eraseSubject passa clientId e { leadId } para eraseContact de cada módulo", async () => {
  ensureModules();
  const db = freshDb();
  const c = await eraseSubject("cA", "L-cA", asDb(db));
  const ours = mod.calls.filter((x) => x.module === MOD_A || x.module === MOD_B);
  // 1.21 (R3): depois do { leadId }, uma segunda passada pela chave do WhatsApp do titular (contato sem lead_ref)
  assert.deepEqual(ours.map((x) => `${x.module}:${x.fn}`), [`${MOD_A}:eraseContact`, `${MOD_B}:eraseContact`, `${MOD_A}:eraseContact`, `${MOD_B}:eraseContact`]);
  for (const x of ours.slice(0, 2)) assert.deepEqual(x.args, [db, "cA", { leadId: "L-cA" }]);
  for (const x of ours.slice(2)) assert.deepEqual(x.args, [db, "cA", { channel: "whatsapp", key: contactKey(PHONE) }]);
  assert.equal(ours[0].leadsA, 2, "lead ainda lá");
  assert.equal(ours[2].leadsA, 2, "lead ainda lá na passada pela chave");
  assert.equal(c![MOD_A], 4, "as duas passadas somam");
  assert.equal(c![`${MOD_B}.contatos`], 2);
});

test("IG.4-d caso 3: módulo que lança desfaz tudo e o erro cita o módulo", async () => {
  ensureModules();
  for (const run of [(db: FakeDb) => eraseClientData("cA", asDb(db)), (db: FakeDb) => eraseSubject("cA", "L-cA", asDb(db))]) {
    const db = freshDb();
    mod.failB = true;
    const antes = JSON.stringify(MODELS.map((m) => [m, db[m].rows]));
    await assert.rejects(run(db), (err: Error) => err.message.includes(MOD_B) && err.message.includes("falha de teste"));
    assert.ok(mod.calls.some((x) => x.module === MOD_A), "módulo A rodou antes");
    assert.equal(JSON.stringify(MODELS.map((m) => [m, db[m].rows])), antes);
  }
});

// 0.1d: exclusão pela chave do canal. Os módulos de teste da IG.4-d já estão registrados daqui em diante.

const SEM_LEAD = "+5562988880002";
const SEM_LEAD_DIGITS = SEM_LEAD.replace(/\D/g, "");

/** Telefone sem Lead nos dois clientes: 1 conversa, 2 mensagens e 1 CHAT no outbox em cada. */
function seedSemLead(db: FakeDb): void {
  for (const cid of ["cA", "cB"]) {
    db.chatConversation.rows.push({ id: `CVS-${cid}`, clientId: cid, leadId: null, phone: SEM_LEAD_DIGITS, notes: "", messages: [] });
    for (let i = 1; i <= 2; i++) db.chatMessage.rows.push({ id: `MS${i}-CVS-${cid}`, conversationId: `CVS-${cid}`, sender: "CONTACT", text: "oi", status: "RECEIVED" });
    db.whatsAppOutbox.rows.push({ id: `W-SL-${cid}`, clientId: cid, sourceType: "CHAT", recipient: SEM_LEAD_DIGITS, status: "PENDING" });
  }
}

test("0.1d caso 1: WhatsApp sem Lead apaga conversa, mensagens e outbox do telefone só no cliente", async () => {
  ensureModules();
  const db = freshDb();
  seedSemLead(db);
  const antesB = snapshotB(db);
  const leadsAntes = db.lead.rows.length;
  const c = await eraseSubjectByKey("cA", { channel: "whatsapp", key: "(62) 98888-0002" }, asDb(db));
  assert.equal(c.chats, 1);
  assert.equal(c.chatMessages, 2);
  assert.equal(c.outboxItems, 1);
  assert.equal(c.leads, 0);
  assert.equal(of(db, "chatConversation", (r) => r.id === "CVS-cA").length, 0);
  assert.equal(msgsOf(db, ["CVS-cA"]).length, 0);
  assert.equal(of(db, "whatsAppOutbox", (r) => r.id === "W-SL-cA").length, 0);
  assert.equal(snapshotB(db), antesB);
  assert.equal(db.lead.rows.length, leadsAntes);
  // Módulos recebem a chave do canal em dígitos
  const ours = mod.calls.filter((x) => x.fn === "eraseContact");
  assert.deepEqual(ours.map((x) => x.args[2]), [
    { channel: "whatsapp", key: "5562988880002" },
    { channel: "whatsapp", key: "5562988880002" },
  ]);
  assert.equal(c[MOD_A], 2);
  // Sem PII no retorno: só números
  assert.ok(Object.values(c).every((v) => typeof v === "number"));
});

test("0.1d caso 1b: sem Lead também apaga participante, caixa, recuperação, assinatura e checkout pelo telefone", async () => {
  ensureModules();
  const db = freshDb();
  db.launchParticipant.rows.push({ id: "PS-cA", launchId: "LA-cA", phone: SEM_LEAD, name: "Bia", crmLeadId: null });
  db.launchInboxMessage.rows.push({ id: "IS-cA", launchId: "LA-cA", participantPhone: SEM_LEAD_DIGITS, messageText: "oi" });
  db.recoveryItem.rows.push({ id: "RS-cA", clientId: "cA", customerEmail: null, customerPhone: SEM_LEAD_DIGITS });
  db.subscriptionItem.rows.push({ id: "SS-cA", clientId: "cA", leadId: null, customerEmail: null, customerPhone: SEM_LEAD });
  db.clientPixel.rows.push({ id: "PX-cA", clientId: "cA", pixelKey: "pk-a" });
  db.checkoutIntent.rows.push({ id: "CI-cA", pixelKey: "pk-a", leadEmail: null, leadPhone: SEM_LEAD_DIGITS, capiIdx: null });
  const c = await eraseSubjectByKey("cA", { channel: "whatsapp", key: SEM_LEAD }, asDb(db));
  assert.equal(c.launchParticipants, 1);
  assert.equal(c.launchInbox, 1);
  assert.equal(c.recoveryItems, 1);
  assert.equal(c.subscriptions, 1);
  assert.equal(c.checkoutIntents, 1);
  const p = db.launchParticipant.rows.find((r) => r.id === "PS-cA")!;
  assert.equal(p.name, "[removido]");
  assert.ok(!String(p.phone).includes(SEM_LEAD_DIGITS.slice(2)));
  for (const [m, id] of [["launchInboxMessage", "IS-cA"], ["recoveryItem", "RS-cA"], ["subscriptionItem", "SS-cA"], ["checkoutIntent", "CI-cA"]] as const) {
    assert.equal(of(db, m, (r) => r.id === id).length, 0, m);
  }
});

test("0.1d caso 1c: número estrangeiro de 10 dígitos não pega o celular BR de DDD igual", async () => {
  ensureModules();
  const db = freshDb();
  // (49) 98912-3456 é de outra pessoa; '+49 89 123456' é um fixo alemão
  db.lead.rows.push({ id: "L-BR-cA", clientId: "cA", email: null, secondaryEmails: [], phone: "+5549989123456" });
  db.chatConversation.rows.push({ id: "CV-BR-cA", clientId: "cA", leadId: null, phone: "554989123456", notes: "", messages: [] });
  db.whatsAppOutbox.rows.push({ id: "W-BR-cA", clientId: "cA", sourceType: "CHAT", recipient: "49989123456", status: "PENDING" });
  db.recoveryItem.rows.push({ id: "R-BR-cA", clientId: "cA", customerEmail: null, customerPhone: "+5549989123456" });
  db.chatConversation.rows.push({ id: "CV-DE-cA", clientId: "cA", leadId: null, phone: "4989123456", notes: "", messages: [] });
  db.chatConversation.rows.push({ id: "CV-US-cA", clientId: "cA", leadId: null, phone: "+15551234567", notes: "", messages: [] });
  db.chatConversation.rows.push({ id: "CV-BR15-cA", clientId: "cA", leadId: null, phone: "+5515551234567", notes: "", messages: [] });
  const c = await eraseSubjectByKey("cA", { channel: "whatsapp", key: "+49 89 123456" }, asDb(db));
  assert.equal(c.leads, 0);
  assert.equal(c.chats, 1);
  assert.equal(of(db, "chatConversation", (r) => r.id === "CV-DE-cA").length, 0);
  assert.equal(of(db, "lead", (r) => r.id === "L-BR-cA").length, 1);
  assert.equal(of(db, "chatConversation", (r) => r.id === "CV-BR-cA").length, 1);
  assert.equal(of(db, "whatsAppOutbox", (r) => r.id === "W-BR-cA").length, 1);
  assert.equal(of(db, "recoveryItem", (r) => r.id === "R-BR-cA").length, 1);
  const us = await eraseSubjectByKey("cA", { channel: "whatsapp", key: "+1 555 123 4567" }, asDb(db));
  assert.equal(us.chats, 1);
  assert.equal(of(db, "chatConversation", (r) => r.id === "CV-US-cA").length, 0);
  assert.equal(of(db, "chatConversation", (r) => r.id === "CV-BR15-cA").length, 1);
});

test("0.1d caso 1d: sem Lead, checkout do mesmo telefone em outro cliente fica", async () => {
  ensureModules();
  const db = freshDb();
  db.clientPixel.rows.push({ id: "PX-cA", clientId: "cA", pixelKey: "pk-a" });
  db.clientPixel.rows.push({ id: "PX-cB", clientId: "cB", pixelKey: "pk-b" });
  db.checkoutIntent.rows.push({ id: "CI-cA", pixelKey: "pk-a", leadEmail: null, leadPhone: SEM_LEAD_DIGITS, capiIdx: null });
  db.checkoutIntent.rows.push({ id: "CI-cB", pixelKey: "pk-b", leadEmail: null, leadPhone: SEM_LEAD_DIGITS, capiIdx: null });
  const c = await eraseSubjectByKey("cA", { channel: "whatsapp", key: SEM_LEAD }, asDb(db));
  assert.equal(c.checkoutIntents, 1);
  assert.equal(of(db, "checkoutIntent", (r) => r.id === "CI-cA").length, 0);
  assert.equal(of(db, "checkoutIntent", (r) => r.id === "CI-cB").length, 1);
});

test("0.1d caso 2: WhatsApp com Lead dá o mesmo resultado que eraseSubject", async () => {
  ensureModules();
  const a = freshDb();
  const porLead = await eraseSubject("cA", "L-cA", asDb(a));
  const fotoA = JSON.stringify(MODELS.map((m) => [m, a[m].rows]));
  const callsA = mod.calls.map((x) => x.args[2]);
  const b = freshDb();
  const porChave = await eraseSubjectByKey("cA", { channel: "whatsapp", key: "64 99999-0001" }, asDb(b));
  assert.deepEqual(porChave, porLead);
  assert.equal(JSON.stringify(MODELS.map((m) => [m, b[m].rows])), fotoA);
  assert.deepEqual(mod.calls.map((x) => x.args[2]), callsA);
});

test("0.1d caso 2b: dois Leads com o mesmo telefone saem os dois e as contagens somam", async () => {
  ensureModules();
  const db = freshDb();
  db.lead.rows.push({ id: "L3-cA", clientId: "cA", email: "ana2@ex.com", secondaryEmails: [], phone: PHONE });
  db.order.rows.push({ id: "O3-cA", clientId: "cA", leadId: "L3-cA", leadEmail: "ana2@ex.com", capiIdxMatched: null });
  const c = await eraseSubjectByKey("cA", { channel: "whatsapp", key: PHONE }, asDb(db));
  assert.equal(c.leads, 2);
  assert.equal(c.orders, 2);
  assert.equal(of(db, "lead", (r) => r.clientId === "cA" && r.phone === PHONE).length, 0);
  assert.equal(of(db, "lead", (r) => r.id === "L-cB").length, 1);
});

test("0.1d caso 3: Instagram passa IGSID e @usuario normalizado para eraseContact", async () => {
  ensureModules();
  const db = freshDb();
  const antes = JSON.stringify(MODELS.map((m) => [m, db[m].rows]));
  const c = await eraseSubjectByKey("cA", { channel: "instagram", key: " 17841400000000000 " }, asDb(db));
  assert.deepEqual(c, { aiSuggestions: 0, [MOD_A]: 2, [`${MOD_B}.contatos`]: 1 });
  await eraseSubjectByKey("cA", { channel: "instagram", key: " @Fulano.Da_Silva " }, asDb(db));
  const ours = mod.calls.filter((x) => x.fn === "eraseContact");
  assert.deepEqual(ours.map((x) => [x.module, x.args[1], x.args[2]]), [
    [MOD_A, "cA", { channel: "instagram", key: "17841400000000000" }],
    [MOD_B, "cA", { channel: "instagram", key: "17841400000000000" }],
    [MOD_A, "cA", { channel: "instagram", key: "@fulano.da_silva" }],
    [MOD_B, "cA", { channel: "instagram", key: "@fulano.da_silva" }],
  ]);
  assert.equal(JSON.stringify(MODELS.map((m) => [m, db[m].rows])), antes);
});

test("0.1d caso 4: chave inválida dá erro de validação e não apaga nada", async () => {
  ensureModules();
  const db = freshDb();
  seedSemLead(db);
  const antes = JSON.stringify(MODELS.map((m) => [m, db[m].rows]));
  const ruins = [
    { channel: "whatsapp", key: "999990001" },
    { channel: "whatsapp", key: "" },
    { channel: "instagram", key: "1784140000000000a" },
    { channel: "instagram", key: "0" },
    { channel: "instagram", key: "1".repeat(21) },
    { channel: "instagram", key: "fulano" },
    { channel: "instagram", key: "@" },
    { channel: "instagram", key: "@ful ano!" },
    { channel: "email", key: "ana@ex.com" },
  ];
  for (const ref of ruins) {
    await assert.rejects(
      eraseSubjectByKey("cA", ref as Parameters<typeof eraseSubjectByKey>[1], asDb(db)),
      (err: Error) => err.name === "SubjectKeyError",
      JSON.stringify(ref),
    );
  }
  assert.equal(JSON.stringify(MODELS.map((m) => [m, db[m].rows])), antes);
  assert.equal(mod.calls.length, 0);
});

// 0.29-s: cada pedido atendido grava uma linha em privacy_requests, na mesma transação.

const pedidos = (db: FakeDb) => db.privacyRequest.rows;
const SEM_PII = ["ana@ex.com", PHONE_DIGITS, PHONE_SEM_55, "17841400000000000", "@fulano"];

function semPii(r: Row): void {
  const txt = JSON.stringify(r).toLowerCase();
  for (const x of SEM_PII) assert.ok(!txt.includes(x.toLowerCase()), `dado pessoal na linha: ${x}`);
}

function confere(r: Row, kind: string, subjectRef: string | null): void {
  assert.equal(r.kind, kind);
  assert.equal(r.organizationId, "org-cA");
  assert.equal(r.clientId, "cA");
  assert.equal(r.subjectRef, subjectRef);
  assert.equal(r.status, "concluido");
  assert.equal(r.requestedByUserId, null);
  assert.equal((r.dueAt as Date).getTime() - (r.requestedAt as Date).getTime(), 15 * 86_400_000);
  assert.ok(Object.values(r.result as Row).every((v) => typeof v === "number"));
  semPii(r);
}

test("0.29-s: eraseSubject grava apagar_titular com o leadId e as contagens devolvidas", async () => {
  const db = freshDb();
  const c = await eraseSubject("cA", "L-cA", asDb(db));
  assert.equal(pedidos(db).length, 1);
  confere(pedidos(db)[0], "apagar_titular", "L-cA");
  assert.deepEqual(pedidos(db)[0].result, c);
});

test("0.29-s: eraseSubjectByKey grava apagar_titular com o primeiro leadId ou nulo", async () => {
  const db = freshDb();
  await eraseSubjectByKey("cA", { channel: "whatsapp", key: PHONE }, asDb(db));
  seedSemLead(db);
  await eraseSubjectByKey("cA", { channel: "whatsapp", key: SEM_LEAD }, asDb(db));
  await eraseSubjectByKey("cA", { channel: "instagram", key: "17841400000000000" }, asDb(db));
  await eraseSubjectByKey("cA", { channel: "instagram", key: "@fulano" }, asDb(db));
  const rs = pedidos(db);
  assert.equal(rs.length, 4);
  confere(rs[0], "apagar_titular", "L-cA");
  for (const r of rs.slice(1)) confere(r, "apagar_titular", null);
  assert.ok(!JSON.stringify(rs).includes(SEM_LEAD_DIGITS));
});

test("0.29-s: exportSubject grava exportar_titular com quantos itens em cada seção", async () => {
  const db = freshDb();
  const out = await exportSubject("cA", "L-cA", asDb(db));
  assert.ok(out);
  assert.equal(pedidos(db).length, 1);
  confere(pedidos(db)[0], "exportar_titular", "L-cA");
  assert.deepEqual(pedidos(db)[0].result, {
    pedidos: 1, recuperacao: 1, assinaturas: 1, conversasWhatsApp: 2, mensagens: 4,
    participacoesEmLancamentos: 1, leadsDeAnuncio: 1, conversoesEnviadas: 1, sugestoesDeIa: 0,
  });
});

test("0.29-s: eraseClientData grava apagar_cliente sem subjectRef", async () => {
  const db = freshDb();
  const c = await eraseClientData("cA", asDb(db));
  assert.equal(pedidos(db).length, 1);
  confere(pedidos(db)[0], "apagar_cliente", null);
  assert.deepEqual(pedidos(db)[0].result, c);
});

test("0.29-s: quem pediu entra quando passado", async () => {
  const db = freshDb();
  await eraseSubject("cA", "L-cA", asDb(db), { requestedByUserId: "U1" });
  assert.equal(pedidos(db)[0].requestedByUserId, "U1");
});

test("0.29-s: titular não achado e chave inválida não gravam", async () => {
  const db = freshDb();
  assert.equal(await eraseSubject("cA", "L-cB", asDb(db)), null);
  assert.equal(await exportSubject("cA", "L-cB", asDb(db)), null);
  await assert.rejects(eraseSubjectByKey("cA", { channel: "whatsapp", key: "123" }, asDb(db)));
  assert.equal(pedidos(db).length, 0);
});

test("0.29-s: erro ao gravar o pedido desfaz a exclusão", async () => {
  const runs = [
    (db: FakeDb) => eraseSubject("cA", "L-cA", asDb(db)),
    (db: FakeDb) => eraseSubjectByKey("cA", { channel: "whatsapp", key: PHONE }, asDb(db)),
    (db: FakeDb) => eraseClientData("cA", asDb(db)),
  ];
  for (const run of runs) {
    const db = freshDb();
    db.privacyRequest.create = async () => {
      throw new Error("falha ao gravar");
    };
    const antes = JSON.stringify(MODELS.map((m) => [m, db[m].rows]));
    await assert.rejects(run(db), /falha ao gravar/);
    assert.equal(JSON.stringify(MODELS.map((m) => [m, db[m].rows])), antes);
  }
});

test("2.1c: notas internas saem antes da conversa no apagamento do titular e do cliente; o outro cliente fica", async () => {
  const db = seed();
  const c = await eraseSubject("cA", "L-cA", asDb(db));
  assert.ok(c);
  assert.equal(c!.chatNotes, 1);
  assert.deepEqual(of(db, "chatConversationNote", (r) => r.clientId === "cA").map((r) => r.id), ["NT3-cA"], "nota de outro contato foi apagada");
  const db2 = seed();
  const porTelefone = await eraseSubjectByKey("cA", { channel: "whatsapp", key: PHONE }, asDb(db2));
  assert.equal(porTelefone.chatNotes, 1);
  const db3 = seed();
  const antesB = snapshotB(db3);
  const cc = await eraseClientData("cA", asDb(db3));
  assert.equal(cc.chatNotes, 2);
  assert.equal(of(db3, "chatConversationNote", (r) => r.clientId === "cA").length, 0);
  assert.equal(snapshotB(db3), antesB, "cliente B mudou");
});

// ---------------------------------------------------------------------------
// 6.5/1 (R6/R7 da rev2): retentativa limitada da exclusão inteira só nos conflitos identificados.
// ---------------------------------------------------------------------------
test("rev3: conflitoDeExclusao só aceita a lista fechada por código estruturado e percorre a cadeia cause", async () => {
  const { conflitoDeExclusao, ConflitoExclusao } = await import("./privacy.service.js");
  const erro = (o: Record<string, unknown>, msg = "x") => Object.assign(new Error(msg), o);
  const fkSug = "ai_suggestions_lead_id_client_id_fkey";
  // Permitidos.
  assert.equal(conflitoDeExclusao(erro({ code: "P2034" })), "P2034");
  assert.equal(conflitoDeExclusao(erro({ code: "P2010", meta: { code: "40P01", message: "deadlock detected" } })), "40P01");
  assert.equal(conflitoDeExclusao(erro({ code: "P2010", meta: { code: "40001" } })), "40001");
  assert.equal(conflitoDeExclusao(erro({ code: "40P01" })), "40P01", "erro do driver: SQLSTATE no code");
  assert.equal(conflitoDeExclusao(erro({ code: "P2003", meta: { field_name: `${fkSug} (index)` } })), "23503");
  assert.equal(conflitoDeExclusao(erro({ code: "P2003", meta: { constraint: "ai_suggestions_channel_contact_id_client_id_fkey" } })), "23503");
  assert.equal(conflitoDeExclusao(erro({ code: "P2010", meta: { code: "23503", message: `update or delete on table "leads" violates foreign key constraint "${fkSug}" on table "ai_suggestions"` } })), "23503");
  assert.equal(conflitoDeExclusao(erro({ code: "23503", constraint: fkSug })), "23503");
  assert.equal(conflitoDeExclusao(new ConflitoExclusao("lead_sumiu")), "lead_sumiu");
  assert.equal(conflitoDeExclusao(erro({ name: "PrismaClientUnknownRequestError" }, 'ConnectorError(PostgresError { code: "40P01", message: "deadlock detected" })')), "40P01");
  // Encapsulado (runModuleErase usa `cause`), inclusive em dois níveis.
  assert.equal(conflitoDeExclusao(new Error("módulo falhou", { cause: erro({ code: "P2034" }) })), "P2034");
  assert.equal(conflitoDeExclusao(new Error("a", { cause: new Error("b", { cause: erro({ code: "P2010", meta: { code: "40P01" } }) }) })), "40P01");
  // Não permitidos: o código estruturado decide, mesmo com o texto de conflito na mensagem ou nos dados.
  assert.equal(conflitoDeExclusao(erro({ code: "P2002" }, "invalid id 40001")), null);
  assert.equal(conflitoDeExclusao(erro({ code: "P2002", meta: { target: ["40P01"] } }, "deadlock detected 40P01 23503 ai_suggestions")), null);
  assert.equal(conflitoDeExclusao(erro({ code: "P2003", meta: { field_name: "orders_lead_id_fkey (index)" } }, `cita ${fkSug}`)), null);
  assert.equal(conflitoDeExclusao(erro({ code: "P2003", meta: { field_name: `x ${fkSug}` } })), null, "nome exato da restrição");
  assert.equal(conflitoDeExclusao(erro({ code: "P2010", meta: { code: "23503", message: 'violates foreign key constraint "orders_lead_id_fkey" ai_suggestions' } })), null);
  assert.equal(conflitoDeExclusao(erro({ code: "P2010", meta: { code: "42P01", message: "deadlock detected 40P01" } })), null);
  assert.equal(conflitoDeExclusao(new Error("módulo falhou", { cause: erro({ code: "P2002" }, "40P01 deadlock detected") })), null);
  // Sem código: nem a mensagem nem a causa sem código bastam.
  assert.equal(conflitoDeExclusao(new Error("deadlock detected 40P01")), null);
  assert.equal(conflitoDeExclusao(erro({ name: "PrismaClientUnknownRequestError" }, "erro 40P01 qualquer")), null);
  assert.equal(conflitoDeExclusao(erro({ code: "P2025" })), null);
  assert.equal(conflitoDeExclusao(null), null);
});

test("rev2: comRetentativa refaz até 3 vezes, só no conflito, e loga código e tentativa sem dado pessoal", async (t) => {
  const { comRetentativa, ConflitoExclusao } = await import("./privacy.service.js");
  const { logger } = await import("../../utils/logger.js");
  const avisos: unknown[] = [];
  t.mock.method(logger, "warn", (o: unknown) => { avisos.push(o); });
  t.mock.method(logger, "error", (o: unknown) => { avisos.push(o); });
  const esperas: number[] = [];
  const esperar = async (ms: number) => { esperas.push(ms); };
  let n = 0;
  assert.equal(await comRetentativa("apagar_titular", "cli-1", async () => {
    if (++n < 3) throw Object.assign(new Error("deadlock detected"), { code: "P2010", meta: { code: "40P01" } });
    return "ok";
  }, { esperar }), "ok");
  assert.equal(n, 3);
  assert.equal(esperas.length, 2);
  assert.ok(esperas.every((ms) => ms >= 25 && ms < 100));
  assert.deepEqual(avisos.map((a) => { const { lgpd, op, codigo, tentativa, clientId } = a as Record<string, unknown>; return [lgpd, op, codigo, tentativa, clientId]; }),
    [["exclusao_retentativa", "apagar_titular", "40P01", 1, "cli-1"], ["exclusao_retentativa", "apagar_titular", "40P01", 2, "cli-1"]]);
  for (const a of avisos) assert.deepEqual(Object.keys(a as object).sort(), ["clientId", "codigo", "lgpd", "op", "tentativa"]);
  // Esgotou: sobe o erro original depois da 3ª.
  n = 0; avisos.length = 0;
  await assert.rejects(comRetentativa("apagar_cliente", "cli-1", async () => { n++; throw new ConflitoExclusao("lead_sumiu"); }, { esperar }), ConflitoExclusao);
  assert.equal(n, 3);
  assert.equal((avisos.at(-1) as Record<string, unknown>).lgpd, "exclusao_conflito");
  // Erro que não é conflito: uma tentativa só.
  n = 0;
  await assert.rejects(comRetentativa("apagar_cliente", "cli-1", async () => { n++; throw Object.assign(new Error("x"), { code: "P2003", meta: { field_name: "orders_fkey" } }); }, { esperar }));
  assert.equal(n, 1);
});

test("rev3: conflito encapsulado pelo módulo refaz a transação real inteira (titular e offboarding), sem efeito dobrado", async () => {
  ensureModules();
  const { logger } = await import("../../utils/logger.js");
  const warn = logger.warn;
  const avisos: Array<Record<string, unknown>> = [];
  (logger as { warn: unknown }).warn = (o: Record<string, unknown>) => { avisos.push(o); };
  try {
    const db = freshDb();
    // O runModuleErase embrulha: Error("LGPD: privacy do módulo ... falhou", { cause: P2034 }).
    mod.erros = [Object.assign(new Error("Transaction failed due to a write conflict or a deadlock. Please retry your transaction"), { code: "P2034" })];
    const s = await eraseSubject("cA", "L-cA", asDb(db));
    assert.equal(mod.transacoes, 2, "refez a transação");
    assert.equal(s!.leads, 1);
    assert.equal(s!.orders, 1, "contagens da tentativa que valeu, sem somar a desfeita");
    assert.equal(db.lead.rows.filter((r) => r.id === "L-cA").length, 0);
    assert.equal(db.privacyRequest.rows.filter((r) => r.clientId === "cA").length, 1, "um registro do pedido, não dois");
    assert.deepEqual(avisos.map((a) => [a.lgpd, a.op, a.codigo, a.tentativa]), [["exclusao_retentativa", "apagar_titular", "P2034", 1]]);

    const db2 = freshDb();
    avisos.length = 0;
    mod.erros = [Object.assign(new Error("raw"), { code: "P2010", meta: { code: "40P01", message: "deadlock detected" } })];
    const c = await eraseClientData("cA", asDb(db2));
    assert.equal(mod.transacoes, 2);
    assert.equal(c.leads, 2);
    assert.equal(db2.privacyRequest.rows.filter((r) => r.clientId === "cA").length, 1);
    assert.deepEqual(avisos.map((a) => [a.op, a.codigo]), [["apagar_cliente", "40P01"]]);
  } finally {
    (logger as { warn: unknown }).warn = warn;
  }
});

test("rev3: erro fora da lista com texto de conflito na mensagem não refaz (função real) e desfaz tudo", async () => {
  ensureModules();
  const db = freshDb();
  const antes = JSON.stringify(MODELS.map((m) => [m, db[m].rows]), (_k, v) => (typeof v === "bigint" ? String(v) : v));
  mod.erros = [Object.assign(new Error("deadlock detected 40P01 40001 23503 ai_suggestions_lead_id_client_id_fkey"), { code: "P2002", meta: { target: ["40P01"] } })];
  await assert.rejects(eraseSubject("cA", "L-cA", asDb(db)), (e: Error) => (e.cause as { code?: string })?.code === "P2002");
  assert.equal(mod.transacoes, 1, "uma tentativa só");
  assert.equal(JSON.stringify(MODELS.map((m) => [m, db[m].rows]), (_k, v) => (typeof v === "bigint" ? String(v) : v)), antes, "desfez tudo");
});
