/**
 * Liga os leads de anúncio antigos (ads_leads.crm_lead_id vazio) ao contato do CRM (leads) do
 * mesmo cliente, por telefone normalizado (utils/phone.ts) e e-mail (SA-4 passo 4).
 *
 * - Só liga a contato que JÁ existe; não cria contato no CRM.
 * - Só liga quando o resultado é único (regra em src/modules/crm/leadMatch.ts). Ambíguo fica de
 *   fora e é listado (até 50) para decisão manual.
 * - Idempotente: só lê linhas com crm_lead_id vazio, e o UPDATE exige que continue vazio.
 *
 * Uso (dentro do container do backend):
 *   node scripts/backfill-ads-crm-lead.mjs --dry-run            # só mostra o que faria
 *   node scripts/backfill-ads-crm-lead.mjs                      # grava
 *   node scripts/backfill-ads-crm-lead.mjs --client <clientId>  # um cliente só
 * Fora do container (dev): npx tsx scripts/backfill-ads-crm-lead.mjs ...
 */
import { PrismaClient } from "@prisma/client";

// Mesma implementação da aplicação: dist/ na imagem; src/ com tsx no dev.
const { buildLeadIndex, matchCrmLead } = await import("../dist/modules/crm/leadMatch.js").catch(() => import("../src/modules/crm/leadMatch.ts"));

const DRY = process.argv.includes("--dry-run");
const ci = process.argv.indexOf("--client");
const ONLY_CLIENT = ci > 0 ? process.argv[ci + 1] : null;
const BATCH = 1000;

const prisma = new PrismaClient();
const stats = { analisados: 0, ligados: 0, porTelefone: 0, porEmail: 0, porTelefoneEEmail: 0, ambiguos: 0, semContato: 0, corrida: 0 };
const ambiguous = [];

async function main() {
  const clients = await prisma.adsLead.groupBy({
    by: ["clientId"],
    where: { crmLeadId: null, ...(ONLY_CLIENT ? { clientId: ONLY_CLIENT } : {}) },
    _count: { _all: true },
  });
  for (const { clientId } of clients) {
    const leads = await prisma.lead.findMany({ where: { clientId }, select: { id: true, email: true, secondaryEmails: true, phone: true } });
    if (!leads.length) continue;
    const idx = buildLeadIndex(leads);
    let cursor = null;
    let ligadosCliente = 0;
    for (;;) {
      const rows = await prisma.adsLead.findMany({
        where: { clientId, crmLeadId: null, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, email: true, phone: true },
        orderBy: { id: "asc" },
        take: BATCH,
      });
      if (!rows.length) break;
      cursor = rows[rows.length - 1].id;
      for (const r of rows) {
        stats.analisados++;
        const m = matchCrmLead(idx, r);
        if (m.kind === "none") {
          stats.semContato++;
          continue;
        }
        if (m.kind === "ambiguous") {
          stats.ambiguos++;
          if (ambiguous.length < 50) ambiguous.push(`${clientId} / ${r.id}: ${m.reason}`);
          continue;
        }
        if (m.by === "phone") stats.porTelefone++;
        else if (m.by === "email") stats.porEmail++;
        else stats.porTelefoneEEmail++;
        if (DRY) {
          stats.ligados++;
          ligadosCliente++;
          continue;
        }
        const { count } = await prisma.adsLead.updateMany({ where: { clientId, id: r.id, crmLeadId: null }, data: { crmLeadId: m.leadId } });
        if (count) {
          stats.ligados++;
          ligadosCliente++;
        } else stats.corrida++;
      }
      if (rows.length < BATCH) break;
    }
    if (ligadosCliente) console.log(`cliente ${clientId}: ${ligadosCliente} ${DRY ? "seriam ligados" : "ligados"}`);
  }
}

try {
  await main();
  console.log(DRY ? "[dry-run] nada foi gravado." : "Concluído.");
  console.log(JSON.stringify(stats, null, 2));
  if (ambiguous.length) console.log(`Ambíguos (primeiros ${ambiguous.length}):\n  ${ambiguous.join("\n  ")}`);
} catch (err) {
  console.error("Falhou:", err?.message ?? err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
