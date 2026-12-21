/**
 * Descadastro do WhatsApp (1.10a): palavra de saída e chave, sem banco.
 *   cd backend && node --import tsx --test src/modules/whatsapp/optout.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const { pediuSaidaWhatsapp, suppressionsEnabled, registrarSaidaWhatsapp, PALAVRAS_SAIDA_WHATSAPP } = await import("./optout.js");
const { contactHash } = await import("../channels/suppressions.js");

const comChave = async (valor: string | undefined, fn: () => unknown) => {
  const antes = process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  if (valor === undefined) delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  else process.env.WHATSAPP_SUPPRESSIONS_ENABLED = valor;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
    else process.env.WHATSAPP_SUPPRESSIONS_ENABLED = antes;
  }
};

test("lista D27 provisória: SAIR, PARAR, CANCELAR", () => {
  assert.deepEqual(PALAVRAS_SAIDA_WHATSAPP, ["sair", "parar", "cancelar"]);
});

test("só a mensagem inteira com a palavra descadastra", () => {
  for (const t of ["SAIR", "Sair.", "  parar ", "CANCELAR!", "sáir"]) assert.equal(pediuSaidaWhatsapp(t), true, t);
  for (const t of ["quero sair do grupo", "não quero sair", "stop", "pare", "", "sair sair", "sairr"]) {
    assert.equal(pediuSaidaWhatsapp(t), false, t);
  }
  assert.equal(pediuSaidaWhatsapp(undefined), false);
  assert.equal(pediuSaidaWhatsapp(123), false);
});

test("chave: só \"1\" liga", async () => {
  assert.equal(await comChave("1", suppressionsEnabled), true);
  for (const v of ["true", "", "0", undefined]) assert.equal(await comChave(v, suppressionsEnabled), false, String(v));
});

test("registrarSaidaWhatsapp: sem chave, sem palavra ou sem telefone não consulta", async () => {
  let sql = 0;
  const db = { $queryRaw: async () => (sql++, [{ organization_id: "o1" }]), $executeRaw: async () => (sql++, 1) } as any;
  await comChave(undefined, async () => {
    assert.deepEqual(await registrarSaidaWhatsapp(db, { clientId: "c1", phone: "+5511999998888", texto: "SAIR" }), { gravada: false });
  });
  await comChave("1", async () => {
    assert.deepEqual(await registrarSaidaWhatsapp(db, { clientId: "c1", phone: "+5511999998888", texto: "quero sair do grupo" }), { gravada: false });
    assert.deepEqual(await registrarSaidaWhatsapp(db, { clientId: "c1", phone: "abc", texto: "SAIR" }), { gravada: false });
  });
  assert.equal(sql, 0);
});

test("registrarSaidaWhatsapp: grava whatsapp/client/mensagem com o hash da contactKey, nunca o telefone", async () => {
  process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 3).toString("base64");
  const gravadas: unknown[][] = [];
  let transacoes = 0;
  const db = {
    $queryRaw: async () => [{ organization_id: "o1" }],
    $executeRaw: async (_q: TemplateStringsArray, ...v: unknown[]) => (gravadas.push(v), 1),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => (transacoes++, fn(db)),
  } as any;
  await comChave("1", async () => {
    // sem o 9: a contactKey põe o 9, então o hash é o mesmo do número com 9
    assert.deepEqual(await registrarSaidaWhatsapp(db, { clientId: "c1", phone: "551199998888", texto: "Sair." }), { gravada: true });
  });
  // FIX-travas-descadastro: numa transação, a barreira do cliente, a trava do contato (mesma chave do SAIR) e a supressão
  assert.equal(transacoes, 1);
  assert.deepEqual(gravadas[0], ["c1"]);
  assert.deepEqual(gravadas[1], [`optout_wa:c1:${contactHash("whatsapp", "5511999998888")}`]);
  const v = gravadas[2];
  for (const x of ["whatsapp", "client", "o1", "c1", "mensagem", contactHash("whatsapp", "5511999998888")]) assert.ok(v.includes(x), String(x));
  assert.ok(v.includes(null));
  assert.ok(!v.some((x) => typeof x === "string" && /99998888/.test(x)));
});
