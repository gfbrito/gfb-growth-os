import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { rejectEncryptedInput } from "./rejectEncryptedInput.js";

test("cada entrada de segredo recusa envelopes e aceita texto normal", async () => {
  const app = express();
  app.use(express.json(), rejectEncryptedInput, (_req, res) => res.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cases: Array<[string, string, string[]]> = [
    ["POST", "/api/clients", ["metaToken"]], ["PUT", "/api/clients/c1", ["metaToken"]],
    ["POST", "/api/clients/c1/pixels", ["capiToken"]], ["PATCH", "/api/clients/c1/pixels/p1", ["capiToken"]],
    ["POST", "/api/launches/l1/webhooks", ["secretToken"]], ["PATCH", "/api/crm/webhooks", ["kiwify", "hotmart", "eduzz"]],
    ["PUT", "/api/admin/lead-notify/settings/whatsapp", ["token"]], ["PUT", "/api/admin/lead-notify/settings/smtp", ["pass"]],
    ["PUT", "/api/admin/whatsapp/gateway", ["token"]], ["PUT", "/api/admin/whatsapp/gateway/chips/c1/token", ["token"]],
  ];
  try {
    for (const [method, path, fields] of cases) for (const field of fields) {
      for (const value of ["enc:v1:abc", "enc:v2:Client.metaToken:abc", "enc:v3:k:abc", " enc:abc"]) {
        const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ [field]: value }) });
        assert.equal(response.status, 400, `${method} ${path} ${field}`);
        assert.deepEqual(await response.json(), { error: "valor inválido" });
      }
      const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ [field]: "segredo-normal" }) });
      assert.equal(response.status, 204, `${method} ${path} ${field}`);
    }
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
