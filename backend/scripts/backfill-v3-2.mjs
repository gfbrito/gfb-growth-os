/**
 * V3.2-b: liga cada chip de cliente à sua conta `channel_accounts` do WhatsApp e a fila à conta do chip.
 * Roda depois do deploy da V3.2 (migração 20261215140000), primeiro com --relatorio e --dry-run.
 * Só escreve no banco do Growth OS: não chama a EvoGo nem a Evolution e não mexe em webhook,
 * status, cota, instance_key ou cliente do chip.
 *
 * Ordem fixa: relatório dos chips sem cliente, chips, fila. Idempotente: a segunda rodada não muda nada.
 * Colisão (conta ativa do mesmo instance_key em outro cliente) não liga: vai para migration_conflicts.
 * Chip sem cliente (D111 provisória b): fica AGENCY_SHARED, sem conta.
 *
 * Uso (dentro do container do backend):
 *   node scripts/backfill-v3-2.mjs --relatorio     # só o relatório
 *   node scripts/backfill-v3-2.mjs --dry-run       # mostra as contagens e não grava
 *   node scripts/backfill-v3-2.mjs [--lote 1000]   # grava
 * Fora do container (dev): npx tsx scripts/backfill-v3-2.mjs ...
 */
import { PrismaClient } from "@prisma/client";

// Mesma implementação da aplicação: dist/ na imagem; src/ com tsx no dev.
const { relatorioChips, ligarTudo, LOTE_PADRAO } = await import("../dist/modules/whatsapp/chipConta.js").catch(() =>
  import("../src/modules/whatsapp/chipConta.ts"),
);

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const SO_RELATORIO = args.includes("--relatorio");
const li = args.indexOf("--lote");
const LOTE = li >= 0 ? Number(args[li + 1]) : LOTE_PADRAO;

const prisma = new PrismaClient();

async function main() {
  if (!Number.isInteger(LOTE) || LOTE < 1) throw new Error("--lote precisa ser um número inteiro maior que zero");
  const rel = await relatorioChips(prisma);
  console.log("Relatório dos chips:");
  console.log(JSON.stringify(rel, null, 2));
  if (SO_RELATORIO) return;

  const { chips, fila } = await ligarTudo(prisma, { dryRun: DRY, lote: LOTE });
  const marca = DRY ? " (dry-run)" : "";
  console.log(`Chips${marca}:`);
  console.log(JSON.stringify(chips, null, 2));
  console.log(`Fila${marca}: ${fila.ligadas} ligadas, ${fila.outroCliente} de outro cliente ficaram sem conta; por lote: ${fila.porLote.join(", ") || "nenhum"}`);
}

try {
  await main();
  console.log(SO_RELATORIO ? "Só relatório: nada foi gravado." : DRY ? "[dry-run] nada foi gravado." : "Concluído.");
} catch (err) {
  console.error("Falhou:", err?.message ?? err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
