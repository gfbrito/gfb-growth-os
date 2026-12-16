/**
 * 3.5: push "mensagem recebida" ao responsável. Sem banco e sem rede.
 *   cd backend && NODE_ENV=test node --import tsx --test src/modules/push/push.mensagem.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { UserRole } = await import("@prisma/client");
const svc = await import("./push.service.js");
const m = await import("./push.mensagem.js");
type PushDeps = import("./push.service.js").PushDeps;
type NotifyEventInput = import("./push.service.js").NotifyEventInput;

const CHAVE = "PUSH_MENSAGEM_RECEBIDA_ENABLED";
const antes = process.env[CHAVE];
afterEach(() => {
  if (antes === undefined) delete process.env[CHAVE];
  else process.env[CHAVE] = antes;
  svc.setPushDepsForTests(null);
});

const C = { conversationId: "conv1", clientId: "c1", organizationId: "o1" };
const TELEFONE = "5511988887777";

/** Transporte falso: liga o envio em NODE_ENV=test e anota quem recebeu. */
function ligarTransporte() {
  const enviados: Array<{ userId: string; body: string }> = [];
  svc.setPushDepsForTests({
    transport: async (s, body) => {
      enviados.push({ userId: s.userId, body });
      return { statusCode: 201 };
    },
  });
  return enviados;
}

function fakeNotify() {
  const chamadas: NotifyEventInput[] = [];
  return {
    chamadas,
    notify: async (inp: NotifyEventInput) => {
      chamadas.push(inp);
      return { sent: 1, failed: 0, removed: 0, recipients: 1, deduped: false };
    },
  };
}

test("chave desligada: não lê a conversa nem envia", async () => {
  delete process.env[CHAVE];
  ligarTransporte();
  let leu = false;
  const n = fakeNotify();
  const r = await m.pushMensagemRecebida(C, { conversa: async () => { leu = true; return { assignedUserId: "u1", clientName: "X" }; }, notify: n.notify });
  assert.equal(r, "desligado");
  assert.equal(leu, false);
  assert.equal(n.chamadas.length, 0);
});

test("com responsável: push só para ele, com tag por conversa, agrupado e validade curta", async () => {
  process.env[CHAVE] = "1";
  ligarTransporte();
  const n = fakeNotify();
  await m.pushMensagemRecebida(C, { conversa: async () => ({ assignedUserId: "u1", clientName: "Loja Azul" }), notify: n.notify });
  assert.equal(n.chamadas.length, 1);
  const inp = n.chamadas[0];
  assert.deepEqual(inp.onlyUserIds, ["u1"]);
  assert.equal(inp.clientId, "c1");
  assert.equal(inp.organizationId, "o1");
  assert.equal(inp.payload.tag, "conversa-conv1");
  assert.equal(inp.payload.url, "/?cliente=c1&aba=whatsapp&conversa=conv1");
  assert.deepEqual(inp.dedupe, { key: "mensagem_recebida:conv1:u1", windowMs: m.JANELA_MS });
  assert.ok(inp.opts?.ttl && inp.opts.ttl >= 3600 && inp.opts.ttl <= 4 * 3600);
});

test("sem responsável: ninguém recebe (D38 provisória)", async () => {
  process.env[CHAVE] = "1";
  ligarTransporte();
  const n = fakeNotify();
  const r = await m.pushMensagemRecebida(C, { conversa: async () => ({ assignedUserId: null, clientName: "X" }), notify: n.notify });
  assert.equal(r, "sem_responsavel");
  assert.equal(n.chamadas.length, 0);
});

test("conversa sumiu ou é de outro cliente: nada sai", async () => {
  process.env[CHAVE] = "1";
  ligarTransporte();
  const n = fakeNotify();
  assert.equal(await m.pushMensagemRecebida(C, { conversa: async () => null, notify: n.notify }), "sem_conversa");
  assert.equal(n.chamadas.length, 0);
});

test("falha na leitura ou no envio nunca lança", async () => {
  process.env[CHAVE] = "1";
  ligarTransporte();
  await assert.doesNotReject(m.pushMensagemRecebida(C, { conversa: async () => { throw new Error("banco caiu"); }, notify: fakeNotify().notify }));
  await assert.doesNotReject(m.pushMensagemRecebida(C, {
    conversa: async () => ({ assignedUserId: "u1", clientName: "X" }),
    notify: async () => { throw new Error("rede"); },
  }));
  assert.doesNotThrow(() => m.dispararPushMensagem(C, { conversa: () => { throw new Error("síncrono"); }, notify: fakeNotify().notify }));
});

test("texto: sem texto da mensagem, telefone, nome do contato, emoji nem travessão", () => {
  const p = m.mensagemPushPayload(C, "Loja Azul");
  assert.equal(p.title, "Nova mensagem no WhatsApp");
  assert.equal(p.body, "Cliente: Loja Azul. Toque para abrir a conversa.");
  assert.equal(m.mensagemPushPayload(C, "  ").body, "Toque para abrir a conversa.");
  const tudo = `${p.title} ${p.body} ${m.mensagemPushPayload(C, null).body}`;
  assert.ok(!tudo.includes(TELEFONE));
  assert.ok(!/[–—]/.test(tudo));
  assert.ok(!/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u.test(tudo));
});

// ---------------------------------------------------------------------------
// Pelo notifyEvent de verdade (público, isolamento, preferências), com banco falso
// ---------------------------------------------------------------------------

type Membro = { userId: string; role: (typeof UserRole)[keyof typeof UserRole]; isActive: boolean };

function depsFalsas(o: { members: Membro[]; modules?: Record<string, string[]>; prefs?: Record<string, { events: unknown; clientIds: unknown }>; clientOrg?: string | null }) {
  const enviados: string[] = [];
  const dedupe = new Set<string>();
  const d: PushDeps = {
    transport: async (s) => { enviados.push(s.userId); return { statusCode: 201 }; },
    subsForUsers: async (ids) => ids.map((u) => ({ id: `s-${u}`, userId: u, endpoint: "https://fcm.googleapis.com/x", p256dh: "p", auth: "a", failures: 0 })),
    markSuccess: async () => undefined,
    markFailure: async () => 1,
    remove: async () => undefined,
    members: async () => o.members,
    clientOrg: async () => (o.clientOrg === undefined ? "o1" : o.clientOrg),
    clientModules: async (_c, ids) => new Map(ids.filter((u) => o.modules?.[u]).map((u) => [u, o.modules![u]])),
    prefs: async () => new Map(Object.entries(o.prefs ?? {})),
    takeDedupe: async (k) => (dedupe.has(k) ? false : (dedupe.add(k), true)),
    now: () => new Date("2026-12-16T12:00:00Z"),
  };
  return { d, enviados };
}

async function viaNotify(responsavel: string, o: Parameters<typeof depsFalsas>[0]) {
  process.env[CHAVE] = "1";
  const f = depsFalsas(o);
  svc.setPushDepsForTests({ transport: f.d.transport });
  const deps = { conversa: async () => ({ assignedUserId: responsavel, clientName: "Loja" }), notify: (inp: NotifyEventInput) => svc.notifyEvent("mensagem_recebida", inp, f.d) };
  const r1 = await m.pushMensagemRecebida(C, deps);
  return { f, r1, deps };
}

const EQUIPE: Membro[] = [
  { userId: "owner", role: UserRole.OWNER, isActive: true },
  { userId: "ana", role: UserRole.COLLABORATOR, isActive: true },
  { userId: "bia", role: UserRole.COLLABORATOR, isActive: true },
  { userId: "gestor", role: UserRole.GESTOR, isActive: true },
];

test("isolamento: só o responsável recebe, mesmo com outros que veem o cliente", async () => {
  const { f } = await viaNotify("ana", { members: EQUIPE, modules: { ana: ["whatsapp"], bia: ["whatsapp"], gestor: ["whatsapp"] } });
  assert.deepEqual(f.enviados, ["ana"]);
});

test("isolamento: responsável sem o módulo whatsapp no cliente não recebe", async () => {
  const { f } = await viaNotify("ana", { members: EQUIPE, modules: { ana: ["tasks"] } });
  assert.deepEqual(f.enviados, []);
});

test("isolamento: responsável fora da organização do cliente, ou inativo, não recebe", async () => {
  const fora = await viaNotify("estranho", { members: EQUIPE, modules: { estranho: ["whatsapp"] } });
  assert.deepEqual(fora.f.enviados, []);
  const inativo = await viaNotify("ana", { members: [{ userId: "ana", role: UserRole.COLLABORATOR, isActive: false }], modules: { ana: ["whatsapp"] } });
  assert.deepEqual(inativo.f.enviados, []);
  const outraOrg = await viaNotify("ana", { members: EQUIPE, modules: { ana: ["whatsapp"] }, clientOrg: "o2" });
  assert.deepEqual(outraOrg.f.enviados, []);
});

test("preferências: evento desligado ou cliente fora da lista não recebe", async () => {
  const off = await viaNotify("owner", { members: EQUIPE, prefs: { owner: { events: { mensagem_recebida: false }, clientIds: null } } });
  assert.deepEqual(off.f.enviados, []);
  const lista = await viaNotify("owner", { members: EQUIPE, prefs: { owner: { events: {}, clientIds: ["c9"] } } });
  assert.deepEqual(lista.f.enviados, []);
  const ok = await viaNotify("owner", { members: EQUIPE, prefs: { owner: { events: { lead_novo: false }, clientIds: ["c1"] } } });
  assert.deepEqual(ok.f.enviados, ["owner"]);
});

test("limite: segunda mensagem na janela da mesma conversa não gera outro push", async () => {
  const { f, deps } = await viaNotify("ana", { members: EQUIPE, modules: { ana: ["whatsapp"] } });
  const r2 = await m.pushMensagemRecebida(C, deps);
  assert.deepEqual(f.enviados, ["ana"]);
  assert.equal(typeof r2 === "object" && r2.deduped, true);
  // outra conversa do mesmo responsável sai
  await m.pushMensagemRecebida({ ...C, conversationId: "conv2" }, deps);
  assert.deepEqual(f.enviados, ["ana", "ana"]);
});

test("preferências: o evento só aparece na tela com a chave ligada", () => {
  delete process.env[CHAVE];
  assert.ok(!svc.availableEvents(UserRole.OWNER).includes("mensagem_recebida"));
  process.env[CHAVE] = "1";
  assert.ok(svc.availableEvents(UserRole.OWNER).includes("mensagem_recebida"));
  assert.ok(svc.availableEvents(UserRole.COLLABORATOR).includes("mensagem_recebida"));
});
