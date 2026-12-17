/**
 * 1.12 (ressalva 1 da revisão): o FetchLike de produção da mídia recebida, contra SSRF.
 *
 * - Só https, porta 443, sem IP literal no host (a lista de hosts também recusa IP literal).
 * - O DNS é resolvido UMA vez, dentro do `lookup` que o próprio socket usa: a resposta é conferida e o IP
 *   conferido é o IP da conexão (fixado). Não existe "resolve para checar e resolve de novo para conectar",
 *   então DNS rebinding não troca o destino entre a checagem e a conexão.
 * - Recusa a resposta inteira se QUALQUER endereço for privado, loopback, link-local, CGNAT, multicast,
 *   reservado, ULA, site-local, IPv4 mapeado em IPv6, NAT64, 6to4 ou Teredo.
 * - Nunca segue redirect (o pedido HTTP do node não segue) e o Authorization não sai do host pedido.
 * - Erros só com código (MidiaErro); nada vai para log.
 *
 * Sem banco, sem env.ts e sem logger.
 */
import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import type { IncomingMessage } from "node:http";
import { MidiaErro, type FetchLike, type RespostaLike } from "./inboundMedia.js";

export type Endereco = { address: string; family: 4 | 6 };
export type Resolver = (host: string) => Promise<Endereco[]>;

// Duas listas: na mesma BlockList uma regra IPv6 ::ffff:0:0/96 também casaria todo IPv4.
const BLOQUEADOS_V4 = new net.BlockList();
const BLOQUEADOS_V6 = new net.BlockList();
for (const [rede, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) BLOQUEADOS_V4.addSubnet(rede, bits, "ipv4");
for (const [rede, bits] of [
  ["::", 96], ["::ffff:0:0:0", 96], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64],
  ["2001::", 32], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) BLOQUEADOS_V6.addSubnet(rede, bits, "ipv6");

/** Endereço que a mídia recebida nunca pode acessar. Texto que não é IP também conta como proibido. */
export function ipProibido(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return BLOQUEADOS_V4.check(ip, "ipv4");
  if (v === 6) {
    const s = ip.toLowerCase().split("%")[0];
    // IPv4 mapeado na forma com ponto (::ffff:127.0.0.1): sempre recusado, como a faixa ::ffff:0:0/96
    if (/^(0{0,4}:){0,5}:?ffff:\d+\.\d+\.\d+\.\d+$/.test(s) || /^::(\d+\.){3}\d+$/.test(s)) return true;
    return BLOQUEADOS_V6.check(s, "ipv6");
  }
  return true;
}

export const resolverDoSistema: Resolver = async (host) => {
  const r = await dns.promises.lookup(host, { all: true, verbatim: true });
  return r.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
};

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | Endereco[], family?: number) => void;
export type LookupFn = (host: string, opts: { all?: boolean } | number | undefined, cb: LookupCb) => void;

/**
 * `lookup` para o socket: resolve uma vez, recusa se qualquer endereço for proibido e devolve só o primeiro
 * (o IP fixado da conexão). Erro de IP proibido sai como MidiaErro("ip_proibido").
 */
export function lookupSeguro(resolver: Resolver = resolverDoSistema): LookupFn {
  return (host, opts, cb) => {
    const todos = typeof opts === "object" && opts !== null && opts.all === true;
    resolver(host).then(
      (lista) => {
        if (!lista.length) return cb(Object.assign(new MidiaErro("rede"), { code: "ENOTFOUND" }), todos ? [] : "", 0);
        if (lista.some((a) => ipProibido(a.address))) return cb(new MidiaErro("ip_proibido") as NodeJS.ErrnoException, todos ? [] : "", 0);
        const fixo = lista[0];
        if (todos) cb(null, [fixo]);
        else cb(null, fixo.address, fixo.family);
      },
      () => cb(Object.assign(new MidiaErro("rede"), { code: "ENOTFOUND" }), todos ? [] : "", 0),
    );
  };
}

/** Teto da resposta JSON da Graph. */
const JSON_MAX = 256 * 1024;

export type RequestFn = (opts: https.RequestOptions, cb: (res: IncomingMessage) => void) => { on(ev: "error", fn: (e: Error) => void): unknown; end(): void };

export interface DepsRede {
  resolver?: Resolver;
  /** Injetável para teste; padrão https.request. */
  request?: RequestFn;
}

function resposta(res: IncomingMessage): RespostaLike {
  return {
    status: res.statusCode ?? 0,
    headers: {
      get(n: string) {
        const v = res.headers[n.toLowerCase()];
        return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
      },
    },
    body: res,
    async json() {
      const partes: Buffer[] = [];
      let total = 0;
      for await (const p of res) {
        total += (p as Buffer).length;
        if (total > JSON_MAX) {
          res.destroy();
          throw new MidiaErro("resposta_invalida");
        }
        partes.push(p as Buffer);
      }
      return JSON.parse(Buffer.concat(partes).toString("utf8"));
    },
    cancelar() {
      res.destroy();
    },
  };
}

/** FetchLike de produção. */
export function fetchSeguro(deps: DepsRede = {}): FetchLike {
  const lookup = lookupSeguro(deps.resolver);
  const request: RequestFn = deps.request ?? (https.request as unknown as RequestFn);
  return (raw, init) =>
    new Promise<RespostaLike>((resolve, reject) => {
      let u: URL;
      try {
        u = new URL(raw);
      } catch {
        return reject(new MidiaErro("host_nao_permitido"));
      }
      if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return reject(new MidiaErro("host_nao_permitido"));
      const host = u.hostname.replace(/^\[|\]$/g, "");
      // IP literal não passa pelo lookup do socket: recusado aqui, sempre
      if (net.isIP(host)) return reject(new MidiaErro("ip_proibido"));
      if (init.redirect !== "manual") return reject(new MidiaErro("redirect"));
      const req = request(
        {
          protocol: "https:",
          hostname: host,
          servername: host,
          port: 443,
          path: `${u.pathname}${u.search}`,
          method: "GET",
          headers: { ...init.headers, "accept-encoding": "identity" },
          lookup: lookup as unknown as https.RequestOptions["lookup"],
          agent: false,
          signal: init.signal,
        },
        (res) => resolve(resposta(res)),
      );
      req.on("error", (e) => {
        const causa = (e as { cause?: unknown }).cause;
        if (e instanceof MidiaErro) return reject(e);
        if (causa instanceof MidiaErro) return reject(causa);
        reject(e);
      });
      req.end();
    });
}
