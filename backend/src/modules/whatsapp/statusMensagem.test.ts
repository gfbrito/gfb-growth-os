/** 1.8a-status sem banco: leitura da chave do status e mapa dos estados dos três provedores. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeKey } from "../channels/dedupeKey.js";
import { estadoDeEntrega, lerChaveStatus } from "./statusEstado.js";

test("chave status:<id>:<estado> dos webhooks (id com ':' e wamid com '=')", () => {
  const k = dedupeKey({ kind: "status", providerId: "3EB0:AB.C", status: "Read", account: "x" })!;
  assert.deepEqual(lerChaveStatus(k), { providerMessageId: "3EB0:AB.C", estado: "Read" });
  assert.deepEqual(lerChaveStatus("status:wamid.HBgM==:delivered"), { providerMessageId: "wamid.HBgM==", estado: "delivered" });
  assert.equal(lerChaveStatus("message:3EB0"), null);
  assert.equal(lerChaveStatus("status:3EB0"), null);
  assert.equal(lerChaveStatus("hash:abc"), null);
});

test("estados: EvoGo, Evolution e Meta; o resto não é da mensagem enviada", () => {
  const casos: Array<[string, string | null]> = [
    ["Delivered", "DELIVERED"], ["Read", "READ"], ["Played", "READ"],
    ["SERVER_ACK", "SENT"], ["DELIVERY_ACK", "DELIVERED"], ["READ", "READ"], ["PLAYED", "READ"], ["ERROR", "FAILED"],
    ["sent", "SENT"], ["delivered", "DELIVERED"], ["read", "READ"], ["failed", "FAILED"],
    ["read-self", null], ["played-self", null], ["sender", null], ["retry", null], ["PENDING", null], ["deleted", null],
  ];
  for (const [bruto, esperado] of casos) assert.equal(estadoDeEntrega(bruto), esperado, bruto);
});
