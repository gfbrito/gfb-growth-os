/**
 * HUB.4: carga idempotente (só inserção) dos regimes fiscais de src/modules/hub/money/regimes.seed.ts.
 * NÃO roda sozinho em produção (não é chamado por start.sh nem por migração).
 * Em NODE_ENV=production exige HUB_REGIMES_CARGA_ENABLED=1.
 *
 * Uso: node scripts/hub-regimes-carga.mjs [--dry-run]   (sem build: npx tsx ...)
 */
const args = process.argv.slice(2);
if (args.some((a) => a !== "--dry-run")) {
  console.error("[hub-regimes-carga] Recusado: a única opção é --dry-run.");
  process.exit(1);
}

const { TAX_REGIME_SEEDS } = await import("../dist/modules/hub/money/regimes.seed.js").catch(
  () => import("../src/modules/hub/money/regimes.seed.ts")
);

if (args.includes("--dry-run")) {
  for (const r of TAX_REGIME_SEEDS) console.log(`[hub-regimes-carga] ${r.id} ${r.status} fator ${r.factorGrossOverNet}`);
  console.log("[hub-regimes-carga] dry-run: nada foi gravado no banco");
  process.exit(0);
}

if (process.env.NODE_ENV === "production" && process.env.HUB_REGIMES_CARGA_ENABLED !== "1") {
  console.error("[hub-regimes-carga] Recusado: em NODE_ENV=production defina HUB_REGIMES_CARGA_ENABLED=1.");
  process.exit(1);
}

const store = await import("../dist/modules/hub/money/regimes.store.js").catch(
  () => import("../src/modules/hub/money/regimes.store.ts")
);
const { prisma } = await import("../dist/services/db.js").catch(() => import("../src/services/db.ts"));
try {
  console.log("[hub-regimes-carga] concluída", JSON.stringify(await store.carregarRegimes(prisma)));
} catch (err) {
  console.error(`[hub-regimes-carga] Erro: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
