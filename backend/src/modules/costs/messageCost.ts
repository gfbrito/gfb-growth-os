/**
 * V3.13b (C2): soma de mensagens por cliente, mês e categoria e custo estimado pelas tarifas de cost_rates (C1).
 * Puro: sem banco e sem env. Dinheiro em micro-unidades inteiras (BigInt), nunca em ponto flutuante.
 * Só conta mensagem com preço conhecido; cobrável nulo (incerto) e dia sem tarifa são avisados, nunca inventados.
 */
import { rateAt, type CostRate } from "./costRates.js";

export interface LinhaMedidor {
  clientId: string;
  /** AAAA-MM-DD (UTC) do dia da mensagem. */
  dia: string;
  category: string;
  billable: boolean | null;
  n: number;
}

export interface CategoriaCusto {
  category: string;
  cobraveis: number;
  naoCobraveis: number;
  incertos: number;
  /** Decimal em texto (ex.: "1.250000"); nulo se nenhum dia cobrável teve tarifa. */
  custo: string | null;
  /** Há mensagem cobrável em dia sem tarifa vigente: o custo está incompleto. */
  semTarifa: boolean;
}

export interface CustoCliente {
  clientId: string;
  currency: string;
  mensagens: number;
  categorias: CategoriaCusto[];
  /** Soma dos custos conhecidos; incompleto se alguma categoria tem semTarifa. */
  total: string;
  completo: boolean;
}

const MICROS = 1_000_000n;

/** "0.0625" -> 62500n. Mais de 6 casas é cortado (a coluna tem 6). */
export function paraMicros(decimal: string): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(decimal.trim());
  if (!m) throw new Error("valor de tarifa inválido");
  return BigInt(m[1]) * MICROS + BigInt((m[2] ?? "").padEnd(6, "0").slice(0, 6));
}

export function microsParaTexto(v: bigint): string {
  return `${v / MICROS}.${(v % MICROS).toString().padStart(6, "0")}`;
}

export function mesValido(mes: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(mes);
}

/** [início, fim) do mês AAAA-MM em datas AAAA-MM-DD (UTC). */
export function limitesDoMes(mes: string): { inicio: string; fim: string } {
  if (!mesValido(mes)) throw new Error("mês inválido (esperado AAAA-MM)");
  const [a, m] = mes.split("-").map(Number);
  const prox = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
  return { inicio: `${mes}-01`, fim: `${prox}-01` };
}

export function somarCustos(
  linhas: readonly LinhaMedidor[],
  tarifas: readonly CostRate[],
  opcoes: { provider: string; country: string; currency: string },
): CustoCliente[] {
  type Acc = { cobraveis: number; naoCobraveis: number; incertos: number; micros: bigint; comTarifa: boolean; semTarifa: boolean };
  const porCliente = new Map<string, Map<string, Acc>>();
  for (const l of linhas) {
    const cats = porCliente.get(l.clientId) ?? new Map<string, Acc>();
    porCliente.set(l.clientId, cats);
    const a = cats.get(l.category) ?? { cobraveis: 0, naoCobraveis: 0, incertos: 0, micros: 0n, comTarifa: false, semTarifa: false };
    cats.set(l.category, a);
    if (l.billable === false) { a.naoCobraveis += l.n; continue; }
    if (l.billable === null) { a.incertos += l.n; continue; }
    a.cobraveis += l.n;
    const t = rateAt(tarifas, { provider: opcoes.provider, category: l.category, country: opcoes.country, currency: opcoes.currency, at: l.dia });
    if (!t) { a.semTarifa = true; continue; }
    a.comTarifa = true;
    a.micros += paraMicros(t.amount) * BigInt(l.n);
  }
  return [...porCliente.entries()]
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .map(([clientId, cats]) => {
      const categorias = [...cats.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([category, a]): CategoriaCusto => ({
        category, cobraveis: a.cobraveis, naoCobraveis: a.naoCobraveis, incertos: a.incertos,
        custo: a.comTarifa || a.cobraveis === 0 ? microsParaTexto(a.micros) : null,
        semTarifa: a.semTarifa,
      }));
      const total = [...cats.values()].reduce((s, a) => s + a.micros, 0n);
      const mensagens = categorias.reduce((s, c) => s + c.cobraveis + c.naoCobraveis + c.incertos, 0);
      return { clientId, currency: opcoes.currency, mensagens, categorias, total: microsParaTexto(total), completo: categorias.every((c) => !c.semTarifa && c.incertos === 0) };
    });
}
