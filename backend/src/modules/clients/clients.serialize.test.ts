/**
 * serializeClient: metaToken e segredos de webhook de venda nunca saem em /api/clients.
 *   cd backend && node --import tsx --test src/modules/clients/clients.serialize.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { serializeClient } = await import("./clients.routes.js");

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
