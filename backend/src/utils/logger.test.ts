/**
 * Testes unitários (puros) da redação de PII e segredos no pino.
 *   cd backend && node --import tsx --test src/utils/logger.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import pino from "pino";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { REDACT_PATHS } = await import("./logger.js");
const { emailRef } = await import("./audit.js");

function capture(obj: Record<string, unknown>): Record<string, unknown> {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  pino({ redact: { paths: REDACT_PATHS, remove: true } }, stream).info(obj, "x");
  return JSON.parse(lines[0]);
}

test("e-mail, telefone e segredos saem do log, no topo e um nível abaixo", () => {
  const out = capture({
    userId: "u1",
    email: "a@b.com",
    phone: "5511999999999",
    number: "5511988887777",
    customer: { email: "c@d.com", phone: "1", cpf: "123", name: "Fulano" },
    access_token: "EAAB",
    payload: { secret: "s", apikey: "k", metaToken: "t" },
    req: { headers: { authorization: "Bearer x", cookie: "a=b", host: "h" } },
  });
  assert.equal(out.userId, "u1");
  for (const k of ["email", "phone", "number", "access_token"]) assert.ok(!(k in out), k);
  assert.deepEqual(out.customer, { name: "Fulano" });
  assert.ok(!("payload" in out), "payload");
  assert.deepEqual((out.req as any).headers, { host: "h" });
});

test("emailRef é estável, curto e não contém o e-mail", () => {
  assert.equal(emailRef("Dono@X.com "), emailRef("dono@x.com"));
  assert.equal(emailRef("a@b.com").length, 12);
  assert.ok(!emailRef("a@b.com").includes("@"));
});

test("aviso de lead: objetos de status whatsapp/mail sobrevivem; só o número é mascarado", () => {
  const out = capture({
    clientId: "c1",
    status: "RETRY",
    app: true,
    whatsapp: { sent: 0, failed: 1, skipped: null, error: "EvoGo 500", number: "5511999999999" },
    mail: { sent: 0, failed: 1, skipped: null, error: "SMTP 535" },
  });
  assert.deepEqual(out.whatsapp, { sent: 0, failed: 1, skipped: null, error: "EvoGo 500" });
  assert.deepEqual(out.mail, { sent: 0, failed: 1, skipped: null, error: "SMTP 535" });
  // e-mail como texto continua removido
  assert.ok(!("email" in capture({ email: "a@b.com" })));
});

test("webhook da Meta: texto, mensagem, destinatário e ids do Instagram saem do log", () => {
  const out = capture({
    eventId: "ev1",
    clientId: "c1",
    message: { mid: "m1", text: "oi, quero o preço" },
    recipient: { id: "17841400000000000" },
    entry: { recipientName: "Fulana", username: "fulana.ig", igsid: "123", comment: "lindo!", text: "t", payload: "p" },
  });
  assert.equal(out.eventId, "ev1");
  assert.equal(out.clientId, "c1");
  assert.ok(!("message" in out), "message");
  assert.ok(!("recipient" in out), "recipient");
  assert.deepEqual(out.entry, {});
  const flat = JSON.stringify(out);
  for (const v of ["oi, quero o preço", "17841400000000000", "Fulana", "fulana.ig", "lindo!"]) assert.ok(!flat.includes(v), v);
});
