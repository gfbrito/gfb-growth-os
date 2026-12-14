/**
 * cancelOpenFor (IG.4a-c): só o alcance contato e só estados abertos. Transação falsa.
 *   cd backend && node --import tsx --test src/modules/automations/cancel.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cancelOpenFor } from "./cancel.js";

const AGORA = new Date("2026-12-14T12:00:00Z");

function txFalsa(resposta: unknown[] = [{ execucoes: 2, passos: 3 }]) {
  const chamadas: Array<{ sql: string; valores: unknown[] }> = [];
  const tx = {
    $queryRaw: async (q: TemplateStringsArray, ...valores: unknown[]) => {
      chamadas.push({ sql: q.join("$"), valores });
      return resposta as any;
    },
  };
  return { tx, chamadas };
}

test("alcance contato: uma consulta com conta, contato, motivo e agora; devolve as contagens", async () => {
  const { tx, chamadas } = txFalsa();
  const r = await cancelOpenFor(tx, { tipo: "contato", channelAccountId: "ca1", externalId: "900001" }, "descadastro", AGORA);
  assert.deepEqual(r, { execucoes: 2, passos: 3 });
  assert.equal(chamadas.length, 1);
  const { valores } = chamadas[0];
  assert.ok(valores.includes("ca1") && valores.includes("900001") && valores.includes("descadastro") && valores.includes(AGORA));
});

test("SQL só mexe em estados abertos", async () => {
  const { tx, chamadas } = txFalsa();
  await cancelOpenFor(tx, { tipo: "contato", channelAccountId: "ca1", externalId: "900001" }, "descadastro", AGORA);
  const sql = chamadas[0].sql.replace(/\s+/g, " ");
  assert.match(sql, /r\.status IN \('nova', 'esperando', 'aguardando'\)/);
  assert.match(sql, /s\.state IN \('pendente', 'aguardando'\)/);
  assert.match(sql, /SET status = 'cancelada'/);
  assert.match(sql, /SET state = 'cancelado'/);
  for (const fechado of ["concluida", "parada", "humano", "'feito'", "'falhou'"]) assert.ok(!sql.includes(fechado), fechado);
});

test("outro alcance ou contato vazio é recusado sem tocar no banco", async () => {
  const { tx, chamadas } = txFalsa();
  await assert.rejects(cancelOpenFor(tx, { tipo: "fluxo", flowId: "f1" } as any, "x", AGORA), /alcance contato/);
  await assert.rejects(cancelOpenFor(tx, { tipo: "conta", channelAccountId: "ca1" } as any, "x", AGORA), /alcance contato/);
  await assert.rejects(cancelOpenFor(tx, { tipo: "contato", channelAccountId: "ca1", externalId: "" }, "x", AGORA), /obrigatórios/);
  assert.equal(chamadas.length, 0);
});

test("sem linha de resposta devolve zero", async () => {
  const { tx } = txFalsa([]);
  assert.deepEqual(await cancelOpenFor(tx, { tipo: "contato", channelAccountId: "ca1", externalId: "9" }, "x", AGORA), { execucoes: 0, passos: 0 });
});
