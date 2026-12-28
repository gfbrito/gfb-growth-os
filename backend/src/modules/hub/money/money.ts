/**
 * HUB.4: dinheiro do hub em base única (PLANO_HUB 4.3.1). Funções puras, sem caller até a HUB.3.
 *
 * Bases: MEDIA_NET (mídia que vai ao leilão), GROSS (mídia mais tributos repassados) e INVOICED
 * (documento: recibo, NF, depósito; converte como GROSS).
 *
 * Aritmética: centavos em BigInt e alíquota como texto decimal (até 6 casas). Nenhum `number` entra no cálculo.
 *
 * Arredondamento (o da Meta, conferido no recibo de jan/2026):
 * - cada resultado vai ao centavo mais próximo; meio centavo se afasta do zero (negativo é simétrico: estorno);
 * - o fator usado é a fração exata, nunca o `factorGrossOverNet` de 6 casas (esse é só registro);
 * - `toGross` arredonda o bruto ao centavo; `toMediaNet` arredonda a mídia ao centavo;
 * - `splitTaxes` arredonda cada tributo ao centavo por si; a sobra (`residualCents` = bruto − mídia − tributos)
 *   não é redistribuída e fica em no máximo ⌊(componentes + 1) / 2⌋ centavos;
 * - ida e volta `toGross(toMediaNet(x))`, e a inversa, diferem de x em no máximo 1 centavo.
 *
 * Domínio aceito: alíquota com até 6 casas e fator bruto ÷ mídia até 1,5 (os regimes reais vão de 1,0 a 1,14);
 * fora disso a conversão lança. O teto do fator garante o ±1: o erro do arredondamento da mídia (0,5 centavo)
 * volta multiplicado pelo fator, no máximo 0,75, e o segundo arredondamento não passa de 1 centavo.
 *
 * Fórmula: base = mídia × (1 + PRE) ÷ (1 − IN); bruto = base × (1 + OUT).
 * PRE = sobretaxa que entra na base dos tributos; IN = por dentro; OUT = por fora.
 *
 * Vigência: pela data de competência do gasto no fuso da conta (`competenceDate`); `validTo` é exclusivo.
 * Sem regime aplicável: fator 1,0 com `status: "UNKNOWN"`, que o chamador é obrigado a tratar.
 */

export type Platform = "META" | "GOOGLE";
export type BillingEntity = "FSOB" | "GOOGLE_BR" | "FOREIGN" | "UNKNOWN";
export type MoneyBasis = "MEDIA_NET" | "GROSS" | "INVOICED";
export type RegimeStatus = "CONFIRMED" | "PROVISIONAL" | "UNKNOWN";

export interface TaxComponent {
  name: string;
  /** Decimal em texto: "0.0165" = 1,65%. */
  rate: string;
  side: "PRE" | "IN" | "OUT";
}

export interface TaxRegime {
  id: string;
  platform: Platform;
  billingEntity: Exclude<BillingEntity, "UNKNOWN"> | "ANY";
  currency: string;
  payMode: string;
  deliveryCountry: string;
  /** AAAA-MM-DD, inclusivo. */
  validFrom: string;
  /** AAAA-MM-DD, exclusivo. */
  validTo: string | null;
  mode: "NONE" | "IN" | "OUT" | "MIX";
  components: TaxComponent[];
  factorGrossOverNet: string;
  status: RegimeStatus;
  sources: { url?: string; kind: "OFICIAL" | "RECIBO" | "IMPRENSA"; seenAt: string; note?: string }[];
  supersedes?: string | null;
}

export interface MoneyContext {
  billingEntity: BillingEntity;
  currency: string;
}

export interface Converted {
  cents: bigint;
  status: RegimeStatus;
  regimeVersionId: string | null;
}

export interface TaxSplit extends Omit<Converted, "cents"> {
  grossCents: bigint;
  netCents: bigint;
  taxes: { name: string; cents: bigint }[];
  residualCents: bigint;
}

const PLACES = 6;
const ONE = 10n ** BigInt(PLACES);

function parseRate(rate: string): bigint {
  const m = typeof rate === "string" ? /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(rate) : null;
  if (!m) throw new Error(`alíquota inválida: ${String(rate)}`);
  return BigInt(m[1]) * ONE + BigInt((m[2] ?? "").padEnd(PLACES, "0"));
}

/** num/den com den > 0; meio se afasta do zero. */
function divRound(num: bigint, den: bigint): bigint {
  const abs = num < 0n ? -num : num;
  const q = (abs * 2n + den) / (den * 2n);
  return num < 0n ? -q : q;
}

function parts(regime: Pick<TaxRegime, "components" | "mode">) {
  const sum = { PRE: 0n, IN: 0n, OUT: 0n };
  for (const c of regime.components) {
    if (!(c.side in sum)) throw new Error(`lado de tributo inválido: ${String(c.side)}`);
    sum[c.side] += parseRate(c.rate);
  }
  const has = (s: TaxComponent["side"]) => regime.components.some((c) => c.side === s);
  const mode = has("IN") ? (has("OUT") || has("PRE") ? "MIX" : "IN") : has("OUT") || has("PRE") ? "OUT" : "NONE";
  if (mode !== regime.mode) throw new Error(`modo ${regime.mode} não bate com os componentes (${mode})`);
  if (sum.IN >= ONE) throw new Error("alíquota por dentro igual ou acima de 100%");
  const pre = ONE + sum.PRE;
  const out = ONE + sum.OUT;
  // fator bruto/mídia = num/den
  const num = pre * out;
  const den = ONE * (ONE - sum.IN);
  if (num * 2n > den * 3n) throw new Error("fator bruto/mídia acima de 1,5: fora do domínio aceito");
  return { num, den, out };
}

/** Fator bruto ÷ mídia com 6 casas, para o campo `factorGrossOverNet`. */
export function factorString(regime: Pick<TaxRegime, "components" | "mode">): string {
  const { num, den } = parts(regime);
  const v = divRound(num * 1_000_000n, den).toString().padStart(7, "0");
  return `${v.slice(0, -6)}.${v.slice(-6)}`;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Data (AAAA-MM-DD) do instante no fuso da conta. */
export function competenceDate(instant: Date, timeZone: string): string {
  const p = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(instant);
  const get = (t: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Regime vigente. Primeiro filtra vigência e escopo; `supersedes` só vale se a sucessora também casa na data
 * (e aposenta toda a linha anterior a ela). Entre as que sobram, ganha a mais específica (entidade e moeda
 * exatas antes de ANY); empate é erro de cadastro e lança.
 */
export function resolveRegime(
  regimes: readonly TaxRegime[],
  platform: Platform,
  ctx: MoneyContext,
  date: string,
): TaxRegime | null {
  if (!DATE.test(date)) throw new Error(`data de competência inválida: ${date}`);
  if (ctx.billingEntity === "UNKNOWN") return null;
  const score = (r: TaxRegime) => (r.billingEntity === "ANY" ? 0 : 2) + (r.currency === "ANY" ? 0 : 1);
  const valid = regimes.filter(
    (r) =>
      r.platform === platform &&
      (r.billingEntity === "ANY" || r.billingEntity === ctx.billingEntity) &&
      (r.currency === "ANY" || r.currency === ctx.currency) &&
      // v1: só ANY
      r.payMode === "ANY" &&
      r.deliveryCountry === "ANY" &&
      r.validFrom <= date &&
      (r.validTo === null || date < r.validTo),
  );
  const previous = new Map(regimes.map((r) => [r.id, r.supersedes]));
  const dead = new Set<string>();
  for (const r of valid) {
    for (let id = r.supersedes; id && !dead.has(id); id = previous.get(id)) dead.add(id);
  }
  const found = valid.filter((r) => !dead.has(r.id));
  if (!found.length) return null;
  const best = Math.max(...found.map(score));
  const top = found.filter((r) => score(r) === best);
  if (top.length > 1) throw new Error(`regimes sobrepostos em ${date}: ${top.map((r) => r.id).join(", ")}`);
  return top[0];
}

function checkCents(cents: bigint): void {
  if (typeof cents !== "bigint") throw new TypeError("valor em centavos precisa ser BigInt");
}

/** Converte um valor na base informada para MEDIA_NET. MEDIA_NET passa igual, sem depender de regime. */
export function toMediaNet(
  cents: bigint,
  basis: MoneyBasis,
  platform: Platform,
  ctx: MoneyContext,
  date: string,
  regimes: readonly TaxRegime[],
): Converted {
  checkCents(cents);
  if (basis === "MEDIA_NET") return { cents, status: "CONFIRMED", regimeVersionId: null };
  if (basis !== "GROSS" && basis !== "INVOICED") throw new Error(`base inválida: ${String(basis)}`);
  const r = resolveRegime(regimes, platform, ctx, date);
  if (!r) return { cents, status: "UNKNOWN", regimeVersionId: null };
  const { num, den } = parts(r);
  return { cents: divRound(cents * den, num), status: r.status, regimeVersionId: r.id };
}

/** MEDIA_NET para GROSS (o que o cliente paga, com os tributos repassados). */
export function toGross(
  netCents: bigint,
  platform: Platform,
  ctx: MoneyContext,
  date: string,
  regimes: readonly TaxRegime[],
): Converted {
  checkCents(netCents);
  const r = resolveRegime(regimes, platform, ctx, date);
  if (!r) return { cents: netCents, status: "UNKNOWN", regimeVersionId: null };
  const { num, den } = parts(r);
  return { cents: divRound(netCents * num, den), status: r.status, regimeVersionId: r.id };
}

/** Abre um valor bruto (recibo, NF) em mídia, tributos e sobra de arredondamento. */
export function splitTaxes(
  grossCents: bigint,
  platform: Platform,
  ctx: MoneyContext,
  date: string,
  regimes: readonly TaxRegime[],
): TaxSplit {
  checkCents(grossCents);
  const r = resolveRegime(regimes, platform, ctx, date);
  if (!r) {
    return { grossCents, netCents: grossCents, taxes: [], residualCents: 0n, status: "UNKNOWN", regimeVersionId: null };
  }
  const { num, den, out } = parts(r);
  const netCents = divRound(grossCents * den, num);
  const taxes = r.components.map((c) => ({
    name: c.name,
    // IN e OUT incidem sobre a base = bruto ÷ (1 + OUT); PRE incide sobre a mídia.
    cents:
      c.side === "PRE"
        ? divRound(grossCents * den * parseRate(c.rate), num * ONE)
        : divRound(grossCents * parseRate(c.rate), out),
  }));
  const residualCents = grossCents - netCents - taxes.reduce((a, t) => a + t.cents, 0n);
  return { grossCents, netCents, taxes, residualCents, status: r.status, regimeVersionId: r.id };
}
