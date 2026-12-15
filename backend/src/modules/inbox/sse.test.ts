/**
 * Canal SSE da caixa de entrada, sem banco.
 *   cd backend && node --import tsx --test src/modules/inbox/sse.test.ts
 */
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import type { Request, Response } from "express";

const { buildApp } = await import("../../app.js");
const { inboxEvents, podeReceber } = await import("./sse.js");
const { publish, subscribe, subscriberCount } = await import("./bus.js");
type Ev = import("./bus.js").InboxEvent;

const ev = (over: Partial<Ev> = {}): Ev => ({
  id: "m1", type: "message.new", organizationId: "o1", clientId: "c1", data: { conversationId: "cv1", preview: "oi" }, ...over,
});

async function withServer(fn: (url: string) => Promise<void>): Promise<void> {
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  }
}

/** req e res falsos: res guarda status, cabeçalhos e o que foi escrito. */
function fake(user: unknown) {
  const req = Object.assign(new EventEmitter(), { user }) as unknown as Request;
  const out = { status: 0, headers: {} as Record<string, string>, body: "", json: undefined as unknown, flushed: false, ended: false };
  const res = Object.assign(new EventEmitter(), {
    get writableEnded() { return out.ended; },
    destroyed: false,
    status(s: number) { out.status = s; return this; },
    json(b: unknown) { out.json = b; out.ended = true; return this; },
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    flushHeaders() { out.flushed = true; },
    write(s: string) { out.body += s; return true; },
    end() { out.ended = true; },
  }) as unknown as Response;
  return { req, res, out };
}

const irrestrito = { id: "u1", organizationId: "o1", access: null };

test("sem cookie, GET /api/inbox/events dá 401", async () => {
  await withServer(async (url) => {
    const r = await fetch(url + "/api/inbox/events");
    assert.equal(r.status, 401);
  });
});

test("chave desligada: handler responde 404 mesmo com usuário", () => {
  delete process.env.INBOX_SSE_ENABLED;
  const { req, res, out } = fake(irrestrito);
  inboxEvents(req, res);
  assert.equal(out.status, 404);
  assert.deepEqual(out.json, { error: "Não encontrado", code: "NOT_FOUND" });
  process.env.INBOX_SSE_ENABLED = "true"; // só "1" liga
  const b = fake(irrestrito);
  inboxEvents(b.req, b.res);
  assert.equal(b.out.status, 404);
  delete process.env.INBOX_SSE_ENABLED;
});

test("podeReceber: organização e módulo whatsapp do cliente do evento", () => {
  assert.equal(podeReceber(irrestrito, ev()), true);
  assert.equal(podeReceber({ organizationId: "o2", access: null }, ev()), false);
  assert.equal(podeReceber({ organizationId: undefined, access: null }, ev()), false);
  assert.equal(podeReceber(undefined, ev()), false);
  assert.equal(podeReceber({ organizationId: "o1", access: { c1: ["crm", "tasks"] } }, ev()), false);
  assert.equal(podeReceber({ organizationId: "o1", access: { c2: ["whatsapp"] } }, ev()), false);
  assert.equal(podeReceber({ organizationId: "o1", access: { c1: ["whatsapp"] } }, ev()), true);
  assert.equal(podeReceber({ organizationId: "o1", access: {} }, ev()), false);
});

test("handler: cabeçalhos, retry, formato do evento e fim da inscrição no close", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  try {
    const antes = subscriberCount();
    const { req, res, out } = fake({ ...irrestrito, access: { c1: ["whatsapp"] } });
    const logs: any[] = [];
    Object.assign(req, { method: "GET", path: "/api/inbox/events", log: { info: (o: unknown) => logs.push(o) } });
    inboxEvents(req, res);
    assert.equal(out.status, 200);
    assert.equal(out.headers["content-type"], "text/event-stream");
    assert.equal(out.headers["cache-control"], "no-cache, no-transform");
    assert.equal(out.headers["x-accel-buffering"], "no");
    assert.equal(out.headers["connection"], "keep-alive");
    assert.ok(out.flushed);
    assert.ok(out.body.startsWith("retry: 5000\n"));
    assert.equal(subscriberCount(), antes + 1);

    out.body = "";
    publish(ev());
    assert.equal(out.body, 'id: m1\nevent: message.new\ndata: {"clientId":"c1","conversationId":"cv1","preview":"oi"}\n\n');

    // Evento de outro cliente, de outra organização ou com clientId falso no data
    out.body = "";
    publish(ev({ clientId: "c2" }));
    publish(ev({ organizationId: "o2" }));
    assert.equal(out.body, "");
    publish(ev({ id: "m2\nevent: x", data: { clientId: "c9" } }));
    assert.equal(out.body, 'id: m2event: x\nevent: message.new\ndata: {"clientId":"c1"}\n\n');

    req.emit("close");
    out.body = "";
    publish(ev());
    assert.equal(out.body, "");
    assert.equal(subscriberCount(), antes);
    assert.equal(logs.length, 1);
    assert.equal(typeof logs[0].durationMs, "number");
    req.emit("close");
    assert.equal(logs.length, 1);
  } finally {
    delete process.env.INBOX_SSE_ENABLED;
  }
});

test("barramento: ouvinte que lança não derruba os outros", () => {
  const vistos: string[] = [];
  const a = subscribe(() => { throw new Error("quebrou"); });
  const b = subscribe((e) => vistos.push(e.id));
  publish(ev({ id: "x1" }));
  a();
  b();
  assert.deepEqual(vistos, ["x1"]);
});

test("conexão real: o fluxo fica aberto e o evento chega", async () => {
  const express = (await import("express")).default;
  const app = express();
  app.use((req, _res, next) => { (req as any).user = irrestrito; next(); });
  app.get("/api/inbox/events", inboxEvents);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.INBOX_SSE_ENABLED = "1";
  const ac = new AbortController();
  try {
    const antes = subscriberCount();
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/inbox/events`, { signal: ac.signal });
    assert.equal(r.status, 200);
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let txt = dec.decode((await reader.read()).value);
    assert.ok(txt.startsWith("retry: 5000"));
    // Espera um pouco: o canal não pode fechar sozinho
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(subscriberCount(), antes + 1);
    publish(ev({ id: "real1" }));
    while (!txt.includes("id: real1")) txt += dec.decode((await reader.read()).value);
    ac.abort();
    for (let i = 0; i < 50 && subscriberCount() !== antes; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(subscriberCount(), antes);
  } finally {
    delete process.env.INBOX_SSE_ENABLED;
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  }
});
