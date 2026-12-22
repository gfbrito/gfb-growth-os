/**
 * 6.8/3 (B2 das revisões): telefone de verdade do número oficial, verificado na Meta (Graph), sem banco nem rede real.
 * Formato inválido, id que não bate, erro e Graph fora do ar: não verificado (falha fechada).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(32);
process.env.COOKIE_SECRET ||= "z".repeat(16);
const { VALIDADE_FALHA_MS, buscarTelefoneGraph, emissorEmCache, esquecerEmissores, telefoneDaGraph, verificarEmissor } = await import("./whatsappEmissor.js");

const ID = "100000000000002";
const resposta = (status: number, corpo: unknown) => (async () => new Response(JSON.stringify(corpo), { status })) as unknown as typeof fetch;

test("telefoneDaGraph: só o formato da Meta, 10 a 15 dígitos", () => {
  assert.equal(telefoneDaGraph("+55 11 95555-0000"), "5511955550000");
  assert.equal(telefoneDaGraph("+55 (64) 99293-3763"), "5564992933763");
  for (const ruim of ["5564992933763 ramal 1", "abc5511955550000", "0000000000", "1".repeat(40), "", "123", null, 5511955550000]) {
    assert.equal(telefoneDaGraph(ruim), null, String(ruim));
  }
});

test("buscarTelefoneGraph: GET com o token, o id tem de bater; erro, formato e rede fora: recusa", async () => {
  let url = "";
  let auth = "";
  const ok = await buscarTelefoneGraph(ID, "tok", {
    graphVersion: "v21.0",
    fetch: (async (u: string, init: RequestInit) => {
      url = u;
      auth = String((init.headers as Record<string, string>).authorization);
      return new Response(JSON.stringify({ id: ID, display_phone_number: "+55 64 99293-3763" }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  assert.deepEqual(ok, { ok: true, telefone: "5564992933763" });
  assert.equal(url, `https://graph.facebook.com/v21.0/${ID}?fields=display_phone_number`);
  assert.equal(auth, "Bearer tok");
  const casos: Array<[string, typeof fetch]> = [
    ["outro id", resposta(200, { id: "999999", display_phone_number: "+55 11 95555-0000" })],
    ["formato", resposta(200, { id: ID, display_phone_number: "+55 64 99293-3763 ramal 1" })],
    ["sem telefone", resposta(200, { id: ID })],
    ["erro da Meta", resposta(400, { error: { message: "x", code: 100 } })],
    ["fora do ar", (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch],
  ];
  for (const [nome, f] of casos) {
    const r = await buscarTelefoneGraph(ID, "tok", { graphVersion: "v21.0", fetch: f });
    assert.equal(r.ok, false, nome);
  }
});

test("verificarEmissor: guarda em cache; falha não verifica; sem token não chama a Meta", async () => {
  esquecerEmissores();
  let chamadas = 0;
  let corpo: unknown = { id: ID, display_phone_number: "+55 11 95555-0000" };
  const db = {
    $queryRaw: (async () => [{ external_id: ID }]) as never,
    whatsAppCloudAccount: { findUnique: async () => ({ id: "wa1", accessToken: "tok" }) },
  };
  const deps = { graphVersion: "v21.0", fetch: (async () => (chamadas++, new Response(JSON.stringify(corpo), { status: 200 }))) as unknown as typeof fetch };
  assert.equal(await verificarEmissor(db, "ca1", deps), "5511955550000");
  assert.equal(await verificarEmissor(db, "ca1", deps), "5511955550000");
  assert.equal(chamadas, 1, "cache");
  assert.equal(emissorEmCache("ca1", ID), "5511955550000");
  assert.equal(emissorEmCache("ca1", "outro"), null, "outro Phone Number ID não usa o cache");
  esquecerEmissores();
  corpo = { id: ID, display_phone_number: "ramal" };
  const t0 = Date.now();
  assert.equal(await verificarEmissor(db, "ca1", { ...deps, agora: () => t0 }), null);
  assert.equal(emissorEmCache("ca1", ID, t0), null);
  // A falha fica pouco tempo: depois dela, consulta de novo.
  corpo = { id: ID, display_phone_number: "+55 11 95555-0000" };
  assert.equal(await verificarEmissor(db, "ca1", { ...deps, agora: () => t0 + VALIDADE_FALHA_MS + 1 }), "5511955550000");
  esquecerEmissores();
  const n = chamadas;
  const semToken = { ...db, whatsAppCloudAccount: { findUnique: async () => ({ id: "wa1", accessToken: "enc:v3:x" }) } };
  assert.equal(await verificarEmissor(semToken, "ca1", deps), null);
  assert.equal(chamadas, n);
  esquecerEmissores();
});
