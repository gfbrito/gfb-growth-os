// Testes do scripts/inventario-webhooks.mjs com servidor falso em 127.0.0.1 (sem rede de fora).
// Rodar: node --test scripts/inventario-webhooks.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./inventario-webhooks.mjs", import.meta.url));
const CHAVE = "fake-key-inventario-0000000000";
const TOKEN_CHIP = "tok-chip-9f8e7d";
const NUM_CHEIO = "5511987653763";
const pedidos = [];
let srv, base;

before(async () => {
  srv = http.createServer((req, res) => {
    pedidos.push({ m: req.method, p: req.url, k: req.headers.apikey });
    const json = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
    if (req.url === "/instance/all") {
      return json({ message: "ok", data: [
        { id: "1", name: "chip-a", token: TOKEN_CHIP, jid: `${NUM_CHEIO}:12@s.whatsapp.net`, connected: true,
          webhook: "https://api.gfb.test/api/whatsapp/inbound-webhook?token=abc", events: "MESSAGE,CONNECTION" },
        { id: "2", name: "chip-b", token: TOKEN_CHIP, jid: "5511900001111@s.whatsapp.net", connected: false,
          webhook: "https://grupos.test/hook", events: "MESSAGE" },
      ] });
    }
    if (req.url === "/instance/fetchInstances") {
      return json([{ name: "evo-1", connectionStatus: "open", ownerJid: "5511912342222@s.whatsapp.net", token: TOKEN_CHIP }]);
    }
    if (req.url === "/webhook/find/evo-1") return json({ url: "https://user:senha@api.gfb.test/x?token=abc", events: ["MESSAGES_UPSERT"] });
    res.statusCode = 404; res.end("nao");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => srv.close());

function rodar(env, args = []) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

const ENV = () => ({
  EVOGO_URL: base, EVOGO_ADMIN_KEY: CHAVE, EVOLUTION_URL: base, EVOLUTION_KEY: CHAVE,
  EVOGO_GLOBAL_WEBHOOK: "https://grupos.test/global?k=abc",
  GOS_WEBHOOK_HOSTS: "api.gfb.test", GRUPOS_WEBHOOK_HOSTS: "grupos.test",
});

test("tabela traz final, url sem query, sistema pelo host e marca D26", async () => {
  const r = await rodar(ENV());
  assert.equal(r.code, 0);
  assert.match(r.out, /\| evogo \| chip-a \| 3763 \| sim \| https:\/\/api\.gfb\.test\/api\/whatsapp\/inbound-webhook \| growthos \|/);
  assert.match(r.out, /compartilhado com o Grupos \(D26\)/);
  assert.match(r.out, /\| evogo \| chip-b \| 1111 \| não \| https:\/\/grupos\.test\/hook \| grupos \|/);
  assert.match(r.out, /\| evolution \| evo-1 \| 2222 \| sim \| https:\/\/api\.gfb\.test\/x \| growthos \|/);
  assert.match(r.out, /URL global da EvoGo: https:\/\/grupos\.test\/global \| quem recebe: grupos/);
});

test("saída (texto e json) não vaza token, apikey, número inteiro nem query", async () => {
  for (const args of [[], ["--json"]]) {
    const r = await rodar(ENV(), args);
    const tudo = r.out + r.err;
    for (const proibido of [TOKEN_CHIP, CHAVE, NUM_CHEIO, "abc", "senha"]) assert.ok(!tudo.includes(proibido), `vazou ${proibido}`);
  }
  const j = JSON.parse((await rodar(ENV(), ["--json"])).out);
  assert.equal(j.linhas.length, 3);
});

test("só GET, só nos caminhos de leitura, com apikey", async () => {
  pedidos.length = 0;
  await rodar(ENV());
  assert.ok(pedidos.length >= 3);
  const ok = new Set(["/instance/all", "/instance/fetchInstances", "/webhook/find/evo-1"]);
  for (const p of pedidos) {
    assert.equal(p.m, "GET");
    assert.ok(ok.has(p.p), p.p);
    assert.equal(p.k, CHAVE);
  }
});

test("servidor fora do ar: código 0 e não lido; url sem esquema: código 2", async () => {
  const fora = { ...ENV(), EVOGO_URL: "http://127.0.0.1:1", EVOLUTION_URL: "http://127.0.0.1:1" };
  const r = await rodar(fora);
  assert.equal(r.code, 0);
  assert.match(r.out, /não lido/);
  const ruim = await rodar({ ...ENV(), EVOGO_URL: "127.0.0.1:9" });
  assert.equal(ruim.code, 2);
});

test("sem variáveis: avisa que pulou os dois servidores e sai com 0", async () => {
  const r = await rodar({});
  assert.equal(r.code, 0);
  assert.match(r.out, /EvoGo pulada/);
  assert.match(r.out, /Evolution pulada/);
});

test("código-fonte: um único fetch, só GET, sem rota de escrita", () => {
  const src = fs.readFileSync(SCRIPT, "utf8");
  assert.equal((src.match(/\bfetch\(/g) || []).length, 1);
  const metodos = [...src.matchAll(/method:\s*["'`](\w+)["'`]/g)].map((m) => m[1]);
  assert.deepEqual(metodos, ["GET"]);
  for (const rota of ["/webhook/set", "/instance/create", "/instance/delete", "/instance/connect", "/send/"]) {
    assert.ok(!src.includes(rota), rota);
  }
});
