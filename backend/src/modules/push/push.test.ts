/**
 * Web Push: validação, público dos eventos, envio (410/falhas), deduplicação. Sem banco e sem rede.
 *   cd backend && node --import tsx --test src/modules/push/push.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { UserRole } = await import("@prisma/client");
const v = await import("./push.validation.js");
const svc = await import("./push.service.js");
const { vapidSubject } = await import("./push.vapid.js");
type PushDeps = import("./push.service.js").PushDeps;
type SubRow = import("./push.service.js").SubRow;

const P256 = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url");
const AUTH = Buffer.alloc(16, 3).toString("base64url");
const sub = (endpoint: string, keys: Record<string, unknown> = { p256dh: P256, auth: AUTH }) => ({ subscription: { endpoint, keys } });

// ---------------------------------------------------------------------------
// Inscrição
// ---------------------------------------------------------------------------

test("inscrição: aceita os serviços de push conhecidos", () => {
  for (const ep of [
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://web.push.apple.com/QH4abc",
    "https://api.push.apple.com/3/device/x",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYA",
  ]) {
    const r = v.parseSubscriptionBody({ ...sub(ep), deviceLabel: "  iPhone   da Ana " });
    assert.ok(r.ok, ep);
    if (r.ok) {
      assert.equal(r.value.p256dh, P256);
      assert.equal(r.value.deviceLabel, "iPhone da Ana");
    }
  }
});

test("inscrição: recusa http, host desconhecido, porta, credenciais e chaves erradas", () => {
  const bad = [
    sub("http://fcm.googleapis.com/fcm/send/x"),
    sub("https://evil.example.com/push"),
    sub("https://push.apple.com.evil.com/x"),
    sub("https://notify.windows.com/x"), // sufixo exige subdomínio
    sub("https://fcm.googleapis.com:8443/x"),
    sub("https://user:pw@fcm.googleapis.com/x"),
    sub("https://169.254.169.254/latest"),
    sub("https://fcm.googleapis.com/x", { p256dh: Buffer.alloc(65, 4).toString("base64url").replace(/^./, "A"), auth: AUTH }),
    sub("https://fcm.googleapis.com/x", { p256dh: P256, auth: Buffer.alloc(8).toString("base64url") }),
    sub("https://fcm.googleapis.com/x", { p256dh: "not base64!!", auth: AUTH }),
    { subscription: null },
    {},
    { ...sub("https://fcm.googleapis.com/x"), deviceLabel: 42 },
  ];
  for (const b of bad) assert.equal(v.parseSubscriptionBody(b).ok, false, JSON.stringify(b).slice(0, 80));
});

test("nome do aparelho pelo user-agent", () => {
  assert.equal(v.deviceLabelFromUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1"), "iPhone · Safari");
  assert.equal(v.deviceLabelFromUserAgent("Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36"), "Android · Chrome");
  assert.equal(v.deviceLabelFromUserAgent(""), null);
});

test("preferências: formato, eventos desconhecidos e padrão ligado", () => {
  const ok = v.parsePreferencesBody({ events: { lead_novo: false }, clientIds: ["c1", "c1", "c2"] });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.events.lead_novo, false);
    assert.equal(ok.value.events.metrica_ruim, true);
    assert.deepEqual(ok.value.clientIds, ["c1", "c2"]);
  }
  assert.equal(v.parsePreferencesBody({ events: { hackear: true } }).ok, false);
  assert.equal(v.parsePreferencesBody({ events: { lead_novo: "sim" } }).ok, false);
  assert.equal(v.parsePreferencesBody({ events: {}, clientIds: "c1" }).ok, false);
  assert.deepEqual(v.readEventPrefs(null), Object.fromEntries(v.PUSH_EVENTS.map((e) => [e, true])));
});

test("payload: url só interna ou https, textos cortados", () => {
  assert.equal(v.normalizePayload({ title: "a", body: "b", url: "//evil.com", tag: "t" }).url, "/");
  assert.equal(v.normalizePayload({ title: "a", body: "b", url: "javascript:alert(1)", tag: "t" }).url, "/");
  assert.equal(v.normalizePayload({ title: "a", body: "b", url: "https://gfb.com.br/x", tag: "t" }).url, "https://gfb.com.br/x");
  assert.equal(v.normalizePayload({ title: "a", body: "b", url: v.pushUrls.trafficLeads("c 1"), tag: "t" }).url, "/?cliente=c%201&aba=traffic&sub=leads");
  const p = v.normalizePayload({ title: "x".repeat(300), body: "y".repeat(1000), url: "/", tag: "", badge: 3.7 });
  assert.equal(p.title.length, 120);
  assert.equal(p.body.length, 400);
  assert.equal(p.tag, "growthos");
  assert.equal(p.badge, 3);
});

test("subject VAPID", () => {
  assert.equal(vapidSubject({ PUSH_VAPID_SUBJECT: "mailto:ops@gfb.com.br" }), "mailto:ops@gfb.com.br");
  assert.equal(vapidSubject({ FRONTEND_URL: "https://painel.exemplo.com/" }), "https://painel.exemplo.com");
  assert.equal(vapidSubject({ FRONTEND_URL: "http://localhost:3000" }), "https://cliente.gfbdigital.com.br");
});

// ---------------------------------------------------------------------------
// Público dos eventos
// ---------------------------------------------------------------------------

const M = (userId: string, role: (typeof UserRole)[keyof typeof UserRole], isActive = true) => ({ userId, role, isActive });
const MEMBERS = [
  M("owner", UserRole.OWNER),
  M("admin", UserRole.ADMIN),
  M("gestorA", UserRole.GESTOR), // acessa c1 com tráfego
  M("gestorB", UserRole.GESTOR), // acessa só c2
  M("cliente1", UserRole.CLIENT), // dono do c1 (tráfego, tarefas, relatórios)
  M("cliente2", UserRole.CLIENT), // dono do c2
  M("atendente1", UserRole.COLLABORATOR), // c1 só crm
  M("abaLeads", UserRole.CLIENT), // c1 só aba Leads do tráfego
  M("inativo", UserRole.OWNER, false),
];
const LINKS: Record<string, Record<string, string[]>> = {
  c1: { gestorA: ["traffic", "tasks"], cliente1: ["traffic", "tasks", "reports"], atendente1: ["crm"], abaLeads: ["traffic:leads"] },
  c2: { gestorB: ["traffic", "tasks"], cliente2: ["traffic", "tasks", "reports"] },
};
const resolve = (event: import("./push.validation.js").PushEvent, clientId: string | null, extra: Partial<import("./push.service.js").RecipientInput> = {}) =>
  svc.resolveRecipients({
    event, clientId, members: MEMBERS,
    clientModules: new Map(Object.entries(clientId ? LINKS[clientId] ?? {} : {})),
    prefs: new Map(), ...extra,
  }).sort();

test("lead_novo: agência irrestrita + quem tem a aba Leads do cliente; nunca outro cliente", () => {
  assert.deepEqual(resolve("lead_novo", "c1"), ["abaLeads", "admin", "cliente1", "gestorA", "owner"]);
  assert.deepEqual(resolve("lead_novo", "c2"), ["admin", "cliente2", "gestorB", "owner"]);
  assert.ok(!resolve("lead_novo", "c1").includes("cliente2"));
  assert.ok(!resolve("lead_novo", "c1").includes("atendente1")); // sem módulo de tráfego
});

test("alerta_conta e metrica_ruim: só a equipe da agência (cliente nunca recebe)", () => {
  for (const e of ["alerta_conta", "metrica_ruim"] as const) {
    assert.deepEqual(resolve(e, "c1"), ["admin", "gestorA", "owner"]);
    assert.deepEqual(resolve(e, "c2"), ["admin", "gestorB", "owner"]);
  }
});

test("tarefa_atribuida: só o responsável; usuário do cliente só em tarefa visível ao cliente", () => {
  assert.deepEqual(resolve("tarefa_atribuida", "c1", { onlyUserIds: ["gestorA"], excludeUserIds: ["owner"] }), ["gestorA"]);
  assert.deepEqual(resolve("tarefa_atribuida", "c1", { onlyUserIds: ["cliente1"], clientVisible: false }), []);
  assert.deepEqual(resolve("tarefa_atribuida", "c1", { onlyUserIds: ["cliente1"], clientVisible: true }), ["cliente1"]);
  // Quem fez a mudança nunca recebe
  assert.deepEqual(resolve("tarefa_atribuida", "c1", { onlyUserIds: ["gestorA"], excludeUserIds: ["gestorA"] }), []);
  // Tarefa interna (sem cliente): restrito não recebe, irrestrito sim
  assert.deepEqual(resolve("tarefa_atribuida", null, { onlyUserIds: ["gestorA"] }), []);
  assert.deepEqual(resolve("tarefa_atribuida", null, { onlyUserIds: ["admin"] }), ["admin"]);
});

test("aprovacao_pendente: só usuários CLIENT do próprio cliente com tarefas", () => {
  assert.deepEqual(resolve("aprovacao_pendente", "c1", { clientVisible: true }), ["cliente1"]);
  assert.deepEqual(resolve("aprovacao_pendente", "c2", { clientVisible: true }), ["cliente2"]);
});

test("relatorio_disponivel: usuários do cliente com o módulo de relatórios", () => {
  assert.deepEqual(resolve("relatorio_disponivel", "c1"), ["cliente1"]);
  assert.deepEqual(resolve("relatorio_disponivel", "c2"), ["cliente2"]);
});

test("preferências: evento desligado e lista de clientes", () => {
  const prefs = new Map<string, { events: unknown; clientIds: unknown }>([
    ["owner", { events: { lead_novo: false }, clientIds: null }],
    ["admin", { events: {}, clientIds: ["c2"] }],
  ]);
  assert.deepEqual(resolve("lead_novo", "c1", { prefs }), ["abaLeads", "cliente1", "gestorA"]);
  assert.deepEqual(resolve("lead_novo", "c2", { prefs }), ["admin", "cliente2", "gestorB"]);
});

test("eventos disponíveis por papel", () => {
  assert.deepEqual(svc.availableEvents(UserRole.OWNER), ["lead_novo", "alerta_conta", "metrica_ruim", "tarefa_atribuida"]);
  assert.deepEqual(svc.availableEvents(UserRole.GESTOR), ["lead_novo", "alerta_conta", "metrica_ruim", "tarefa_atribuida"]);
  assert.deepEqual(svc.availableEvents(UserRole.CLIENT), ["lead_novo", "tarefa_atribuida", "aprovacao_pendente", "relatorio_disponivel"]);
  assert.deepEqual(svc.availableEvents(UserRole.COLLABORATOR), ["lead_novo", "tarefa_atribuida", "relatorio_disponivel"]);
});

// ---------------------------------------------------------------------------
// Envio e deduplicação (dependências falsas)
// ---------------------------------------------------------------------------

function fakeDeps(subs: SubRow[], statuses: Record<string, number>) {
  const state = { subs: subs.map((s) => ({ ...s })), sent: [] as string[], success: [] as string[], dedupe: new Map<string, number>() };
  const d: PushDeps = {
    transport: async (s) => {
      state.sent.push(s.id);
      return { statusCode: statuses[s.id] ?? 201 };
    },
    subsForUsers: async (ids) => state.subs.filter((s) => ids.includes(s.userId)),
    markSuccess: async (id) => void state.success.push(id),
    markFailure: async (id) => {
      const s = state.subs.find((x) => x.id === id)!;
      s.failures++;
      return s.failures;
    },
    remove: async (id) => void (state.subs = state.subs.filter((s) => s.id !== id)),
    members: async (org) => (org === "o1" ? MEMBERS : []),
    clientOrg: async (c) => (c === "c1" || c === "c2" ? "o1" : c === "cx" ? "o2" : null),
    clientModules: async (c, ids) => new Map(Object.entries(LINKS[c] ?? {}).filter(([u]) => ids.includes(u))),
    prefs: async () => new Map(),
    takeDedupe: async (key, windowMs, now) => {
      const t = state.dedupe.get(key);
      if (t != null && now.getTime() - t < windowMs) return false;
      state.dedupe.set(key, now.getTime());
      return true;
    },
    now: () => new Date("2026-11-22T12:00:00Z"),
  };
  return { d, state };
}
const S = (id: string, userId: string, failures = 0): SubRow => ({ id, userId, endpoint: `https://fcm.googleapis.com/${id}`, p256dh: P256, auth: AUTH, failures });
const PAYLOAD = { title: "t", body: "b", url: "/", tag: "x" };

test("envio: 410/404 apagam a inscrição, sucesso marca, outros erros contam falha", async () => {
  svc.setPushDepsForTests({ transport: async () => ({ statusCode: 201 }) });
  try {
    const { d, state } = fakeDeps([S("ok", "u"), S("gone", "u"), S("nf", "u"), S("err", "u")], { gone: 410, nf: 404, err: 500 });
    const r = await svc.sendToSubscriptions(state.subs, PAYLOAD, {}, d);
    assert.deepEqual(r, { sent: 1, failed: 3, removed: 2 });
    assert.deepEqual(state.subs.map((s) => s.id).sort(), ["err", "ok"]);
    assert.deepEqual(state.success, ["ok"]);
    assert.equal(state.subs.find((s) => s.id === "err")!.failures, 1);
  } finally {
    svc.setPushDepsForTests(null);
  }
});

test("envio: na 5ª falha seguida a inscrição é apagada", async () => {
  svc.setPushDepsForTests({ transport: async () => ({ statusCode: 201 }) });
  try {
    const { d, state } = fakeDeps([S("err", "u", svc.MAX_FAILURES - 1)], { err: 503 });
    const r = await svc.sendToSubscriptions(state.subs, PAYLOAD, {}, d);
    assert.equal(r.removed, 1);
    assert.equal(state.subs.length, 0);
  } finally {
    svc.setPushDepsForTests(null);
  }
});

test("envio: transporte que lança não derruba o lote nem o chamador", async () => {
  svc.setPushDepsForTests({ transport: async () => ({ statusCode: 201 }) });
  try {
    const { d, state } = fakeDeps([S("a", "u"), S("b", "u")], {});
    d.transport = async (s) => {
      if (s.id === "a") throw new Error("boom");
      return { statusCode: 201 };
    };
    const r = await svc.sendToSubscriptions(state.subs, PAYLOAD, {}, d);
    assert.deepEqual(r, { sent: 1, failed: 1, removed: 0 });
  } finally {
    svc.setPushDepsForTests(null);
  }
});

test("V6-6: conferência do chamador colada no envio; retenção confirmada durante a consulta das inscrições não manda nada", async () => {
  svc.setPushDepsForTests({ transport: async () => ({ statusCode: 201 }) });
  try {
    const { d, state } = fakeDeps([S("so", "owner"), S("sg", "gestorA")], {});
    let owned = true;
    const subs = d.subsForUsers;
    d.subsForUsers = async (ids) => {
      const r = await subs(ids);
      owned = false; // o roteamento retém o lead enquanto lemos as inscrições
      return r;
    };
    let checks = 0;
    const authorize = async () => (checks++, owned);
    const r = await svc.notifyEvent("lead_novo", { clientId: "c1", payload: { ...PAYLOAD, body: "Nome do Lead" }, opts: { authorize } }, d);
    assert.deepEqual(state.sent, [], "nenhuma cópia com o nome do lead");
    assert.equal(r.sent, 0);
    assert.ok(checks >= 1);

    // Recusa no meio do lote: o que vem depois não sai
    const f = fakeDeps([S("a", "u"), S("b", "u")], {});
    let left = 1;
    const r2 = await svc.sendToSubscriptions(f.state.subs, PAYLOAD, { authorize: async () => left-- > 0 }, f.d);
    assert.equal(r2.sent, 1);
    assert.deepEqual(f.state.sent, ["a"]);
  } finally {
    svc.setPushDepsForTests(null);
  }
});

test("V6-6: o transporte real confere depois das chaves e antes do envio", async () => {
  const vapid = await import("./push.vapid.js");
  vapid.setVapidKeysForTests({ publicKey: "p", privateKey: "k", subject: "mailto:x@example.com" });
  try {
    const r = await svc.webPushTransport(S("x", "u"), "{}", { ttl: 60, urgency: "high", authorize: async () => false });
    assert.equal(r.revoked, true);
  } finally {
    vapid.setVapidKeysForTests(null);
  }
});

test("notifyEvent: público certo, dedupe na janela e cliente de outra organização", async () => {
  svc.setPushDepsForTests({ transport: async () => ({ statusCode: 201 }) });
  try {
    const { d, state } = fakeDeps([S("so", "owner"), S("sc1", "cliente1"), S("sc2", "cliente2"), S("sg", "gestorA")], {});
    const dedupe = { key: "alerta_conta:token:c1", windowMs: 86400_000 };
    const r1 = await svc.notifyEvent("alerta_conta", { clientId: "c1", payload: PAYLOAD, dedupe }, d);
    assert.equal(r1.recipients, 3); // owner, admin, gestorA
    assert.deepEqual(state.sent.sort(), ["sg", "so"]); // admin sem aparelho; cliente1 nunca
    const r2 = await svc.notifyEvent("alerta_conta", { clientId: "c1", payload: PAYLOAD, dedupe }, d);
    assert.equal(r2.deduped, true);
    assert.equal(state.sent.length, 2);
    const r3 = await svc.notifyEvent("lead_novo", { clientId: "cx", organizationId: "o1", payload: PAYLOAD }, d);
    assert.equal(r3.recipients, 0);
    const r4 = await svc.notifyEvent("lead_novo", { clientId: "c2", payload: PAYLOAD }, d);
    assert.equal(r4.recipients, 4);
    assert.ok(state.sent.includes("sc2") && !state.sent.includes("sc1"));
  } finally {
    svc.setPushDepsForTests(null);
  }
});

test("PUSH_DISABLED=1 e NODE_ENV=test sem transporte falso não enviam", async () => {
  const { d, state } = fakeDeps([S("so", "owner")], {});
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  try {
    assert.equal(svc.pushDisabled(), true);
    const r = await svc.notifyEvent("lead_novo", { clientId: "c1", payload: PAYLOAD }, d);
    assert.equal(r.sent, 0);
    assert.equal(state.sent.length, 0);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
  process.env.PUSH_DISABLED = "1";
  svc.setPushDepsForTests({ transport: async () => ({ statusCode: 201 }) });
  try {
    assert.equal(svc.pushDisabled(), true);
  } finally {
    delete process.env.PUSH_DISABLED;
    svc.setPushDepsForTests(null);
  }
});

test("notifyEvent: falha total devolve a janela só com PUSH_DEDUPE_RELEASE_ON_FAIL=1", async () => {
  svc.setPushDepsForTests({ transport: async () => ({ statusCode: 500 }) });
  const run = async (flag: boolean, ok = false) => {
    if (flag) process.env.PUSH_DEDUPE_RELEASE_ON_FAIL = "1"; else delete process.env.PUSH_DEDUPE_RELEASE_ON_FAIL;
    const { d, state } = fakeDeps([S("so", "owner")], { so: ok ? 201 : 500 });
    d.releaseDedupe = async (key, at) => { if (state.dedupe.get(key) === at.getTime()) state.dedupe.delete(key); };
    const dedupe = { key: "alerta_conta:x:c1", windowMs: 86400_000 };
    await svc.notifyEvent("alerta_conta", { clientId: "c1", payload: PAYLOAD, dedupe }, d);
    return svc.notifyEvent("alerta_conta", { clientId: "c1", payload: PAYLOAD, dedupe }, d);
  };
  try {
    assert.equal((await run(true)).deduped, false);
    assert.equal((await run(false)).deduped, true);
    assert.equal((await run(true, true)).deduped, true); // houve envio: janela gasta
  } finally {
    delete process.env.PUSH_DEDUPE_RELEASE_ON_FAIL;
    svc.setPushDepsForTests(null);
  }
});
