/**
 * IG.9d: estado dos envios por cliente e pausa (banco falso).
 *   cd backend && node --import tsx --test src/modules/channels/controleEnvios.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { definirPausaCliente, lerEstadoEnvios, lerMotivo } = await import("./controleEnvios.js");
type DbControle = Parameters<typeof lerEstadoEnvios>[0];

const AGORA = new Date("2026-12-17T15:00:00Z");

function fake(o: { chaves?: Array<{ key: string; value: unknown }>; cliente?: any; pausaRow?: unknown; fluxos?: any[] } = {}) {
  const chamadas: any = { update: [], upsert: [], delete: [], clientWhere: [] };
  const cliente = o.cliente === undefined ? { id: "c1", organizationId: "o1", whatsappSendsPausedAt: null, whatsappSendsPausedBy: null } : o.cliente;
  const db = {
    client: {
      findFirst: async (a: any) => { chamadas.clientWhere.push(a.where); return cliente; },
      updateMany: async (a: any) => { chamadas.update.push(a); return { count: 1 }; },
    },
    appSetting: {
      findMany: async (a: any) => (a.where.organizationId === "_system" || Array.isArray(a.where.key?.in) ? (o.chaves ?? []) : o.pausaRow ? [{ value: o.pausaRow }] : []),
      upsert: async (a: any) => { chamadas.upsert.push(a); },
      deleteMany: async (a: any) => { chamadas.delete.push(a); },
    },
    user: { findMany: async () => [{ id: "u1", name: "Ana" }] },
    $queryRaw: async () => o.fluxos ?? [],
  } as unknown as DbControle;
  return { db, chamadas };
}
const motorLigado = { key: "automations.run", value: { desligado: false, motivo: "ok", por: "u", em: AGORA.toISOString() } };

test("tudo liberado: ligado", async () => {
  const { db } = fake({ chaves: [motorLigado], fluxos: [{ id: "f1", name: "Guia", organization_id: "o1", channel_account_id: null }] });
  const e = await lerEstadoEnvios(db, { clientId: "c1", scope: { organizationId: "o1" }, agora: AGORA });
  assert.equal(e!.estado, "ligado");
  assert.equal(e!.camadas.every((c) => !c.segura), true);
  assert.equal(e!.fluxos[0]!.estado, "ligado");
});

test("pausa do cliente: pausado, com motivo, quem e quando; fluxos pausados junto", async () => {
  const { db } = fake({
    chaves: [motorLigado],
    cliente: { id: "c1", organizationId: "o1", whatsappSendsPausedAt: AGORA, whatsappSendsPausedBy: "u1" },
    pausaRow: { motivo: "revisar texto", por: "u1", em: AGORA.toISOString() },
    fluxos: [{ id: "f1", name: "Guia", organization_id: "o1", channel_account_id: null }],
  });
  const e = await lerEstadoEnvios(db, { clientId: "c1", scope: { organizationId: "o1" }, agora: AGORA });
  assert.equal(e!.estado, "pausado");
  const c = e!.camadas.find((x) => x.camada === "cliente")!;
  assert.deepEqual([c.segura, c.origem, c.motivo, c.porNome, c.desde], [true, "tela", "revisar texto", "Ana", AGORA.toISOString()]);
  assert.equal(e!.fluxos[0]!.estado, "pausado");
});

test("chave geral desligada e motor ausente seguram (motor ausente = bloqueado)", async () => {
  const geral = { key: "sends.all", value: { desligado: true, motivo: "incidente", por: "x", em: AGORA.toISOString() } };
  let e = await lerEstadoEnvios(fake({ chaves: [geral, motorLigado] }).db, { clientId: "c1", scope: {}, agora: AGORA });
  assert.equal(e!.estado, "pausado");
  assert.equal(e!.camadas.find((c) => c.camada === "geral")!.motivo, "incidente");
  assert.equal(e!.camadas.find((c) => c.camada === "geral")!.porNome, null);
  e = await lerEstadoEnvios(fake({ chaves: [] }).db, { clientId: "c1", scope: {}, agora: AGORA });
  assert.equal(e!.camadas.find((c) => c.camada === "motor")!.segura, true);
  assert.equal(e!.estado, "pausado");
});

test("cliente fora do escopo: null, e o escopo vai na consulta", async () => {
  const { db, chamadas } = fake({ cliente: null });
  assert.equal(await lerEstadoEnvios(db, { clientId: "c9", scope: { organizationId: "o1", clientIds: ["c1"] }, agora: AGORA }), null);
  assert.deepEqual(chamadas.clientWhere[0], { id: { in: ["c1"] }, organizationId: "o1" });
});

test("pausar exige motivo, grava a pausa e o motivo; retomar limpa", async () => {
  const f1 = fake();
  const sem = await definirPausaCliente(f1.db, { clientId: "c1", paused: true, motivo: "  ", actorUserId: "u1", scope: { organizationId: "o1" }, agora: AGORA });
  assert.deepEqual(sem.ok ? null : [sem.status, sem.code], [400, "MOTIVO_OBRIGATORIO"]);
  assert.equal(f1.chamadas.update.length, 0);
  const ok = await definirPausaCliente(f1.db, { clientId: "c1", paused: true, motivo: " revisar ", actorUserId: "u1", scope: { organizationId: "o1" }, agora: AGORA });
  assert.equal(ok.ok, true);
  assert.deepEqual(f1.chamadas.update[0].where, { id: "c1", organizationId: "o1", whatsappSendsPausedAt: null, whatsappSendsPausedBy: null });
  assert.equal(f1.chamadas.update[0].data.whatsappSendsPausedBy, "u1");
  assert.equal(f1.chamadas.upsert[0].create.value.motivo, "revisar");
  const f2 = fake();
  const r = await definirPausaCliente(f2.db, { clientId: "c1", paused: false, motivo: undefined, actorUserId: "u1", scope: { organizationId: "o1" }, agora: AGORA });
  assert.equal(r.ok, true);
  assert.equal(f2.chamadas.update[0].data.whatsappSendsPausedAt, null);
  assert.equal(f2.chamadas.delete.length, 1);
  const fora = await definirPausaCliente(fake({ cliente: null }).db, { clientId: "c9", paused: true, motivo: "x", actorUserId: "u1", scope: { organizationId: "o1" }, agora: AGORA });
  assert.deepEqual(fora.ok ? null : fora.status, 404);
});

test("motivo: 1 a 200 caracteres", () => {
  assert.equal(lerMotivo("a".repeat(200)), "a".repeat(200));
  assert.equal(lerMotivo("a".repeat(201)), null);
  assert.equal(lerMotivo(5), null);
});

test("pausa de emergência (marca não bate) ou de origem desconhecida: origem emergencia, sem motivo da tela", async () => {
  const pausado = { id: "c1", organizationId: "o1", whatsappSendsPausedAt: AGORA, whatsappSendsPausedBy: "u2" };
  for (const pausaRow of [{ motivo: "da tela", por: "u1", em: "2026-12-17T10:00:00.000Z" }, undefined]) {
    const e = await lerEstadoEnvios(fake({ chaves: [motorLigado], cliente: pausado, pausaRow }).db, { clientId: "c1", scope: {}, agora: AGORA });
    const c = e!.camadas.find((x) => x.camada === "cliente")!;
    assert.deepEqual([e!.estado, c.segura, c.origem, c.motivo], ["pausado", true, "emergencia", null]);
  }
});

test("a tela não retoma nem sobrescreve pausa de emergência; retoma a que ela pausou", async () => {
  const emerg = { id: "c1", organizationId: "o1", whatsappSendsPausedAt: AGORA, whatsappSendsPausedBy: "u2" };
  for (const paused of [false, true]) {
    const f = fake({ cliente: emerg, pausaRow: { motivo: "m", por: "u1", em: "2026-12-17T10:00:00.000Z" } });
    const r = await definirPausaCliente(f.db, { clientId: "c1", paused, motivo: "x", actorUserId: "u1", scope: { organizationId: "o1" }, agora: AGORA });
    assert.deepEqual(r.ok ? null : [r.status, r.code], [409, "PAUSA_DE_EMERGENCIA"]);
    assert.equal(f.chamadas.update.length + f.chamadas.delete.length + f.chamadas.upsert.length, 0);
  }
  const f = fake({ cliente: { ...emerg, whatsappSendsPausedBy: "u1" }, pausaRow: { motivo: "m", por: "u1", em: AGORA.toISOString() } });
  const r = await definirPausaCliente(f.db, { clientId: "c1", paused: false, motivo: undefined, actorUserId: "u1", scope: { organizationId: "o1" }, agora: AGORA });
  assert.equal(r.ok, true);
  assert.equal(f.chamadas.update.length, 1);
});

test("corrida: o freio de emergência muda a coluna entre a leitura e a escrita; nada é gravado e a resposta é 409", async () => {
  for (const paused of [true, false]) {
    const f = fake({ cliente: { id: "c1", organizationId: "o1", whatsappSendsPausedAt: paused ? null : AGORA, whatsappSendsPausedBy: paused ? null : "u1" }, pausaRow: paused ? undefined : { motivo: "m", por: "u1", em: AGORA.toISOString() } });
    const db: any = f.db;
    const wheres: any[] = [];
    db.client.updateMany = async (a: any) => { wheres.push(a.where); return { count: 0 }; }; // a coluna já mudou
    const r = await definirPausaCliente(db, { clientId: "c1", paused, motivo: "x", actorUserId: "u1", scope: { organizationId: "o1" }, agora: AGORA });
    assert.deepEqual(r.ok ? null : [r.status, r.code], [409, "PAUSA_DE_EMERGENCIA"]);
    assert.equal(wheres[0].whatsappSendsPausedAt, paused ? null : AGORA);
    assert.equal(wheres[0].whatsappSendsPausedBy, paused ? null : "u1");
    assert.equal(f.chamadas.upsert.length + f.chamadas.delete.length, 0);
  }
});
