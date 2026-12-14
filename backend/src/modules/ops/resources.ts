/**
 * Recursos do processo e metas da seção 3.0 para o /health/ready (0.19b).
 * Cada leitura devolve null se falhar; nenhuma lança.
 */
import { monitorEventLoopDelay } from "node:perf_hooks";
import { statfs } from "node:fs/promises";
import { resolve } from "node:path";
import v8 from "node:v8";
import { env } from "../../config/env.js";

const MB = 1024 * 1024;

// Limites das metas (plano, seção 3.0 e L798).
export const META_FILA_S = 1800; // L736: crítico quando a linha mais velha espera 30 min
export const META_HEAP_PCT = 80; // L798: heap acima de 80% do teto
export const META_LOOP_P99_MS = 200; // L798: atraso do loop acima de 200 ms
export const META_DISCO_PCT = 80; // L351 e L1740: disco a 80%
export const META_POOL_CONEXOES = 25; // L736-752: no máximo 25 conexões somadas

export interface Memoria { rssMb: number; heapUsedMb: number; heapLimitMb: number; heapPct: number }
export interface Loop { p99Ms: number; maxMs: number }
export interface Pool { conexoes: number; limite: number | null }
export interface Disco { usadoPct: number; livreMb: number }
export interface Recursos { memoria: Memoria | null; loop: Loop | null; pool: Pool | null; disco: Disco | null }
export interface Meta { nome: string; valor: number | null; limite: number; estourada: boolean }

const round1 = (n: number) => Math.round(n * 10) / 10;

export function memoria(): Memoria | null {
  try {
    const m = process.memoryUsage();
    const limite = v8.getHeapStatistics().heap_size_limit;
    return {
      rssMb: round1(m.rss / MB),
      heapUsedMb: round1(m.heapUsed / MB),
      heapLimitMb: round1(limite / MB),
      heapPct: round1((m.heapUsed / limite) * 100),
    };
  } catch {
    return null;
  }
}

// Ligado uma vez ao carregar o módulo.
const atrasoLoop = monitorEventLoopDelay({ resolution: 20 });
atrasoLoop.enable();

/** Janela = tempo desde a última chamada: cada leitura zera o histograma (o Node descarta a primeira amostra depois do zero). */
export function loop(): Loop | null {
  try {
    const r = atrasoLoop.count > 0 ? { p99Ms: atrasoLoop.percentile(99) / 1e6, maxMs: atrasoLoop.max / 1e6 } : { p99Ms: 0, maxMs: 0 };
    atrasoLoop.reset();
    return { p99Ms: round1(r.p99Ms), maxMs: round1(r.maxMs) };
  } catch {
    return null;
  }
}

/**
 * Conexões abertas no banco pelo usuário atual. INFERÊNCIA: conta também outras conexões
 * do mesmo usuário (ensaio, psql), então é teto, não medida exata do pool.
 */
/** `prazo` é o limite de tempo de quem chama (o /health/ready usa 3 s, como o resto). */
export type Prazo = <T>(p: Promise<T>) => Promise<T>;
const semPrazo: Prazo = (p) => p;

export async function pool(db: { $queryRaw: (...a: any[]) => Promise<unknown> }, prazo: Prazo = semPrazo): Promise<Pool | null> {
  try {
    const rows = (await prazo(
      db.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user`
    )) as Array<{ n: number }>;
    const n = Number(rows?.[0]?.n);
    if (!Number.isFinite(n)) return null;
    return { conexoes: n, limite: env.DB_CONNECTION_LIMIT ?? null };
  } catch {
    return null;
  }
}

/** Disco do volume da mídia (a pasta que cresce). Caminho inexistente = null. */
export async function disco(caminho: string = env.STORAGE_LOCAL_PATH): Promise<Disco | null> {
  try {
    const s = await statfs(resolve(caminho));
    const total = s.blocks * s.bsize;
    if (!total) return null;
    const livre = s.bavail * s.bsize;
    return { usadoPct: round1(((total - livre) / total) * 100), livreMb: Math.round(livre / MB) };
  } catch {
    return null;
  }
}

export async function lerRecursos(db: { $queryRaw: (...a: any[]) => Promise<unknown> }, prazo: Prazo = semPrazo): Promise<Recursos> {
  const [p, d] = await Promise.all([pool(db, prazo), disco()]);
  return { memoria: memoria(), loop: loop(), pool: p, disco: d };
}

export interface NumerosMetas {
  filaIdadeS: number | null;
  heapPct: number | null;
  loopP99Ms: number | null;
  discoUsadoPct: number | null;
  poolConexoes: number | null;
}

/** Pura. Número null = meta não estourada, valor null. */
export function avaliarMetas(n: NumerosMetas): Meta[] {
  const m = (nome: string, valor: number | null, limite: number): Meta => ({ nome, valor, limite, estourada: valor != null && valor >= limite });
  return [
    m("fila", n.filaIdadeS, META_FILA_S),
    m("heap", n.heapPct, META_HEAP_PCT),
    m("loop", n.loopP99Ms, META_LOOP_P99_MS),
    m("disco", n.discoUsadoPct, META_DISCO_PCT),
    m("pool", n.poolConexoes, META_POOL_CONEXOES),
  ];
}
