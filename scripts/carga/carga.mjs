#!/usr/bin/env node
// Gerador de carga em Node puro. Só fala com 127.0.0.1 ou localhost (D53).
// Uso: carga.mjs --alvo <url> --degraus 1,5,10 --segundos 10 [--cenario arq.mjs]
// Ambiente: CARGA_SAIDA (padrão /root/backups/carga), CARGA_MEMINFO (padrão /proc/meminfo), CARGA_PISO_MB (1500).
// Saída: 0 ok, 2 uso ou alvo recusado, 3 parado pelo piso de memória.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { monitorEventLoopDelay } from "node:perf_hooks";

const HOSTS_OK = new Set(["127.0.0.1", "localhost"]);
const MOTIVO_HOST = "parado: o cenário apontou para fora do alvo";
const MOTIVO_CENARIO = "parado: o cenário falhou ao montar a requisição";
const MOTIVO_PISO = "parado: memória livre abaixo do piso";

function falha(msg, codigo = 2) {
  console.error(msg);
  process.exit(codigo);
}

export function lerArgs(argv) {
  const a = { alvo: "", degraus: [1], segundos: 10, cenario: "" };
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (v === undefined) throw new Error(`falta valor para ${k}`);
    if (k === "--alvo") a.alvo = v;
    else if (k === "--cenario") a.cenario = v;
    else if (k === "--segundos") a.segundos = Number(v);
    else if (k === "--degraus") a.degraus = v.split(",").map(Number);
    else throw new Error(`opção desconhecida: ${k}`);
  }
  if (!a.alvo) throw new Error("falta --alvo");
  if (!(a.segundos > 0)) throw new Error("--segundos deve ser maior que zero");
  if (!a.degraus.length || a.degraus.some((n) => !Number.isInteger(n) || n < 1)) {
    throw new Error("--degraus deve ser uma lista de inteiros maiores que zero");
  }
  return a;
}

// Devolve a URL base se o alvo é local; senão lança.
export function alvoLocal(texto) {
  let u;
  try {
    u = new URL(texto);
  } catch {
    throw new Error("alvo inválido");
  }
  if (!["http:", "https:"].includes(u.protocol) || !HOSTS_OK.has(u.hostname)) {
    throw new Error("alvo recusado: só 127.0.0.1 ou localhost");
  }
  return u;
}

export function memDisponivelMb(arquivo) {
  const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(fs.readFileSync(arquivo, "utf8"));
  if (!m) throw new Error("MemAvailable não encontrado");
  return Math.floor(Number(m[1]) / 1024);
}

export function percentil(ordenado, p) {
  if (!ordenado.length) return 0;
  const i = Math.min(ordenado.length - 1, Math.ceil((p / 100) * ordenado.length) - 1);
  return ordenado[Math.max(0, i)];
}

function semHost(h) {
  const o = {};
  for (const [k, v] of Object.entries(h || {})) {
    if (!["host", ":authority"].includes(k.toLowerCase())) o[k] = v;
  }
  return o;
}

async function degrau(base, conc, segundos, montar, parar) {
  const lat = [];
  const status = {};
  let erros = 0;
  let n = 0;
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const fim = Date.now() + segundos * 1000;
  const worker = async () => {
    while (Date.now() < fim && !parar.motivo) {
      let r;
      let url;
      try {
        r = montar(n++);
        url = new URL(r.path || "/", base);
      } catch {
        parar.motivo = MOTIVO_CENARIO;
        parar.ctl.abort();
        return;
      }
      // Caminho de cenário não pode levar para outro host: para a carga toda.
      if (url.host !== base.host) {
        parar.motivo = MOTIVO_HOST;
        parar.ctl.abort();
        return;
      }
      const t0 = performance.now();
      try {
        // Sem seguir redirect (um 3xx não pode levar a carga para outro host) e sem cabeçalho host do cenário.
        const res = await fetch(url, {
          method: r.method || "GET",
          headers: semHost(r.headers),
          body: r.body,
          redirect: "manual",
          signal: AbortSignal.any([AbortSignal.timeout(10000), parar.ctl.signal]),
        });
        await res.arrayBuffer();
        lat.push(performance.now() - t0);
        status[res.status] = (status[res.status] || 0) + 1;
      } catch {
        erros++;
      }
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  loop.disable();
  lat.sort((x, y) => x - y);
  const ms = (v) => Math.round(v * 100) / 100;
  return {
    concorrencia: conc,
    total: lat.length + erros,
    status,
    erros_rede: erros,
    p50_ms: ms(percentil(lat, 50)),
    p95_ms: ms(percentil(lat, 95)),
    p99_ms: ms(percentil(lat, 99)),
    atraso_loop_p99_ms: ms(loop.percentile(99) / 1e6),
    atraso_loop_max_ms: ms(loop.max / 1e6),
  };
}

export function tabela(rel) {
  const l = [
    `# Carga em ${rel.alvo}`,
    "",
    `Início: ${rel.inicio}. ${rel.parado ? rel.parado : "Terminou sem parar."}`,
    "",
    "| Conc. | Total | Status | Erros de rede | p50 ms | p95 ms | p99 ms | Atraso do loop p99 ms | Memória livre MB |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const d of rel.degraus) {
    const st = Object.entries(d.status).map(([k, v]) => `${k}:${v}`).join(" ") || "-";
    l.push(
      `| ${d.concorrencia} | ${d.total} | ${st} | ${d.erros_rede} | ${d.p50_ms} | ${d.p95_ms} | ${d.p99_ms} | ${d.atraso_loop_p99_ms} | ${d.mem_livre_mb} |`,
    );
  }
  return l.join("\n") + "\n";
}

async function main() {
  let a;
  let base;
  try {
    a = lerArgs(process.argv.slice(2));
    base = alvoLocal(a.alvo);
  } catch (e) {
    falha(e.message);
  }
  const meminfo = process.env.CARGA_MEMINFO || "/proc/meminfo";
  const piso = Number(process.env.CARGA_PISO_MB ?? 1500);
  if (!Number.isFinite(piso) || piso < 0 || process.env.CARGA_PISO_MB === "") {
    falha("CARGA_PISO_MB inválido: use um número maior ou igual a zero");
  }
  const saida = process.env.CARGA_SAIDA || "/root/backups/carga";
  let montar = () => ({ method: "GET", path: "/health" });
  if (a.cenario) {
    const mod = await import(pathToFileURL(path.resolve(a.cenario)).href);
    if (typeof mod.montar !== "function") falha("cenário sem a função montar(i)");
    montar = mod.montar;
  }

  const parar = { motivo: "", ctl: new AbortController() };
  let memMb = 0;
  let memMin = Infinity;
  const olhar = () => {
    try {
      memMb = memDisponivelMb(meminfo);
    } catch (e) {
      parar.motivo = `parado: não consegui ler a memória (${e.message})`;
      parar.ctl.abort();
      return;
    }
    memMin = Math.min(memMin, memMb);
    if (memMb < piso) parar.motivo = MOTIVO_PISO;
    if (parar.motivo) parar.ctl.abort();
  };
  olhar();
  const timer = setInterval(olhar, 1000);

  const rel = { alvo: base.origin, inicio: new Date().toISOString(), piso_mb: piso, parado: "", degraus: [] };
  for (const conc of a.degraus) {
    if (parar.motivo) break;
    memMin = memMb;
    const d = await degrau(base, conc, a.segundos, montar, parar);
    d.mem_livre_mb = memMin;
    rel.degraus.push(d);
  }
  clearInterval(timer);
  rel.parado = parar.motivo;

  fs.mkdirSync(saida, { recursive: true });
  const nome = `carga-${rel.inicio.replace(/[:.]/g, "-")}`;
  fs.writeFileSync(path.join(saida, `${nome}.json`), JSON.stringify(rel, null, 2) + "\n");
  fs.writeFileSync(path.join(saida, `${nome}.md`), tabela(rel));
  console.log(tabela(rel));
  process.exit(parar.motivo ? 3 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
