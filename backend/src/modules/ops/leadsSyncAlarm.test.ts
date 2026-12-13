/**
 * Alarme de busca de leads parada por cliente (0.19c).
 *   cd backend && node --import tsx --test src/modules/ops/leadsSyncAlarm.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { staleLeadsSync, runLeadsSyncAlarm, loadLeadsSyncRows, fmtBusca } = await import("./leadsSyncAlarm.js");

const MIN = 60_000;
// Segunda 12:00 BRT (comercial, ciclo de 5 min) e domingo 12:00 BRT (fora, ciclo de 15 min).
const COMERCIAL = new Date("2026-12-14T15:00:00Z");
const FORA = new Date("2026-12-13T15:00:00Z");
const long = new Date("2026-01-01T00:00:00Z");
const row = (clientId: string, minAtras: number | null, now: Date, createdAt = long) => ({
  clientId, clientName: `Cliente ${clientId}`, createdAt,
  lastLeadsSyncAt: minAtras == null ? null : new Date(now.getTime() - minAtras * MIN),
});

test("dois clientes: busca há 2 ciclos não alarma, há 4 ciclos alarma", () => {
  const r = staleLeadsSync([row("a", 10, COMERCIAL), row("b", 20, COMERCIAL)], COMERCIAL);
  assert.deepEqual(r.map((x) => [x.clientId, x.ciclosAtrasados]), [["b", 4]]);
});

test("limite: exatamente 3 ciclos ainda não alarma", () => {
  assert.equal(staleLeadsSync([row("a", 15, COMERCIAL)], COMERCIAL).length, 0);
  assert.equal(staleLeadsSync([row("a", 16, COMERCIAL)], COMERCIAL).length, 1);
});

test("horário comercial (5 min) e fora dele (15 min): 30 min só alarma no comercial", () => {
  assert.equal(staleLeadsSync([row("a", 30, COMERCIAL)], COMERCIAL).length, 1);
  assert.equal(staleLeadsSync([row("a", 30, FORA)], FORA).length, 0);
  const r = staleLeadsSync([row("a", 60, FORA)], FORA);
  assert.equal(r[0].ciclosAtrasados, 4);
});

test("conta sem busca: só alarma depois de 3 ciclos desde a criação", () => {
  const nova = new Date(COMERCIAL.getTime() - 10 * MIN);
  assert.equal(staleLeadsSync([row("a", null, COMERCIAL, nova)], COMERCIAL).length, 0);
  const velha = new Date(COMERCIAL.getTime() - 20 * MIN);
  const r = staleLeadsSync([row("a", null, COMERCIAL, velha)], COMERCIAL);
  assert.equal(r.length, 1);
  assert.equal(r[0].ultimaBusca, null);
});

test("pior cliente vem primeiro", () => {
  const r = staleLeadsSync([row("a", 20, COMERCIAL), row("b", 60, COMERCIAL)], COMERCIAL);
  assert.deepEqual(r.map((x) => x.clientId), ["b", "a"]);
});

test("loadLeadsSyncRows: filtra por ativo e aviso ligado e pega a conta mais antiga", async () => {
  let where: any;
  const t = (n: number) => new Date(COMERCIAL.getTime() - n * MIN);
  const db = {
    client: { findMany: async (a: any) => { where = a.where; return [{ id: "a", name: "A", selectedAdAccountIds: ["act_1", "2"] }, { id: "b", name: "B", selectedAdAccountIds: ["act_9"] }]; } },
    adsAccount: {
      findMany: async () => [
        { clientId: "a", adAccountId: "act_1", lastLeadsSyncAt: t(1), createdAt: long },
        { clientId: "a", adAccountId: "act_2", lastLeadsSyncAt: t(30), createdAt: long },
        { clientId: "a", adAccountId: "act_antiga", lastLeadsSyncAt: t(5000), createdAt: long },
      ],
    },
  };
  const rows = await loadLeadsSyncRows(db);
  assert.deepEqual(where, { isActive: true, leadNotifyEnabled: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lastLeadsSyncAt?.getTime(), t(30).getTime());
});

test("cliente com aviso desligado ou inativo não chega ao alarme (a leitura filtra)", async () => {
  const calls: any[] = [];
  const db = {
    client: { findMany: async () => [] },
    adsAccount: { findMany: async () => { throw new Error("não deveria consultar contas"); } },
  };
  assert.deepEqual(await loadLeadsSyncRows(db), []);
  await runLeadsSyncAlarm(COMERCIAL, { load: () => loadLeadsSyncRows(db), ensure: (async (p: any) => void calls.push(p)) as any, lastAlertAt: new Map() });
  assert.equal(calls.length, 0);
});

test("runLeadsSyncAlarm: uma chamada em 10 min e outra depois de 6 h", async () => {
  const calls: any[] = [];
  const lastAlertAt = new Map<string, number>();
  const ensure = (async (p: any) => void calls.push(p)) as any;
  const at = (ms: number) => new Date(COMERCIAL.getTime() + ms);
  const deps = (now: Date) => ({ load: async () => [row("a", 60, now)], ensure, lastAlertAt });
  await runLeadsSyncAlarm(at(0), deps(at(0)));
  await runLeadsSyncAlarm(at(10 * MIN), deps(at(10 * MIN)));
  assert.equal(calls.length, 1);
  await runLeadsSyncAlarm(at(6 * 3600_000 + MIN), deps(at(6 * 3600_000 + MIN)));
  assert.equal(calls.length, 2);
});

test("tarefa: sourceRef, área, título e texto sem travessão", async () => {
  const calls: any[] = [];
  const ultima = new Date("2026-12-14T14:05:00Z"); // 11:05 BRT
  await runLeadsSyncAlarm(COMERCIAL, {
    load: async () => [{ clientId: "a", clientName: "Loja Sol", lastLeadsSyncAt: ultima, createdAt: long }],
    ensure: (async (p: any) => void calls.push(p)) as any,
    lastAlertAt: new Map(),
  });
  const c = calls[0];
  assert.equal(c.sourceRef, "leads-sync-stale:a");
  assert.equal(c.area, "META_ADS");
  assert.equal(c.title, "Busca de leads parada: Loja Sol");
  assert.match(c.descriptionMarkdown, /foi às 11:05 de 14\/12\./);
  assert.ok(!/[—–]/.test(c.title + c.descriptionMarkdown));
  assert.equal(fmtBusca(ultima), "11:05 de 14/12");
});

test("virada 06:59 para 07:00 BRT: busca de 16 min não alarma", () => {
  const now = new Date("2026-12-14T10:00:30Z"); // segunda 07:00:30 BRT
  const r = row("a", 16.5, now); // última busca 06:44 BRT, ciclo de 15 min
  assert.equal(staleLeadsSync([r], now).length, 0);
  assert.equal(staleLeadsSync([row("a", 46, now)], now).length, 1);
});

test("conta desmarcada e antiga não conta para o cliente", async () => {
  const db = {
    client: { findMany: async () => [{ id: "a", name: "A", selectedAdAccountIds: ["123"] }] },
    adsAccount: { findMany: async () => [
      { clientId: "a", adAccountId: "act_123", lastLeadsSyncAt: new Date(COMERCIAL.getTime() - MIN), createdAt: long },
      { clientId: "a", adAccountId: "act_999", lastLeadsSyncAt: new Date("2026-01-02T00:00:00Z"), createdAt: long },
    ] },
  };
  const rows = await loadLeadsSyncRows(db);
  assert.equal(staleLeadsSync(rows, COMERCIAL).length, 0);
});

test("falha no ensure: não grava o aviso, segue para os outros e tenta de novo", async () => {
  const calls: string[] = [];
  const lastAlertAt = new Map<string, number>();
  let falha = true;
  const ensure = (async (p: any) => { if (p.clientId === "a" && falha) throw new Error("banco"); calls.push(p.clientId); }) as any;
  const load = async () => [row("a", 60, COMERCIAL), row("b", 50, COMERCIAL)];
  const n = await runLeadsSyncAlarm(COMERCIAL, { load, ensure, lastAlertAt });
  assert.equal(n, 1);
  assert.deepEqual(calls, ["b"]);
  assert.equal(lastAlertAt.has("a"), false);
  falha = false;
  await runLeadsSyncAlarm(COMERCIAL, { load, ensure, lastAlertAt });
  assert.ok(calls.includes("a"));
});
