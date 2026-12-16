/**
 * cancelOpenFor (IG.4a-c e IG.8/c): alcance contato, fluxo e conta; só estados abertos. Transação falsa.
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

// IG.8/c: alcances fluxo e conta, só com IG_SEND_LIMITS_ENABLED=1.
async function comChave<T>(fn: () => Promise<T>): Promise<T> {
  const antes = process.env.IG_SEND_LIMITS_ENABLED;
  process.env.IG_SEND_LIMITS_ENABLED = "1";
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.IG_SEND_LIMITS_ENABLED;
    else process.env.IG_SEND_LIMITS_ENABLED = antes;
  }
}

function txSequencia() {
  const chamadas: Array<{ sql: string; valores: unknown[] }> = [];
  const respostas: unknown[][] = [[{ id: "r1" }], [{ id: "o1" }, { id: "o2" }], [{ execucoes: 1, passos: 1 }]];
  const tx = {
    $queryRaw: async (q: TemplateStringsArray, ...valores: unknown[]) => {
      chamadas.push({ sql: q.join("$").replace(/\s+/g, " "), valores });
      return (respostas[chamadas.length - 1] ?? []) as any;
    },
  };
  return { tx, chamadas };
}

test("chave desligada: fluxo e conta continuam recusados (nada muda)", async () => {
  delete process.env.IG_SEND_LIMITS_ENABLED;
  const { tx, chamadas } = txSequencia();
  await assert.rejects(cancelOpenFor(tx, { tipo: "fluxo", clientId: "c1", flowId: "f1" }, "x", AGORA), /alcance contato/);
  await assert.rejects(cancelOpenFor(tx, { tipo: "conta", channelAccountId: "ca1" }, "x", AGORA), /alcance contato/);
  assert.equal(chamadas.length, 0);
});

test("alcance fluxo: trava as execuções, cancela a fila não enviada e depois as execuções sem envio em curso", async () => {
  await comChave(async () => {
    const { tx, chamadas } = txSequencia();
    const r = await cancelOpenFor(tx, { tipo: "fluxo", clientId: "c1", flowId: "f1" }, "fluxo desligado", AGORA);
    assert.deepEqual(r, { execucoes: 1, passos: 1, fila: 2 });
    assert.equal(chamadas.length, 3);
    assert.match(chamadas[0].sql, /FOR UPDATE OF r/);
    assert.match(chamadas[1].sql, /UPDATE instagram_outbox o SET status = 'CANCELED'/);
    assert.match(chamadas[1].sql, /o\.status IN \('PENDING', 'RETRY'\) AND o\.ambiguous = false/);
    assert.ok(!chamadas[1].sql.includes("'SENDING'") && !chamadas[1].sql.includes("'SENT'"));
    assert.match(chamadas[2].sql, /NOT EXISTS/);
    assert.match(chamadas[2].sql, /o\.status IN \('PENDING', 'SENDING', 'RETRY'\)/);
    for (const c of chamadas) assert.ok(c.valores.includes("f1") && c.valores.includes("c1"));
    assert.ok(chamadas[1].valores.includes("fluxo desligado") && chamadas[2].valores.includes(AGORA));
  });
});

test("alcance conta: filtra pela conta; campos vazios são recusados sem tocar no banco", async () => {
  await comChave(async () => {
    const { tx, chamadas } = txSequencia();
    await cancelOpenFor(tx, { tipo: "conta", channelAccountId: "ca9" }, "conta pausada", AGORA);
    assert.equal(chamadas.length, 3);
    for (const c of chamadas) assert.ok(c.valores.includes("ca9"));
    const vazio = txSequencia();
    await assert.rejects(cancelOpenFor(vazio.tx, { tipo: "conta", channelAccountId: "" }, "x", AGORA), /conta é obrigatória/);
    await assert.rejects(cancelOpenFor(vazio.tx, { tipo: "fluxo", clientId: "", flowId: "f1" }, "x", AGORA), /fluxo e cliente/);
    assert.equal(vazio.chamadas.length, 0);
  });
});
