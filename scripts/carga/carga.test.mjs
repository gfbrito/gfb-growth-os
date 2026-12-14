// Testes do gerador de carga, sempre contra servidor local na porta 0.
// Rodar: node --test scripts/carga/carga.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MJS = fileURLToPath(new URL("./carga.mjs", import.meta.url));
const SH = fileURLToPath(new URL("../carga.sh", import.meta.url));
const TMPS = [];
process.on("exit", () => {
  for (const d of TMPS) fs.rmSync(d, { recursive: true, force: true });
});

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "carga-"));
  TMPS.push(d);
  return d;
}

async function servidor() {
  const vistos = [];
  const srv = http.createServer((req, res) => {
    const partes = [];
    req.on("data", (c) => partes.push(c));
    req.on("end", () => {
      vistos.push({ method: req.method, url: req.url, body: Buffer.concat(partes).toString() });
      res.statusCode = req.url === "/erro" ? 500 : 200;
      res.end("ok");
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { vistos, url: `http://127.0.0.1:${srv.address().port}`, fechar: () => new Promise((r) => srv.close(r)) };
}

function rodar(cmd, args, env) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

function meminfo(dir, kb) {
  const f = path.join(dir, "meminfo");
  fs.writeFileSync(f, `MemTotal: 12000000 kB\nMemAvailable: ${kb} kB\n`);
  return f;
}

const lerJson = (dir) => {
  const arq = fs.readdirSync(dir).find((n) => n.endsWith(".json"));
  return JSON.parse(fs.readFileSync(path.join(dir, arq), "utf8"));
};

test("2 degraus geram p50 <= p95 <= p99 e contagem por status", async () => {
  const s = await servidor();
  const dir = tmp();
  const r = await rodar("node", [MJS, "--alvo", s.url, "--degraus", "1,3", "--segundos", "0.5"], {
    CARGA_SAIDA: dir,
    CARGA_MEMINFO: meminfo(dir, 8000000),
  });
  await s.fechar();
  assert.equal(r.code, 0, r.err);
  const rel = lerJson(dir);
  assert.equal(rel.degraus.length, 2);
  for (const d of rel.degraus) {
    assert.ok(d.total > 0);
    assert.equal(d.status["200"], d.total - d.erros_rede);
    assert.ok(d.p50_ms <= d.p95_ms && d.p95_ms <= d.p99_ms);
    assert.ok("atraso_loop_p99_ms" in d);
  }
  assert.ok(s.vistos.every((v) => v.url === "/health"));
  assert.ok(fs.readdirSync(dir).some((n) => n.endsWith(".md")));
});

test("alvo de produção recusa com 2 e o servidor local não recebe nada", async () => {
  const s = await servidor();
  const dir = tmp();
  for (const alvo of ["https://cliente.gfbdigital.com.br", "http://127.0.0.1@exemplo.com"]) {
    const r = await rodar("node", [MJS, "--alvo", alvo, "--segundos", "1"], { CARGA_SAIDA: dir });
    assert.equal(r.code, 2);
  }
  await s.fechar();
  assert.equal(s.vistos.length, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("meminfo abaixo do piso para no primeiro segundo", async () => {
  const s = await servidor();
  const dir = tmp();
  const t0 = Date.now();
  const r = await rodar("node", [MJS, "--alvo", s.url, "--degraus", "1", "--segundos", "5"], {
    CARGA_SAIDA: dir,
    CARGA_MEMINFO: meminfo(dir, 500 * 1024),
    CARGA_PISO_MB: "1500",
  });
  await s.fechar();
  assert.equal(r.code, 3);
  assert.ok(Date.now() - t0 < 3000);
  assert.match(lerJson(dir).parado, /parado: memória livre abaixo do piso/);
  assert.equal(s.vistos.length, 0);
});

test("carga.sh recusa fora da janela e roda dentro dela", async () => {
  const s = await servidor();
  const dir = tmp();
  const env = { CARGA_SAIDA: dir, CARGA_MEMINFO: meminfo(dir, 8000000), CARGA_LOCK: path.join(dir, "lock") };
  const args = [SH, "--alvo", s.url, "--degraus", "1", "--segundos", "0.3"];
  const fora = await rodar("bash", args, { ...env, CARGA_HORA: "14" });
  assert.equal(fora.code, 2);
  assert.match(fora.err, /fora da janela/);
  assert.equal(s.vistos.length, 0);
  const dentro = await rodar("bash", args, { ...env, CARGA_HORA: "3" });
  await s.fechar();
  assert.equal(dentro.code, 0, dentro.err);
  assert.ok(s.vistos.length > 0);
});

test("cenário de arquivo é usado (método e corpo)", async () => {
  const s = await servidor();
  const dir = tmp();
  const cen = path.join(dir, "cenario.mjs");
  fs.writeFileSync(
    cen,
    `export function montar(i) { return { method: "POST", path: "/x", headers: { "content-type": "application/json" }, body: JSON.stringify({ i: "um" }) }; }\n`,
  );
  const r = await rodar("node", [MJS, "--alvo", s.url, "--segundos", "0.3", "--cenario", cen], {
    CARGA_SAIDA: dir,
    CARGA_MEMINFO: meminfo(dir, 8000000),
  });
  await s.fechar();
  assert.equal(r.code, 0, r.err);
  assert.ok(s.vistos.length > 0);
  assert.ok(s.vistos.every((v) => v.method === "POST" && v.url === "/x" && v.body === '{"i":"um"}'));
});

test("redirect para outro servidor local não é seguido", async () => {
  const fora = await servidor();
  const redir = http.createServer((req, res) => {
    res.statusCode = 302;
    res.setHeader("location", `${fora.url}/fora`);
    res.end();
  });
  await new Promise((r) => redir.listen(0, "127.0.0.1", r));
  const dir = tmp();
  const r = await rodar("node", [MJS, "--alvo", `http://127.0.0.1:${redir.address().port}`, "--segundos", "0.3"], {
    CARGA_SAIDA: dir,
    CARGA_MEMINFO: meminfo(dir, 8000000),
  });
  await new Promise((x) => redir.close(x));
  await fora.fechar();
  assert.equal(r.code, 0, r.err);
  assert.equal(fora.vistos.length, 0);
  assert.ok(lerJson(dir).degraus[0].status["302"] > 0);
});

test("CARGA_PISO_MB inválido recusa com 2", async () => {
  const s = await servidor();
  const dir = tmp();
  for (const v of ["abc", "1.5G", "-1", ""]) {
    const r = await rodar("node", [MJS, "--alvo", s.url, "--segundos", "0.3"], {
      CARGA_SAIDA: dir,
      CARGA_MEMINFO: meminfo(dir, 8000000),
      CARGA_PISO_MB: v,
    });
    assert.equal(r.code, 2, `valor ${v}`);
  }
  await s.fechar();
  assert.equal(s.vistos.length, 0);
});

test("cabeçalho host do cenário é descartado", async () => {
  const hosts = [];
  const srv = http.createServer((req, res) => {
    hosts.push(req.headers.host);
    res.end("ok");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const dir = tmp();
  const cen = path.join(dir, "c.mjs");
  fs.writeFileSync(cen, `export function montar() { return { path: "/", headers: { Host: "cliente.gfbdigital.com.br" } }; }\n`);
  const r = await rodar("node", [MJS, "--alvo", `http://127.0.0.1:${srv.address().port}`, "--segundos", "0.3", "--cenario", cen], {
    CARGA_SAIDA: dir,
    CARGA_MEMINFO: meminfo(dir, 8000000),
  });
  await new Promise((x) => srv.close(x));
  assert.equal(r.code, 0, r.err);
  assert.ok(hosts.length > 0 && hosts.every((h) => h.startsWith("127.0.0.1:")));
});

test("cenário que sai do host para a carga e o servidor não recebe nada", async () => {
  const s = await servidor();
  const dir = tmp();
  const cen = path.join(dir, "fora.mjs");
  fs.writeFileSync(cen, `export function montar() { return { path: "//outro.example/x" }; }\n`);
  const t0 = Date.now();
  const r = await rodar("node", [MJS, "--alvo", s.url, "--segundos", "20", "--cenario", cen], {
    CARGA_SAIDA: dir,
    CARGA_MEMINFO: meminfo(dir, 8000000),
  });
  await s.fechar();
  assert.equal(r.code, 3, r.err);
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(s.vistos.length, 0);
  const rel = lerJson(dir);
  assert.match(rel.parado, /fora do alvo/);
  assert.equal(rel.degraus[0].erros_rede, 0);
});

test("cenário que lança erro para a carga com motivo gravado", async () => {
  const s = await servidor();
  const dir = tmp();
  const cen = path.join(dir, "quebra.mjs");
  fs.writeFileSync(cen, `export function montar() { return undefined; }\n`);
  const r = await rodar("node", [MJS, "--alvo", s.url, "--segundos", "20", "--cenario", cen], {
    CARGA_SAIDA: dir,
    CARGA_MEMINFO: meminfo(dir, 8000000),
  });
  await s.fechar();
  assert.equal(r.code, 3, r.err);
  assert.equal(s.vistos.length, 0);
  assert.match(lerJson(dir).parado, /cenário falhou/);
});
