/**
 * 1.9/3: contador e chave da retenção da entrada do WhatsApp, sem banco.
 *   cd backend && node --import tsx --test src/modules/whatsapp/entradaRetencao.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const m = await import("./entradaRetencao.js");
const dr = await import("../ops/dataRetention.js");
const { FLAGS, OTHER_ENV } = await import("../../config/flags.js");

const NOW = new Date("2026-12-16T12:00:00.000Z");

beforeEach(() => {
  delete process.env.WHATSAPP_INBOUND_RETENTION_ENABLED;
});

function fakeRes() {
  const r = { code: 200, body: undefined as unknown };
  const res = {
    status(c: number) { r.code = c; return res; },
    json(b: unknown) { r.body = b; return res; },
  };
  return { r, res: res as any };
}

const L = (state: string, scope: string, last_error: string | null, n: number, sem_org = false) =>
  ({ state, scope, last_error, sem_org, n: BigInt(n) });

test("chave nova documentada e desligada por padrão", () => {
  assert.ok(OTHER_ENV.WHATSAPP_INBOUND_RETENTION_ENABLED);
  assert.ok(!("WHATSAPP_INBOUND_RETENTION_ENABLED" in FLAGS));
  assert.equal(m.entradaRetencaoLigada(), false);
  process.env.WHATSAPP_INBOUND_RETENTION_ENABLED = "true";
  assert.equal(m.entradaRetencaoLigada(), false);
  process.env.WHATSAPP_INBOUND_RETENTION_ENABLED = "1";
  assert.equal(m.entradaRetencaoLigada(), true);
});

test("corte de 14 dias", () => {
  assert.equal(m.corteRetencao(NOW).toISOString(), "2026-12-02T12:00:00.000Z");
});

test("motivo: last_error seguro passa; sem motivo vira sem_dono, mestre ou sem_motivo; texto estranho vira outro", () => {
  assert.equal(m.motivoIgnorado("CLIENT", "conta_divergente"), "conta_divergente");
  assert.equal(m.motivoIgnorado("UNKNOWN", null), "sem_dono");
  assert.equal(m.motivoIgnorado("MASTER", null), "mestre");
  assert.equal(m.motivoIgnorado("CLIENT", null), "sem_motivo");
  assert.equal(m.motivoIgnorado("CLIENT", "+55 11 99999-0000 disse oi"), "outro");
});

test("contador: entrou, feito, ignorado por motivo, adiado, sem dono, falhou e abertos", () => {
  const c = m.montarContador([
    L("feito", "CLIENT", null, 7),
    L("ignorado", "UNKNOWN", null, 3),
    L("ignorado", "CLIENT", "sem_dono", 2),
    L("ignorado", "CLIENT", "adiado:status", 4),
    L("ignorado", "CLIENT", "adiado:optout", 1),
    L("ignorado", "CLIENT", "adiado:echo", 5),
    L("ignorado", "MASTER", "mestre", 2),
    L("falhou", "CLIENT", "falha no processador (Error)", 1),
    L("recebido", "CLIENT", null, 6),
    L("processando", "CLIENT", null, 1),
  ], new Date(NOW.getTime() - 3600_000), NOW, false);
  assert.equal(c.entraram, 32);
  assert.equal(c.feitos, 7);
  assert.equal(c.falharam, 1);
  assert.equal(c.abertos, 7);
  assert.equal(c.semDono, 5);
  assert.deepEqual(c.adiados, { echo: 5, status: 4, optout: 1 });
  assert.deepEqual(c.ignoradosPorMotivo, { sem_dono: 5, mestre: 2 });
  assert.deepEqual(c.porEstado, { recebido: 6, processando: 1, feito: 7, ignorado: 17, falhou: 1 });
  assert.equal("semOrganizacao" in c, false);
  const g = m.montarContador([L("ignorado", "UNKNOWN", null, 3, true)], NOW, NOW, true);
  assert.equal(g.semOrganizacao, 3);
});

test("janela: padrão 24 h, de 1 a 336, o resto recusa", () => {
  assert.equal(m.lerJanelaHoras(undefined), 24);
  assert.equal(m.lerJanelaHoras("1"), 1);
  assert.equal(m.lerJanelaHoras("336"), 336);
  for (const v of ["0", "337", "-1", "2.5", "abc", ["1"]]) assert.equal(m.lerJanelaHoras(v), null);
});

test("rota: chave desligada responde 404 sem tocar no banco", async () => {
  const { r, res } = fakeRes();
  await m.getEntradaContador({ user: { role: "OWNER", organizationId: "org-a" }, query: {} } as any, res);
  assert.equal(r.code, 404);
});

test("rota: usuário restrito a clientes ou sem organização recebe 403; horas inválida 400", async () => {
  process.env.WHATSAPP_INBOUND_RETENTION_ENABLED = "1";
  const restrito = fakeRes();
  await m.getEntradaContador({ user: { role: "OWNER", organizationId: "org-a", restricted: true, access: { c1: {} } }, query: {} } as any, restrito.res);
  assert.equal(restrito.r.code, 403);
  const semOrg = fakeRes();
  await m.getEntradaContador({ user: { role: "OWNER" }, query: {} } as any, semOrg.res);
  assert.equal(semOrg.r.code, 403);
  const ruim = fakeRes();
  await m.getEntradaContador({ user: { role: "OWNER", organizationId: "org-a" }, query: { horas: "999" } } as any, ruim.res);
  assert.equal(ruim.r.code, 400);
});

test("limpeza diária: chave desligada não chama a retenção da entrada nem muda o resultado", async () => {
  let chamou = 0;
  const db = {
    launchWebhookDelivery: { count: async () => 0 },
    whatsAppOutbox: { count: async () => 0 },
    $executeRaw: async () => 0,
  };
  const s = await dr.runRetentionOnce({ db, now: NOW, whatsappEntrada: async () => { chamou++; return { apagados: 1, lotes: 1, parouNoTeto: false, corposLimpos: 0, eventosApagados: 0 }; } });
  assert.equal(chamou, 0);
  assert.equal("whatsappEntrada" in s, false);

  process.env.WHATSAPP_INBOUND_RETENTION_ENABLED = "1";
  let quando: Date | null = null;
  const s2 = await dr.runRetentionOnce({ db, now: NOW, whatsappEntrada: async (agora) => { quando = agora; return { apagados: 3, lotes: 1, parouNoTeto: false, corposLimpos: 2, eventosApagados: 0 }; } });
  assert.equal(quando, NOW);
  assert.deepEqual(s2.whatsappEntrada, { apagados: 3, lotes: 1, parouNoTeto: false, corposLimpos: 2, eventosApagados: 0 });
});

test("lote e teto inválidos recusam antes do banco", async () => {
  await assert.rejects(m.purgarEntradaWhatsapp({ lote: 0, db: {} as any }));
  await assert.rejects(m.purgarEntradaWhatsapp({ maxLotes: 1.5, db: {} as any }));
});
