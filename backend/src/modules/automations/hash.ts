/**
 * Hash estável do grafo normalizado (IG.8/a) e cálculo dos alvos de cobertura da simulação.
 * Puro, sem banco e sem relógio.
 */
import { createHash } from "node:crypto";
import type { Aresta, Grafo, No } from "./graph.js";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function ordenarChaves(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(ordenarChaves);
  if (valor && typeof valor === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(valor as Record<string, unknown>).sort(cmp)) {
      const v = (valor as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = ordenarChaves(v);
    }
    return out;
  }
  return valor;
}

/**
 * Forma canônica do grafo: palavras do gatilho sem espaços nas pontas, únicas e ordenadas; posts do gatilho
 * (IG.poll) únicos e ordenados, sempre que o campo existir (mesmo vazio: lista vazia explícita amplia o gatilho e é
 * outro comportamento); grafo sem o campo (os antigos) mantém o hash de antes;
 * nós ordenados por id (mantendo a ordem visível de `opcoes` em nós de botões);
 * arestas ordenadas por (de, rotulo, para); chaves de objeto ordenadas.
 */
export function normalizarGrafo(grafo: Grafo): Grafo {
  const palavras = [...new Set((grafo.gatilho?.palavras ?? []).map((p) => p.trim()))].sort(cmp);
  const temMidias = Array.isArray(grafo.gatilho?.midias);
  const midias = [...new Set((temMidias ? grafo.gatilho.midias! : []).map((m) => String(m).trim()))].sort(cmp);
  const nos = [...(grafo.nos ?? [])]
    .sort((a, b) => cmp(a.id, b.id))
    .map((n) => ordenarChaves(n) as No);
  const arestas = [...(grafo.arestas ?? [])]
    .map((a): Aresta => ({ de: a.de, para: a.para, rotulo: a.rotulo }))
    .sort((a, b) => cmp(a.de, b.de) || cmp(a.rotulo, b.rotulo) || cmp(a.para, b.para));

  return ordenarChaves({
    schemaVersion: grafo.schemaVersion,
    id: grafo.id,
    gatilho: temMidias ? { tipo: grafo.gatilho.tipo, palavras, midias } : { tipo: grafo.gatilho.tipo, palavras },
    inicio: grafo.inicio,
    nos,
    arestas,
  }) as Grafo;
}

/** JSON determinístico (chaves ordenadas) sobre o valor já normalizado. */
export function canonicalJson(valor: unknown): string {
  return JSON.stringify(ordenarChaves(valor));
}

/** SHA-256 hex (64 caracteres) do grafo normalizado. */
export function hashGrafo(grafo: Grafo): string {
  return createHash("sha256").update(canonicalJson(normalizarGrafo(grafo)), "utf8").digest("hex");
}

export interface AlvosCobertura {
  nosEnvio: string[];
  ramosBotoes: string[];
}

/**
 * Nós de envio (`sideEffect === "envio"`) e ramos de botão (`nodeId:opcao`) alcançáveis a partir
 * de `grafo.inicio`. Usado para verificar se a simulação cobriu o fluxo antes de ativar (L907 e).
 */
export function alvosCobertura(grafo: Grafo): AlvosCobertura {
  const porId = new Map<string, No>(grafo.nos.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const a of grafo.arestas) {
    const lista = adj.get(a.de) ?? [];
    lista.push(a.para);
    adj.set(a.de, lista);
  }

  const visitados = new Set<string>();
  const fila: string[] = [];
  if (porId.has(grafo.inicio)) {
    visitados.add(grafo.inicio);
    fila.push(grafo.inicio);
  }
  while (fila.length > 0) {
    const atual = fila.shift()!;
    for (const prox of adj.get(atual) ?? []) {
      if (!visitados.has(prox) && porId.has(prox)) {
        visitados.add(prox);
        fila.push(prox);
      }
    }
  }

  const nosEnvio: string[] = [];
  const ramosBotoes: string[] = [];
  for (const id of visitados) {
    const no = porId.get(id)!;
    if (no.sideEffect === "envio") nosEnvio.push(no.id);
    if (no.tipo === "botoes") {
      for (const opcao of no.opcoes) ramosBotoes.push(`${no.id}:${opcao}`);
    }
  }

  return {
    nosEnvio: nosEnvio.sort(cmp),
    ramosBotoes: ramosBotoes.sort(cmp),
  };
}
