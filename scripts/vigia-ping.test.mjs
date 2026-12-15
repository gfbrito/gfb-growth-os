// Testes do ping externo ("estou vivo") do scripts/vigia.sh com servidor HTTP local falso.
// Usa o curl real contra 127.0.0.1 para provar que pinga com VIGIA_PING_URL e não pinga sem.
// Rodar: node --test scripts/vigia-ping.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VIGIA = fileURLToPath(new URL("./vigia.sh", import.meta.url));
const PING_TOKEN = "TOKEN-SECRETO-PING-999";
const REAL_CURL = spawnSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).stdout.trim();
assert.ok(REAL_CURL && fs.existsSync(REAL_CURL), "curl não encontrado no PATH");

async function startServer(handler) {
  const sockets = new Set();
  const server = http.createServer(handler);
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function portaFechada() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

function setupCtx(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vigia-ping-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  return { tmp, estado: path.join(tmp, "estado") };
}

function runVigia(ctx, args, extra = {}) {
  return new Promise((resolve, reject) => {
    const env = {
      PATH: process.env.PATH,
      HOME: ctx.tmp,
      TMPDIR: ctx.tmp,
      VIGIA_ESTADO_DIR: ctx.estado,
      ...extra,
    };
    const child = spawn("bash", [VIGIA, ...args], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function instalaCurlEspiao(ctx) {
  const bin = path.join(ctx.tmp, "bin");
  const log = path.join(ctx.tmp, "curl-spy.log");
  fs.mkdirSync(bin);
  const spy = `#!/bin/bash
k="" prev=""
for a in "$@"; do
  [ "$prev" = -K ] && k="$a"
  prev="$a"
done
kmodo=""
[ -n "$k" ] && kmodo="$(stat -c %a "$k")"
"${process.execPath}" -e 'const fs=require("fs");const [log,kmodo,...args]=process.argv.slice(1);fs.appendFileSync(log,JSON.stringify({kmodo,args})+"\\n")' \\
  "${log}" "$kmodo" "$@"
exec "${REAL_CURL}" "$@"
`;
  fs.writeFileSync(path.join(bin, "curl"), spy, { mode: 0o755 });
  return {
    bin,
    chamadas() {
      if (!fs.existsSync(log)) return [];
      return fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    },
  };
}

test("(a) sem VIGIA_PING_URL (ausente ou vazia): não faz ping externo e nada muda", async (t) => {
  const ctx = setupCtx(t);
  const reqs = [];
  const srv = await startServer((req, res) => {
    reqs.push({ method: req.method, url: req.url });
    res.writeHead(200);
    res.end("ok");
  });
  t.after(() => srv.close());

  let r = await runVigia(ctx, [], { VIGIA_URL: `${srv.base}/health` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.deepEqual(reqs.map((x) => x.url), ["/health"]);

  r = await runVigia(ctx, [], { VIGIA_URL: `${srv.base}/health`, VIGIA_PING_URL: "" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.deepEqual(reqs.map((x) => x.url), ["/health", "/health"]);
});

test("(b) com VIGIA_PING_URL: pinga a cada rodada, usa --max-time 10 e -K 600 sem vazar URL/token", async (t) => {
  const ctx = setupCtx(t);
  const spy = instalaCurlEspiao(ctx);
  const reqs = [];
  const srv = await startServer((req, res) => {
    reqs.push({ method: req.method, url: req.url });
    res.writeHead(200);
    res.end("ok");
  });
  t.after(() => srv.close());

  const pingUrl = `${srv.base}/ping/${PING_TOKEN}`;
  const env = {
    PATH: `${spy.bin}:${process.env.PATH}`,
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: pingUrl,
  };

  for (let i = 0; i < 2; i++) {
    const r = await runVigia(ctx, [], env);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(PING_TOKEN) && !r.stderr.includes(PING_TOKEN));
    assert.ok(!r.stdout.includes(pingUrl) && !r.stderr.includes(pingUrl));
  }

  assert.deepEqual(reqs.map((x) => x.url), [
    "/health",
    `/ping/${PING_TOKEN}`,
    "/health",
    `/ping/${PING_TOKEN}`,
  ]);

  const pings = spy.chamadas().filter((c) => c.args.includes("-K"));
  assert.equal(pings.length, 2);
  for (const c of pings) {
    assert.equal(c.kmodo, "600");
    const joined = c.args.join(" ");
    assert.ok(!joined.includes(PING_TOKEN), `token nos argumentos: ${joined}`);
    assert.ok(!joined.includes(pingUrl), `URL nos argumentos: ${joined}`);
    assert.ok(c.args.includes("--max-time") && c.args.includes("10"), joined);
  }
  assert.equal(fs.readdirSync(ctx.tmp).filter((f) => f.startsWith("vigia-ping.")).length, 0);
});

test("(c) falha no /health com VIGIA_PING_FAIL desligado (padrão): pinga URL normal sem /fail", async (t) => {
  const ctx = setupCtx(t);
  const reqs = [];
  const srv = await startServer((req, res) => {
    reqs.push(req.url);
    res.writeHead(req.url === "/health" ? 502 : 200);
    res.end();
  });
  t.after(() => srv.close());

  const pingUrl = `${srv.base}/ping/${PING_TOKEN}`;
  const r = await runVigia(ctx, [], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: pingUrl,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /falha 1/);
  assert.ok(!r.stderr.includes(PING_TOKEN) && !r.stderr.includes("/ping/"));
  assert.deepEqual(reqs, ["/health", `/ping/${PING_TOKEN}`]);
});

test("(d) falha no /health com VIGIA_PING_FAIL=1: pinga com sufixo /fail; voltando 200 pinga URL normal", async (t) => {
  const ctx = setupCtx(t);
  let healthCode = 502;
  const reqs = [];
  const srv = await startServer((req, res) => {
    reqs.push(req.url);
    res.writeHead(req.url === "/health" ? healthCode : 200);
    res.end();
  });
  t.after(() => srv.close());

  const pingUrl = `${srv.base}/ping/${PING_TOKEN}`;
  let r = await runVigia(ctx, [], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: pingUrl,
    VIGIA_PING_FAIL: "1",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(reqs, ["/health", `/ping/${PING_TOKEN}/fail`]);

  // URL com barra no fim não duplica a barra antes de /fail.
  r = await runVigia(ctx, [], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: `${pingUrl}/`,
    VIGIA_PING_FAIL: "1",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(reqs.at(-1), `/ping/${PING_TOKEN}/fail`);

  // Quando /health volta a 200, pinga a URL normal (sem /fail).
  healthCode = 200;
  r = await runVigia(ctx, [], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: pingUrl,
    VIGIA_PING_FAIL: "1",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(reqs.at(-1), `/ping/${PING_TOKEN}`);
});

test("(e) falha no ping externo (HTTP 500, porta fechada e timeout): não derruba o vigia nem imprime URL", async (t) => {
  const ctx = setupCtx(t);
  let pingMode = "500";
  const srv = await startServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200);
      res.end("ok");
      return;
    }
    if (pingMode === "500") {
      res.writeHead(500);
      res.end("erro");
    }
    // pingMode === "hang": mantém aberto até o timeout do curl.
  });
  t.after(() => srv.close());

  // 1) HTTP 500 no ping externo.
  const url500 = `${srv.base}/ping/${PING_TOKEN}`;
  let r = await runVigia(ctx, [], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: url500,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /ping externo falhou/);
  assert.ok(!r.stdout.includes(PING_TOKEN) && !r.stderr.includes(PING_TOKEN));
  assert.ok(!r.stdout.includes("/ping/") && !r.stderr.includes("/ping/"));

  // 2) Porta fechada (conexão recusada).
  const fechada = await portaFechada();
  const urlFechada = `http://127.0.0.1:${fechada}/ping/${PING_TOKEN}`;
  r = await runVigia(ctx, [], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: urlFechada,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /ping externo falhou/);
  assert.ok(!r.stdout.includes(PING_TOKEN) && !r.stderr.includes(PING_TOKEN));
  assert.ok(!r.stdout.includes(String(fechada)) && !r.stderr.includes(String(fechada)));

  // 3) Timeout curto no ping externo.
  pingMode = "hang";
  const ini = Date.now();
  r = await runVigia(ctx, [], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: url500,
    VIGIA_PING_TIMEOUT_S: "1",
  });
  const decorridoMs = Date.now() - ini;
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /ping externo falhou/);
  assert.ok(decorridoMs < 5000, `demorou demais para expirar: ${decorridoMs} ms`);
  assert.ok(!r.stdout.includes(PING_TOKEN) && !r.stderr.includes(PING_TOKEN));
  assert.equal(fs.readdirSync(ctx.tmp).filter((f) => f.startsWith("vigia-ping.")).length, 0);
});

test("(f) vigia --teste não chama o ping externo", async (t) => {
  const ctx = setupCtx(t);
  const reqs = [];
  const srv = await startServer((req, res) => {
    reqs.push(req.url);
    res.writeHead(200);
    res.end("ok");
  });
  t.after(() => srv.close());

  const r = await runVigia(ctx, ["--teste"], {
    VIGIA_URL: `${srv.base}/health`,
    VIGIA_PING_URL: `${srv.base}/ping/${PING_TOKEN}`,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(reqs, []);
});
