/**
 * Canal SSE da caixa de entrada, sem banco.
 *   cd backend && node --import tsx --test src/modules/inbox/sse.test.ts
 */
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import type { Request, Response } from "express";

const { buildApp } = await import("../../app.js");
const sse = await import("./sse.js");
const { inboxEvents, podeReceber } = sse;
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
function fake(user: unknown, reqHeaders: Record<string, string> = {}) {
  const req = Object.assign(new EventEmitter(), { user, headers: reqHeaders }) as unknown as Request;
  const out = { status: 0, headers: {} as Record<string, string>, body: "", json: undefined as unknown, flushed: false, ended: false, cheio: false };
  const res = Object.assign(new EventEmitter(), {
    get writableEnded() { return out.ended; },
    destroyed: false,
    status(s: number) { out.status = s; return this; },
    json(b: unknown) { out.json = b; out.ended = true; return this; },
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    flushHeaders() { out.flushed = true; },
    write(s: string) { out.body += s; return !out.cheio; },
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

/** Abre uma conexão falsa com a chave ligada; devolve o fechamento. */
function abrir(user: { id: string; organizationId: string; access: null }, reqHeaders: Record<string, string> = {}) {
  const f = fake(user, reqHeaders);
  inboxEvents(f.req, f.res);
  return { ...f, fechar: () => f.req.emit("close") };
}

const LIMITE = { error: "Muitas conexões abertas. Feche outras abas e tente de novo.", code: "SSE_LIMIT" };

test("batimento: ': ping' a cada 20 s; depois do close, nada", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    assert.equal(sse.BATIMENTO_MS, 20_000);
    const c = abrir({ id: "uping", organizationId: "o1", access: null });
    c.out.body = "";
    mock.timers.tick(19_999);
    assert.equal(c.out.body, "");
    mock.timers.tick(1);
    assert.equal(c.out.body, ": ping\n\n");
    mock.timers.tick(20_000);
    assert.equal(c.out.body, ": ping\n\n: ping\n\n");
    c.fechar();
    c.out.body = "";
    mock.timers.tick(60_000);
    assert.equal(c.out.body, "");
  } finally {
    mock.timers.reset();
    delete process.env.INBOX_SSE_ENABLED;
  }
});

test("teto por usuário: a 6ª conexão dá 429 SSE_LIMIT; fechar uma libera", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  const user = { id: "uteto", organizationId: "o1", access: null };
  const abertas: ReturnType<typeof abrir>[] = [];
  try {
    assert.equal(sse.TETO_POR_USUARIO, 5);
    for (let i = 0; i < 5; i++) abertas.push(abrir(user));
    assert.ok(abertas.every((c) => c.out.status === 200));
    const sexta = abrir(user);
    assert.equal(sexta.out.status, 429);
    assert.deepEqual(sexta.out.json, LIMITE);
    assert.equal(sexta.out.headers["retry-after"], "30");
    assert.equal(sexta.out.headers["content-type"], undefined);
    assert.equal(sexta.out.flushed, false);
    assert.equal(sexta.out.body, "");

    // close duplicado não libera duas vagas
    abertas[0].fechar();
    abertas[0].fechar();
    abertas[0].res.emit("close");
    const outra = abrir(user);
    assert.equal(outra.out.status, 200);
    abertas.push(outra);
    assert.equal(abrir(user).out.status, 429);
  } finally {
    for (const c of abertas) c.fechar();
    delete process.env.INBOX_SSE_ENABLED;
  }
  assert.equal(sse.conexoesAbertas(), 0);
});

test("teto total: com 200 abertas, um usuário novo dá 429", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  const abertas: ReturnType<typeof abrir>[] = [];
  try {
    assert.equal(sse.TETO_TOTAL, 200);
    for (let i = 0; i < 200; i++) abertas.push(abrir({ id: `utot${Math.floor(i / 5)}`, organizationId: "o1", access: null }));
    assert.ok(abertas.every((c) => c.out.status === 200));
    assert.equal(sse.conexoesAbertas(), 200);
    const novo = abrir({ id: "unovo", organizationId: "o1", access: null });
    assert.equal(novo.out.status, 429);
    assert.deepEqual(novo.out.json, LIMITE);
    abertas.pop()!.fechar();
    const depois = abrir({ id: "unovo", organizationId: "o1", access: null });
    assert.equal(depois.out.status, 200);
    abertas.push(depois);
  } finally {
    for (const c of abertas) c.fechar();
    delete process.env.INBOX_SSE_ENABLED;
  }
  assert.equal(sse.conexoesAbertas(), 0);
});

test("fila: write devolve false, 101 eventos na espera viram um resync; depois do drain volta ao normal", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  const c = abrir({ id: "ufila", organizationId: "o1", access: null });
  try {
    assert.equal(sse.FILA_MAX, 100);
    c.out.cheio = true;
    c.out.body = "";
    publish(ev({ id: "e0" })); // write devolve false: daqui em diante espera o drain
    assert.equal(c.out.body.match(/^id: /gm)?.length, 1);
    c.out.body = "";
    for (let i = 1; i <= 100; i++) publish(ev({ id: `e${i}` }));
    assert.equal(c.out.body, "");
    publish(ev({ id: "e101" }));
    assert.equal(c.out.body, "event: resync\ndata: {}\n\n");
    for (let i = 102; i <= 300; i++) publish(ev({ id: `e${i}` }));
    assert.equal(c.out.body, "event: resync\ndata: {}\n\n");

    c.out.cheio = false;
    c.out.body = "";
    c.res.emit("drain");
    assert.equal(c.out.body, "");
    publish(ev({ id: "depois" }));
    assert.equal(c.out.body, 'id: depois\nevent: message.new\ndata: {"clientId":"c1","conversationId":"cv1","preview":"oi"}\n\n');
  } finally {
    c.fechar();
    delete process.env.INBOX_SSE_ENABLED;
  }
});

test("fila: o que espera o drain sai na ordem depois dele", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  const c = abrir({ id: "uordem", organizationId: "o1", access: null });
  try {
    c.out.cheio = true;
    publish(ev({ id: "a" }));
    c.out.body = "";
    publish(ev({ id: "b" }));
    publish(ev({ id: "c" }));
    assert.equal(c.out.body, "");
    c.out.cheio = false;
    c.res.emit("drain");
    assert.deepEqual(c.out.body.match(/^id: .*/gm), ["id: b", "id: c"]);
  } finally {
    c.fechar();
    delete process.env.INBOX_SSE_ENABLED;
  }
});

test("Last-Event-ID: resync logo depois do retry", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  const com = abrir({ id: "ulast", organizationId: "o1", access: null }, { "last-event-id": "m9" });
  const sem = abrir({ id: "ulast", organizationId: "o1", access: null });
  try {
    assert.equal(com.out.body, "retry: 5000\n\nevent: resync\ndata: {}\n\n");
    assert.equal(sem.out.body, "retry: 5000\n\n");
  } finally {
    com.fechar();
    sem.fechar();
    delete process.env.INBOX_SSE_ENABLED;
  }
});

test("conexão que caiu antes do handler não ocupa vaga nem inscrição", () => {
  process.env.INBOX_SSE_ENABLED = "1";
  const user = { id: "ucaiu", organizationId: "o1", access: null };
  const antes = subscriberCount();
  try {
    for (let i = 0; i < 5; i++) {
      const f = fake(user);
      Object.assign(f.req, { socket: { destroyed: true } });
      inboxEvents(f.req, f.res);
      assert.equal(f.out.flushed, false);
    }
    assert.equal(sse.conexoesAbertas(), 0);
    assert.equal(subscriberCount(), antes);
    const viva = abrir(user);
    assert.equal(viva.out.status, 200);
    viva.fechar();
  } finally {
    delete process.env.INBOX_SSE_ENABLED;
  }
  assert.equal(sse.conexoesAbertas(), 0);
});

test("conexão real: abortar enquanto a autenticação espera não prende a vaga", async () => {
  const express = (await import("express")).default;
  const app = express();
  // Simula o authUserMiddleware esperando o banco
  app.use((req, _res, next) => { setTimeout(() => { (req as any).user = { ...irrestrito, id: "uabort" }; next(); }, 150); });
  app.get("/api/inbox/events", inboxEvents);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/inbox/events`;
  process.env.INBOX_SSE_ENABLED = "1";
  const antes = subscriberCount();
  try {
    for (let i = 0; i < 5; i++) {
      const ac = new AbortController();
      const p = fetch(url, { signal: ac.signal }).catch(() => undefined);
      setTimeout(() => ac.abort(), 30);
      await p;
    }
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(sse.conexoesAbertas(), 0);
    assert.equal(subscriberCount(), antes);

    const ac = new AbortController();
    const r = await fetch(url, { signal: ac.signal });
    assert.equal(r.status, 200);
    ac.abort();
    for (let i = 0; i < 50 && sse.conexoesAbertas() !== 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(sse.conexoesAbertas(), 0);
  } finally {
    delete process.env.INBOX_SSE_ENABLED;
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  }
});
