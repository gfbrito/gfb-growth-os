/**
 * 1.12 (ressalva 1): SSRF no FetchLike de produção, sem rede e sem banco.
 *   cd backend && node --import tsx --test src/modules/media/inboundMedia.rede.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { MidiaErro } from "./inboundMedia.js";
import { fetchSeguro, ipProibido, lookupSeguro, type Endereco, type RequestFn, type Resolver } from "./inboundMedia.rede.js";

const PUBLICO_V4 = "93.184.216.34";
const PUBLICO_V6 = "2606:2800:220:1:248:1893:25c8:1946";
const init = () => ({ method: "GET" as const, headers: { Authorization: "Bearer x" }, redirect: "manual" as const, signal: AbortSignal.timeout(5_000) });

test("IP proibido: IPv4-compatível (::/96) e IPv4-traduzido (::ffff:0:0:0/96), em qualquer grafia", () => {
  for (const ip of [
    "::7f00:1", "::a00:1", "::a9fe:a9fe", "::808:808", "::127.0.0.1", "::10.0.0.1", "::8.8.8.8", "0:0:0:0:0:0:7f00:1",
    "::ffff:0:7f00:1", "::ffff:0:a9fe:a9fe", "::ffff:0:808:808", "0:0:0:0:ffff:0:808:808",
  ]) assert.equal(ipProibido(ip), true, ip);
  // fronteira: um bit acima das faixas continua público
  for (const ip of ["1::1", "::1:0:0", "2a03:2880::1"]) assert.equal(ipProibido(ip), false, ip);
});

test("IP proibido: privado, loopback, link-local, CGNAT, metadados da nuvem e IPv6 equivalentes", () => {
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "fec0::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1",
    "2001:0:4136:e378::1", "não é ip",
  ]) assert.equal(ipProibido(ip), true, ip);
  for (const ip of [PUBLICO_V4, "8.8.8.8", "172.32.0.1", "100.128.0.1", PUBLICO_V6, "2a03:2880:f12f:83:face:b00c:0:25de"]) assert.equal(ipProibido(ip), false, ip);
});

function lookupEm(resolver: Resolver, all: boolean): Promise<{ err: unknown; addr: unknown; family?: number }> {
  return new Promise((res) => lookupSeguro(resolver)("midia.exemplo.com", all ? { all: true } : {}, (err, addr, family) => res({ err, addr, family })));
}

test("lookup: endereço privado é recusado (ip_proibido), nas duas formas de chamada do socket", async () => {
  for (const all of [false, true]) {
    for (const lista of [[{ address: "10.0.0.5", family: 4 }], [{ address: "::1", family: 6 }], [{ address: "169.254.169.254", family: 4 }]] as Endereco[][]) {
      const r = await lookupEm(async () => lista, all);
      assert.ok(r.err instanceof MidiaErro && r.err.codigo === "ip_proibido", JSON.stringify(lista));
    }
  }
});

test("lookup: resposta mista (público + privado) é recusada inteira", async () => {
  const r = await lookupEm(async () => [{ address: PUBLICO_V4, family: 4 }, { address: "127.0.0.1", family: 4 }], false);
  assert.ok(r.err instanceof MidiaErro && r.err.codigo === "ip_proibido");
});

test("lookup: público passa e só o primeiro endereço é devolvido (IP fixado)", async () => {
  const a = await lookupEm(async () => [{ address: PUBLICO_V4, family: 4 }, { address: "8.8.8.8", family: 4 }], false);
  assert.equal(a.err, null);
  assert.equal(a.addr, PUBLICO_V4);
  assert.equal(a.family, 4);
  const b = await lookupEm(async () => [{ address: PUBLICO_V6, family: 6 }], true);
  assert.deepEqual(b.addr, [{ address: PUBLICO_V6, family: 6 }]);
});

/** request falso que imita o socket: chama options.lookup uma vez e "conecta" no IP devolvido. */
function requestFalso(conectados: string[]): RequestFn {
  return (opts, cb) => {
    const req = new EventEmitter() as EventEmitter & { end(): void };
    req.end = () => {
      (opts.lookup as unknown as (h: string, o: object, c: (e: unknown, a: string) => void) => void)(String(opts.hostname), {}, (err, addr) => {
        if (err) return req.emit("error", err);
        conectados.push(addr);
        const res = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: {},
          destroy() {},
          async *[Symbol.asyncIterator]() {},
        });
        cb(res as never);
      });
    };
    return req;
  };
}

test("rebinding: o DNS é resolvido uma vez por conexão e a conexão usa o IP conferido", async () => {
  // 1ª resposta pública, 2ª privada (rebinding). Não há segunda resolução entre a checagem e a conexão.
  const respostas: Endereco[][] = [[{ address: PUBLICO_V4, family: 4 }], [{ address: "127.0.0.1", family: 4 }]];
  let chamadas = 0;
  const resolver: Resolver = async () => respostas[Math.min(chamadas++, respostas.length - 1)];
  const conectados: string[] = [];
  const fetch = fetchSeguro({ resolver, request: requestFalso(conectados) });
  const r = await fetch("https://midia.exemplo.com/a.png", init());
  assert.equal(r.status, 200);
  assert.equal(chamadas, 1, "uma resolução só");
  assert.deepEqual(conectados, [PUBLICO_V4]);
  // A conexão seguinte resolve de novo e cai no endereço privado: recusada antes de conectar.
  await assert.rejects(fetch("https://midia.exemplo.com/a.png", init()), (e: unknown) => e instanceof MidiaErro && e.codigo === "ip_proibido");
  assert.equal(chamadas, 2);
  assert.deepEqual(conectados, [PUBLICO_V4]);
});

test("fetch: IP literal, http, porta e usuário são recusados sem DNS nem conexão", async () => {
  let resolveu = 0;
  const conectados: string[] = [];
  const fetch = fetchSeguro({ resolver: async () => { resolveu++; return [{ address: PUBLICO_V4, family: 4 }]; }, request: requestFalso(conectados) });
  for (const [url, codigo] of [
    ["https://127.0.0.1/a", "ip_proibido"],
    ["https://169.254.169.254/latest/meta-data", "ip_proibido"],
    ["https://[::1]/a", "ip_proibido"],
    ["https://[::ffff:7f00:1]/a", "ip_proibido"],
    ["https://93.184.216.34/a", "ip_proibido"],
    ["http://midia.exemplo.com/a", "host_nao_permitido"],
    ["https://midia.exemplo.com:8443/a", "host_nao_permitido"],
    ["https://u:p@midia.exemplo.com/a", "host_nao_permitido"],
  ] as const) {
    await assert.rejects(fetch(url, init()), (e: unknown) => e instanceof MidiaErro && e.codigo === codigo, url);
  }
  assert.equal(resolveu, 0);
  assert.deepEqual(conectados, []);
});

test("fetch real (sem rede): host que resolve para loopback nunca conecta", async () => {
  const net = await import("node:net");
  let conexoes = 0;
  const srv = net.createServer((s) => { conexoes++; s.destroy(); });
  await new Promise<void>((r) => srv.listen(443, "127.0.0.1", () => r()).on("error", () => r()));
  try {
    const fetch = fetchSeguro({ resolver: async () => [{ address: "127.0.0.1", family: 4 }] });
    await assert.rejects(fetch("https://interno.exemplo.com/a", init()), (e: unknown) => e instanceof MidiaErro && e.codigo === "ip_proibido");
    assert.equal(conexoes, 0);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
