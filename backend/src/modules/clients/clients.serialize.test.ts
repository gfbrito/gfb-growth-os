/**
 * serializeClient: só CLIENT_RESPONSE_FIELDS saem; metaToken e segredos de venda nunca.
 *   cd backend && node --import tsx --test src/modules/clients/clients.serialize.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const routes = await import("./clients.routes.js");
const { serializeClient } = routes;
// Lido pelo módulo: no commit-base a lista não existe e o teste fica vermelho, sem erro de import
const CLIENT_RESPONSE_FIELDS = (routes as Record<string, unknown>).CLIENT_RESPONSE_FIELDS as readonly string[] | undefined;
const { SECRET_COLUMNS } = await import("../../services/prisma.secrets.js");

test("segredos de venda e metaToken fora da resposta", () => {
  const out = serializeClient({
    id: "c1",
    name: "X",
    metaToken: "EAAGsegredo1234",
    salesWebhookSecret: "url-secreta",
    kiwifyWebhookToken: "kiw",
    hotmartHottok: "hot",
    eduzzWebhookKey: "edz",
  });
  const json = JSON.stringify(out);
  for (const s of ["url-secreta", "kiw", "hot", "edz", "EAAGsegredo"]) assert.ok(!json.includes(s), s);
  assert.equal(out.hasMetaToken, true);
  assert.equal(out.metaTokenLast4, "1234");
  assert.equal(out.name, "X");
});

test("cada coluna do Client está na lista de resposta ou na de segredos, nunca nas duas", () => {
  assert.ok(Array.isArray(CLIENT_RESPONSE_FIELDS), "CLIENT_RESPONSE_FIELDS não exportada");
  const lista = CLIENT_RESPONSE_FIELDS ?? [];
  const permitidos = new Set(lista);
  const segredos = new Set(SECRET_COLUMNS.Client);
  const colunas = Object.keys(Prisma.ClientScalarFieldEnum);
  for (const c of colunas) {
    assert.ok(permitidos.has(c) !== segredos.has(c), `coluna ${c}: decidir se sai (CLIENT_RESPONSE_FIELDS) ou é segredo (SECRET_COLUMNS)`);
  }
  // E a lista não traz nome que não é coluna
  for (const f of lista) assert.ok(colunas.includes(f), `${f} não é coluna do Client`);
});

test("campo desconhecido não sai", () => {
  const out = serializeClient({ id: "c1", name: "X", novoSegredo: "EAAnovo123456789" });
  assert.equal("novoSegredo" in out, false);
  assert.deepEqual(out, { id: "c1", name: "X" });
});

test("null some, metaToken vazio vira hasMetaToken false e token curto não mostra final", () => {
  assert.deepEqual(serializeClient({ id: "c1", tradeName: null, metaToken: null }), { id: "c1", hasMetaToken: false, metaTokenLast4: null });
  assert.deepEqual(serializeClient({ id: "c1", metaToken: "EAA1234" }), { id: "c1", hasMetaToken: true, metaTokenLast4: null });
  // Sem metaToken no objeto (listagem), não inventa hasMetaToken
  assert.deepEqual(serializeClient({ id: "c1", metaTokenValid: false }), { id: "c1", metaTokenValid: false });
});

test("todas as colunas não secretas de um cliente completo saem como estão", () => {
  const cli: Record<string, unknown> = {};
  for (const c of Object.keys(Prisma.ClientScalarFieldEnum)) cli[c] = `v-${c}`;
  cli.metaToken = "EAAGsegredo9876";
  const out = serializeClient(cli);
  for (const c of Object.keys(Prisma.ClientScalarFieldEnum)) {
    if (SECRET_COLUMNS.Client.includes(c)) assert.equal(c in out, false, c);
    else assert.equal(out[c], `v-${c}`, c);
  }
  assert.equal(out.metaTokenLast4, "9876");
});
