/**
 * Hash do descadastro (IG.4a-c): HMAC com chave derivada, sem queda para SHA puro.
 *   cd backend && node --import tsx --test src/modules/channels/suppressions.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const { contactHash, suppressionKey, recordSuppression, suppressedKeys } = await import("./suppressions.js");

const K1 = Buffer.alloc(32, 1).toString("base64");
const K2 = Buffer.alloc(32, 2).toString("base64");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("hash estável para a mesma chave; muda com canal, contato e chave", () => {
  const k = suppressionKey(K1);
  const h = contactHash("instagram", "17841400000000001", k);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(contactHash("instagram", "17841400000000001", suppressionKey(K1)), h);
  assert.notEqual(contactHash("whatsapp", "17841400000000001", k), h);
  assert.notEqual(contactHash("instagram", "17841400000000002", k), h);
  assert.notEqual(contactHash("instagram", "17841400000000001", suppressionKey(K2)), h);
});

test("hash nunca é SHA-256 puro da entrada", () => {
  const h = contactHash("instagram", "900001", suppressionKey(K1));
  assert.notEqual(h, sha("900001"));
  assert.notEqual(h, sha("instagram:900001"));
});

test("sem APP_ENCRYPTION_KEY lança, também na gravação", async () => {
  const antes = process.env.APP_ENCRYPTION_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  try {
    assert.throws(() => suppressionKey(), /APP_ENCRYPTION_KEY ausente/);
    assert.throws(() => contactHash("instagram", "900001"), /APP_ENCRYPTION_KEY ausente/);
    let sql = 0;
    const tx = { $executeRaw: async () => (sql++, 1) };
    await assert.rejects(
      recordSuppression(tx, { channel: "instagram", scope: "client", clientId: "c1", organizationId: "o1", contactKey: "900001", origin: "mensagem", sourceItemId: 1n }),
      /APP_ENCRYPTION_KEY ausente/
    );
    assert.equal(sql, 0);
  } finally {
    if (antes === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = antes;
  }
});

test("gravação manda o hash, nunca a chave do contato; escopo e cliente andam juntos", async () => {
  process.env.APP_ENCRYPTION_KEY = K1;
  const chamadas: unknown[][] = [];
  const tx = { $executeRaw: async (_q: TemplateStringsArray, ...v: unknown[]) => (chamadas.push(v), 1) };
  const base = { channel: "instagram" as const, organizationId: "o1", contactKey: "900001", origin: "mensagem" as const, sourceItemId: 7n };
  assert.deepEqual(await recordSuppression(tx, { ...base, scope: "client", clientId: "c1" }), { criada: true });
  assert.ok(chamadas[0].includes(contactHash("instagram", "900001")));
  assert.ok(!chamadas[0].includes("900001"));
  await assert.rejects(recordSuppression(tx, { ...base, scope: "organization", clientId: "c1" }), /escopo/);
  await assert.rejects(recordSuppression(tx, { ...base, scope: "client", clientId: null }), /escopo/);
  const repetida = { $executeRaw: async () => 0 };
  assert.deepEqual(await recordSuppression(repetida, { ...base, scope: "organization", clientId: null }), { criada: false });
});

test("suppressedKeys: consulta só com hashes, nunca o telefone; lista vazia não consulta", async () => {
  process.env.APP_ENCRYPTION_KEY = K1;
  const chamadas: unknown[][] = [];
  const db = {
    $queryRaw: async (_q: TemplateStringsArray, ...v: unknown[]) => {
      chamadas.push(v);
      return [{ contact_hash: contactHash("whatsapp", "5511999998888") }];
    },
  } as any;
  const q = { channel: "whatsapp" as const, clientId: "c1", organizationId: "o1" };
  assert.equal((await suppressedKeys(db, { ...q, contactKeys: [] })).size, 0);
  assert.equal(chamadas.length, 0);
  const r = await suppressedKeys(db, { ...q, contactKeys: ["5511999998888", "5511988880000"] });
  assert.deepEqual([...r], ["5511999998888"]);
  assert.equal(chamadas.length, 1);
  const flat = chamadas[0].flat();
  assert.ok(flat.includes(contactHash("whatsapp", "5511999998888")));
  assert.ok(flat.includes(contactHash("whatsapp", "5511988880000")));
  assert.ok(!flat.some((x) => typeof x === "string" && /^55119/.test(x)));
});
