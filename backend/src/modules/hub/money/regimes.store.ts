/** HUB.4: leitura e carga (só inserção) de `hub_tax_regime_versions`. */
import { isDeepStrictEqual } from "node:util";
import type { Prisma, PrismaClient } from "@prisma/client";
import { factorString, type TaxRegime } from "./money.js";
import { TAX_REGIME_SEEDS } from "./regimes.seed.js";

type Db = Pick<PrismaClient, "hubTaxRegimeVersion">;

const dia = (d: Date) => d.toISOString().slice(0, 10);

export async function lerRegimes(db: Db): Promise<TaxRegime[]> {
  const rows = await db.hubTaxRegimeVersion.findMany({ orderBy: { id: "asc" } });
  return rows.map((r) => ({
    id: r.id,
    platform: r.platform as TaxRegime["platform"],
    billingEntity: r.billingEntity as TaxRegime["billingEntity"],
    currency: r.currency,
    payMode: r.payMode,
    deliveryCountry: r.deliveryCountry,
    validFrom: dia(r.validFrom),
    validTo: r.validTo ? dia(r.validTo) : null,
    mode: r.mode as TaxRegime["mode"],
    // entradas sem alíquota (ex.: {"prepayDisplayBasis":"NET"}) não são tributo
    components: (r.components as unknown as TaxRegime["components"]).filter((c) => "rate" in c),
    factorGrossOverNet: r.factorGrossOverNet,
    status: r.status as TaxRegime["status"],
    sources: r.sources as unknown as TaxRegime["sources"],
    supersedes: r.supersedes,
  }));
}

/** Insere o que falta. Linha existente diferente do seed é erro: versão publicada não se regrava. */
export async function carregarRegimes(db: Db, seeds: readonly TaxRegime[] = TAX_REGIME_SEEDS) {
  for (const s of seeds) {
    if (factorString(s) !== s.factorGrossOverNet) throw new Error(`fator de ${s.id} não bate com os componentes`);
  }
  const atuais = new Map((await lerRegimes(db)).map((r) => [r.id, r]));
  const diferentes = seeds.filter((s) => atuais.has(s.id) && !isDeepStrictEqual(atuais.get(s.id), { ...s }));
  if (diferentes.length) {
    throw new Error(`regime já publicado difere do seed (crie nova versão): ${diferentes.map((s) => s.id).join(", ")}`);
  }
  const { count } = await db.hubTaxRegimeVersion.createMany({
    data: seeds
      .filter((s) => !atuais.has(s.id))
      .map((s) => ({
        ...s,
        validFrom: new Date(`${s.validFrom}T00:00:00.000Z`),
        validTo: s.validTo ? new Date(`${s.validTo}T00:00:00.000Z`) : null,
        components: s.components as unknown as Prisma.InputJsonValue,
        sources: s.sources as unknown as Prisma.InputJsonValue,
      })),
    skipDuplicates: true,
  });
  return { inseridos: count, existentes: atuais.size };
}
