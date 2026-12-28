import { test } from "node:test";
import assert from "node:assert/strict";
import {
  competenceDate, factorString, resolveRegime, splitTaxes, toGross, toMediaNet,
  type MoneyContext, type Platform, type TaxRegime,
} from "./money.js";
import { TAX_REGIME_SEEDS as R } from "./regimes.seed.js";

const FSOB: MoneyContext = { billingEntity: "FSOB", currency: "BRL" };
const GOOGLE: MoneyContext = { billingEntity: "GOOGLE_BR", currency: "BRL" };
const D = "2026-06-15";
const net = (c: bigint, d = D) => toMediaNet(c, "GROSS", "META", FSOB, d, R).cents;
const gross = (c: bigint, d = D) => toGross(c, "META", FSOB, d, R).cents;

test("exemplos do comunicado da Meta ao centavo", () => {
  assert.equal(gross(100_000n), 113_830n);
  assert.equal(net(100_000n), 87_850n);
  assert.equal(net(10_000n), 8_785n);
  assert.equal(net(450_000n), 395_325n); // float daria 3953,2499999…
  assert.equal(gross(450_000n), 512_237n);
  assert.equal(toMediaNet(100_000n, "INVOICED", "META", FSOB, D, R).cents, 87_850n);
});

test("recibo de jan/2026 fecha ao centavo", () => {
  assert.equal(gross(234_646n, "2026-01-10"), 267_098n);
  const s = splitTaxes(267_098n, "META", FSOB, "2026-01-10", R);
  assert.equal(s.netCents, 234_646n);
  assert.deepEqual(s.taxes, [{ name: "PIS", cents: 4_407n }, { name: "COFINS", cents: 20_299n }, { name: "ISS", cents: 7_746n }]);
  assert.equal(s.residualCents, 0n);
});

test("seeds: fator derivado dos componentes e 2027 PROVISIONAL", () => {
  for (const r of R) assert.equal(factorString(r), r.factorGrossOverNet, r.id);
  assert.equal(new Set(R.map((r) => r.id)).size, R.length);
  for (const r of R.filter((x) => x.validFrom === "2027-01-01")) assert.equal(r.status, "PROVISIONAL", r.id);
  assert.equal(toGross(100_000n, "GOOGLE", GOOGLE, "2027-03-01", R).cents, 113_705n);
});

test("vigência pela data no fuso da conta", () => {
  const virada = new Date("2026-01-01T02:59:59.000Z"); // 31/12/2025 23:59:59 em São Paulo
  assert.equal(competenceDate(virada, "America/Sao_Paulo"), "2025-12-31");
  assert.equal(competenceDate(virada, "UTC"), "2026-01-01");
  const fim26 = competenceDate(new Date("2027-01-01T02:59:59.000Z"), "America/Sao_Paulo");
  assert.equal(toGross(1n, "META", FSOB, fim26, R).regimeVersionId, "META_BR_FSOB_2026_v1");
  assert.equal(toGross(1n, "META", FSOB, "2027-01-01", R).regimeVersionId, "META_BR_FSOB_2027_v1");
  assert.equal(toGross(1n, "META", FSOB, "2027-01-01", R).status, "PROVISIONAL");
  assert.equal(net(100_000n, "2025-12-31"), 100_000n);
});

test("sem regime: fator 1,0 e status UNKNOWN; MEDIA_NET não depende de regime", () => {
  for (const [ctx, date] of [
    [FSOB, "2028-01-01"],
    [{ billingEntity: "UNKNOWN", currency: "BRL" }, D],
    [{ billingEntity: "FSOB", currency: "USD" }, D],
  ] as const) {
    assert.deepEqual(toMediaNet(100n, "GROSS", "META", ctx, date, R), { cents: 100n, status: "UNKNOWN", regimeVersionId: null });
    assert.equal(toGross(100n, "META", ctx, date, R).status, "UNKNOWN");
    assert.equal(splitTaxes(100n, "META", ctx, date, R).status, "UNKNOWN");
  }
  assert.equal(toMediaNet(100n, "MEDIA_NET", "META", FSOB, "2028-01-01", R).status, "CONFIRMED");
  assert.equal(toGross(100n, "META", { billingEntity: "FOREIGN", currency: "USD" }, D, R).cents, 100n);
});

test("supersedes aposenta a versão; sobreposição sem supersedes lança", () => {
  const old = R.find((r) => r.id === "META_BR_FSOB_2027_v1") as TaxRegime;
  const v2: TaxRegime = { ...old, id: "META_BR_FSOB_2027_v2", supersedes: old.id };
  assert.equal(resolveRegime([...R, v2], "META", FSOB, "2027-02-01")?.id, v2.id);
  assert.throws(() => resolveRegime([...R, { ...v2, supersedes: null }], "META", FSOB, "2027-02-01"), /sobrepostos/);
});

test("entrada inválida lança; negativo é simétrico", () => {
  assert.throws(() => toGross(1.5 as unknown as bigint, "META", FSOB, D, R), TypeError);
  assert.throws(() => toMediaNet(1n, "UNKNOWN" as never, "META", FSOB, D, R), /base inválida/);
  assert.throws(() => toGross(1n, "META", FSOB, "15/06/2026", R), /data/);
  assert.equal(net(-450_000n), -395_325n);
  const bad = { ...R[1], components: [{ name: "X", rate: "1e-2", side: "IN" as const }] };
  assert.throws(() => factorString(bad), /alíquota/);
  assert.throws(() => factorString({ ...R[1], mode: "OUT" }), /modo/);
});

test("sucessora só aposenta a anterior na data em que vale", () => {
  const de = (id: string) => R.find((r) => r.id === id) as TaxRegime;
  const futura: TaxRegime = { ...de("META_BR_FSOB_2027_v1"), id: "futura", supersedes: "META_BR_FSOB_2026_v1" };
  const lista = [...R.filter((r) => r.id !== "META_BR_FSOB_2027_v1"), futura];
  const dia = competenceDate(new Date("2027-01-01T02:59:59.000Z"), "America/Sao_Paulo");
  assert.deepEqual(toMediaNet(100_000n, "GROSS", "META", FSOB, dia, lista), {
    cents: 87_850n, status: "CONFIRMED", regimeVersionId: "META_BR_FSOB_2026_v1",
  });
  assert.equal(resolveRegime(lista, "META", FSOB, "2027-01-01")?.id, "futura");

  const v2: TaxRegime = { ...de("META_BR_FSOB_2027_v1"), id: "v2", validFrom: "2027-02-01", supersedes: "META_BR_FSOB_2027_v1" };
  assert.equal(resolveRegime([...R, v2], "META", FSOB, "2027-01-31")?.id, "META_BR_FSOB_2027_v1");
  assert.equal(resolveRegime([...R, v2], "META", FSOB, "2027-02-01")?.id, "v2");

  // corrente: a sucessora do meio já venceu, a última ainda aposenta a primeira
  const curta: TaxRegime = { ...v2, validTo: "2027-03-01" };
  const v3: TaxRegime = { ...v2, id: "v3", validFrom: "2027-03-01", supersedes: "v2" };
  assert.equal(resolveRegime([...R, curta, v3], "META", FSOB, "2027-03-01")?.id, "v3");
});

test("domínio aceito: até 6 casas e fator até 1,5", () => {
  const com = (mode: TaxRegime["mode"], rate: string, side: "IN" | "OUT") =>
    factorString({ mode, components: [{ name: "T", rate, side }] });
  assert.equal(com("OUT", "0.5", "OUT"), "1.500000");
  assert.equal(com("IN", "0.333333", "IN"), "1.499999");
  assert.throws(() => com("OUT", "0.500001", "OUT"), /acima de 1,5/);
  assert.throws(() => com("IN", "0.333334", "IN"), /acima de 1,5/);
  assert.throws(() => com("IN", "0.800000000001", "IN"), /alíquota inválida/);
  assert.throws(() => com("IN", "0.0000001", "IN"), /alíquota inválida/);
});

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("10.000 casos (semente 20261228): ida e volta ±1 centavo, monotonia e sobra limitada", () => {
  const rnd = mulberry32(20261228);
  const abs = (v: bigint) => (v < 0n ? -v : v);
  const ctxOf = (r: TaxRegime): MoneyContext => ({
    billingEntity: r.billingEntity as MoneyContext["billingEntity"],
    currency: r.currency === "ANY" ? "USD" : r.currency,
  });
  // metade dos casos cai nos regimes com tributo (senão o fator 1,0 domina o sorteio)
  const comTributo = R.filter((r) => r.mode !== "NONE");
  let maior = 0n;
  for (let i = 0; i < 10_000; i++) {
    const lista = i % 2 ? comTributo : R;
    const r = lista[Math.floor(rnd() * lista.length)];
    // magnitudes variadas: de centavos a R$ 100 milhões
    const x = BigInt(Math.floor(rnd() * 10 ** (1 + Math.floor(rnd() * 10))));
    const p: Platform = r.platform;
    const ctx = ctxOf(r);
    const n = toMediaNet(x, "GROSS", p, ctx, r.validFrom, R);
    assert.equal(n.regimeVersionId, r.id);
    const back = toGross(n.cents, p, ctx, r.validFrom, R).cents;
    const g = toGross(x, p, ctx, r.validFrom, R).cents;
    const back2 = toMediaNet(g, "GROSS", p, ctx, r.validFrom, R).cents;
    for (const d of [abs(back - x), abs(back2 - x)]) if (d > maior) maior = d;
    assert.ok(toMediaNet(x + 1n, "GROSS", p, ctx, r.validFrom, R).cents >= n.cents, "monotonia toMediaNet");
    assert.ok(toGross(x + 1n, p, ctx, r.validFrom, R).cents >= g, "monotonia toGross");
    const s = splitTaxes(x, p, ctx, r.validFrom, R);
    assert.ok(abs(s.residualCents) <= BigInt(Math.floor((r.components.length + 1) / 2)), `${r.id} ${x} ${s.residualCents}`);
  }
  assert.equal(maior, 1n);
});

test("fuzz do domínio inteiro (semente 1227): ±1 centavo nos dois sentidos, até o fator 1,5", () => {
  const rnd = mulberry32(1227);
  const int = (max: number) => Math.floor(rnd() * (max + 1));
  // micro-unidades (0 a 500.000) para texto com 6 casas
  const rate = (micro: number) => `0.${String(micro).padStart(6, "0")}`;
  const abs = (v: bigint) => (v < 0n ? -v : v);
  const limites = [
    [{ name: "a", rate: "0.5", side: "OUT" }],
    [{ name: "a", rate: "0.5", side: "PRE" }],
    [{ name: "a", rate: "0.333333", side: "IN" }],
    [{ name: "a", rate: "0.2", side: "PRE" }, { name: "b", rate: "0.25", side: "OUT" }],
    [{ name: "a", rate: "0.2", side: "IN" }, { name: "b", rate: "0.2", side: "OUT" }],
    [{ name: "a", rate: "0.000001", side: "IN" }],
    [],
  ] as TaxRegime["components"][];
  const xs = [0n, 1n, 2n, 3n, 4n, 5n, -1n, -2n, -3n, 10_000_000_000n, 2n ** 60n + 1n, 10n ** 40n + 7n];
  let aceitos = 0;
  let recusados = 0;
  let maior = 0n;
  for (let i = 0; aceitos < 3_000; i++) {
    const components =
      limites[i] ??
      (["PRE", "IN", "OUT"] as const)
        .filter(() => rnd() < 0.6)
        .flatMap((side) => Array.from({ length: 1 + int(2) }, (_, n) => ({ name: `${side}${n}`, rate: rate(int(rnd() < 0.5 ? 500_000 : 120_000)), side })));
    const has = (s: string) => components.some((c) => c.side === s);
    const mode = has("IN") ? (has("OUT") || has("PRE") ? "MIX" : "IN") : has("OUT") || has("PRE") ? "OUT" : "NONE";
    const r: TaxRegime = { ...R[1], mode, components };
    try {
      factorString(r);
    } catch (e) {
      assert.match((e as Error).message, /acima de 1,5|100%/);
      assert.ok(i >= limites.length, `limite recusado: ${i}`);
      recusados++;
      continue;
    }
    aceitos++;
    const g = (v: bigint) => toGross(v, "META", FSOB, D, [r]).cents;
    const n = (v: bigint) => toMediaNet(v, "GROSS", "META", FSOB, D, [r]).cents;
    for (const x of [...xs, BigInt(int(1_000)), BigInt(int(1_000_000_000))]) {
      for (const d of [abs(g(n(x)) - x), abs(n(g(x)) - x)]) if (d > maior) maior = d;
      const s = splitTaxes(x, "META", FSOB, D, [r]);
      assert.ok(abs(s.residualCents) <= BigInt(Math.floor((components.length + 1) / 2)), JSON.stringify(components));
    }
  }
  assert.ok(recusados > 0);
  assert.equal(maior, 1n);
});
