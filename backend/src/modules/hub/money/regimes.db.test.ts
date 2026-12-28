/** HUB.4: tabela de regimes (carga idempotente, imutabilidade, CHECKs). Tudo dentro de transação desfeita. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../../test/dbGuard.js";
import type { Prisma } from "@prisma/client";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const ROLLBACK = new Error("rollback");

async function emTransacao(fn: (tx: Prisma.TransactionClient) => Promise<void>) {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../../services/db.js");
  await assert.rejects(
    prisma.$transaction(async (tx) => {
      await fn(tx);
      throw ROLLBACK;
    }),
    (e) => e === ROLLBACK,
  );
}

after(async () => {
  if (enabled) await (await import("../../../services/db.js")).prisma.$disconnect();
});

test("carga: insere uma vez, relê igual e recusa regravar versão publicada", { skip }, async () => {
  const { carregarRegimes, lerRegimes } = await import("./regimes.store.js");
  const { TAX_REGIME_SEEDS } = await import("./regimes.seed.js");
  await emTransacao(async (tx) => {
    const seeds = TAX_REGIME_SEEDS.map((s) => ({ ...s, id: `t-hub4-${s.id}` }));
    assert.deepEqual((await carregarRegimes(tx, seeds)).inseridos, seeds.length);
    assert.deepEqual((await carregarRegimes(tx, seeds)).inseridos, 0);
    const lidos = (await lerRegimes(tx)).filter((r) => r.id.startsWith("t-hub4-"));
    assert.deepEqual(lidos, [...seeds].sort((a, b) => (a.id < b.id ? -1 : 1)));
    await assert.rejects(carregarRegimes(tx, [{ ...seeds[0], status: "PROVISIONAL" }]), /nova versão/);
  });
});

test("linha é imutável e os CHECKs recusam valor fora da lista", { skip }, async () => {
  const base = {
    id: "t-hub4-x", platform: "META", billingEntity: "FSOB", currency: "BRL", validFrom: new Date("2026-01-01"),
    mode: "NONE", components: [], factorGrossOverNet: "1.000000", status: "CONFIRMED", sources: [],
  };
  const recusa = async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>, padrao: RegExp) => {
    const { prisma } = await import("../../../services/db.js");
    assertTestDatabase(process.env.DATABASE_URL);
    await assert.rejects(prisma.$transaction(async (tx) => {
      await fn(tx);
      throw ROLLBACK; // se o banco aceitar, o erro não casa com o padrão
    }), padrao);
  };
  await recusa(async (tx) => {
    await tx.hubTaxRegimeVersion.create({ data: base });
    await tx.hubTaxRegimeVersion.update({ where: { id: base.id }, data: { status: "UNKNOWN" } });
  }, /só inserção/);
  await recusa(async (tx) => {
    await tx.hubTaxRegimeVersion.create({ data: base });
    await tx.hubTaxRegimeVersion.delete({ where: { id: base.id } });
  }, /só inserção/);
  await recusa((tx) => tx.$executeRawUnsafe(`TRUNCATE "hub_tax_regime_versions"`), /só inserção/);
  for (const [campo, valor] of Object.entries({
    platform: "TIKTOK", billingEntity: "UNKNOWN", mode: "X", status: "OK", factorGrossOverNet: "1,13",
    validTo: new Date("2026-01-01"), supersedes: "t-hub4-x",
  })) {
    await recusa((tx) => tx.hubTaxRegimeVersion.create({ data: { ...base, [campo]: valor } }), /_chk/);
  }
});
