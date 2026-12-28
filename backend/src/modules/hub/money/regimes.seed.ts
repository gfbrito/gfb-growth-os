/**
 * HUB.4: seeds de regime fiscal (PLANO_HUB 4.3.1). Linha publicada não muda: correção é linha nova com `supersedes`.
 * 2027 é PROVISIONAL (nenhum comunicado oficial até 21/12/2026); confirmar no primeiro recibo de janeiro (HUB.5).
 * A carga no banco é por scripts/hub-regimes-carga.mjs.
 */
import type { TaxRegime } from "./money.js";

const META_COMUNICADO = {
  kind: "IMPRENSA",
  url: "https://www.reformatributaria.com/wp-content/uploads/2025/09/Comunicado-oficial-Meta.pdf",
  seenAt: "2026-12-21",
  note: "comunicado da Meta em cópia de terceiro; URL oficial a confirmar",
} as const;
const PLANO = { kind: "IMPRENSA", seenAt: "2026-12-21", note: "PLANO_HUB 4.3.1 (v06-verba)" } as const;

function regime(
  r: Omit<TaxRegime, "payMode" | "deliveryCountry" | "supersedes">,
): TaxRegime {
  return { ...r, payMode: "ANY", deliveryCountry: "ANY", supersedes: null };
}

const br = (platform: "META" | "GOOGLE") =>
  ({ platform, billingEntity: platform === "META" ? "FSOB" : "GOOGLE_BR", currency: "BRL" }) as const;
const semTributo = { mode: "NONE", components: [], factorGrossOverNet: "1.000000", status: "CONFIRMED" } as const;
const foreign = (platform: "META" | "GOOGLE") =>
  regime({
    id: `${platform}_FOREIGN_v1`, platform, billingEntity: "FOREIGN", currency: "ANY",
    validFrom: "2000-01-01", validTo: "2028-01-01", ...semTributo, components: [], sources: [PLANO],
  });

export const TAX_REGIME_SEEDS: readonly TaxRegime[] = [
  regime({
    id: "META_BR_FSOB_2025_v1", ...br("META"), validFrom: "2000-01-01", validTo: "2026-01-01",
    ...semTributo, components: [], sources: [META_COMUNICADO],
  }),
  regime({
    id: "META_BR_FSOB_2026_v1", ...br("META"), validFrom: "2026-01-01", validTo: "2027-01-01", mode: "IN",
    components: [
      { name: "PIS", rate: "0.0165", side: "IN" },
      { name: "COFINS", rate: "0.076", side: "IN" },
      { name: "ISS", rate: "0.029", side: "IN" },
    ],
    factorGrossOverNet: "1.138304", status: "CONFIRMED",
    sources: [META_COMUNICADO, { kind: "RECIBO", seenAt: "2026-12-21", note: "recibo FSOB de jan/2026 fecha ao centavo" }],
  }),
  // Cenário A.
  regime({
    id: "META_BR_FSOB_2027_v1", ...br("META"), validFrom: "2027-01-01", validTo: "2028-01-01", mode: "MIX",
    components: [
      { name: "ISS", rate: "0.029", side: "IN" },
      { name: "CBS", rate: "0.104", side: "OUT" },
      { name: "IBS", rate: "0.001", side: "OUT" },
    ],
    factorGrossOverNet: "1.138002", status: "PROVISIONAL", sources: [PLANO],
  }),
  regime({
    id: "GOOGLE_BR_2025_v1", ...br("GOOGLE"), validFrom: "2000-01-01", validTo: "2026-01-01",
    ...semTributo, components: [], sources: [PLANO],
  }),
  regime({
    id: "GOOGLE_BR_2026_v1", ...br("GOOGLE"), validFrom: "2026-01-01", validTo: "2027-01-01",
    ...semTributo, components: [], sources: [PLANO],
  }),
  // Ajuste operacional de 2,9% fora do cost_micros. Se vier dentro, o fator é 1,105: linha nova com supersedes.
  regime({
    id: "GOOGLE_BR_2027_v1", ...br("GOOGLE"), validFrom: "2027-01-01", validTo: "2028-01-01", mode: "OUT",
    components: [
      { name: "AJUSTE_OPERACIONAL", rate: "0.029", side: "PRE" },
      { name: "CBS", rate: "0.104", side: "OUT" },
      { name: "IBS", rate: "0.001", side: "OUT" },
    ],
    factorGrossOverNet: "1.137045", status: "PROVISIONAL", sources: [PLANO],
  }),
  foreign("META"),
  foreign("GOOGLE"),
];
