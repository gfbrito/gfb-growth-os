/**
 * Relatório de contatos duplicados no CRM: leads do mesmo cliente com o mesmo telefone
 * normalizado (utils/phone.ts; regra em src/modules/crm/leadMatch.ts). SA-3 passo 5.
 *
 * SÓ LÊ. Não funde nem apaga nada: a fusão é decisão manual do time. Por isso é idempotente
 * e `--dry-run` é aceito (e não muda nada).
 *
 * Uso (dentro do container do backend):
 *   node scripts/report-duplicate-leads.mjs                      # todos os clientes, texto
 *   node scripts/report-duplicate-leads.mjs --client <clientId>  # um cliente só
 *   node scripts/report-duplicate-leads.mjs --json > dup.json    # saída em JSON
 * Fora do container (dev): npx tsx scripts/report-duplicate-leads.mjs ...
 * A saída tem dados pessoais (nome, e-mail, telefone): não deixe o arquivo no VPS depois de usar.
 */
import { PrismaClient } from "@prisma/client";

const { duplicatePhoneGroups } = await import("../dist/modules/crm/leadMatch.js").catch(() => import("../src/modules/crm/leadMatch.ts"));

const JSON_OUT = process.argv.includes("--json");
const ci = process.argv.indexOf("--client");
const ONLY_CLIENT = ci > 0 ? process.argv[ci + 1] : null;

const prisma = new PrismaClient();

async function main() {
  const clients = await prisma.client.findMany({
    where: ONLY_CLIENT ? { id: ONLY_CLIENT } : {},
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  const out = [];
  for (const c of clients) {
    const leads = await prisma.lead.findMany({
      where: { clientId: c.id },
      select: { id: true, name: true, email: true, phone: true, purchaseCount: true, totalSpentCents: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
    const groups = duplicatePhoneGroups(leads);
    if (groups.length) out.push({ clientId: c.id, client: c.name, groups });
  }
  if (JSON_OUT) {
    console.log(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
    return;
  }
  let pares = 0;
  for (const c of out) {
    console.log(`\n== ${c.client} (${c.clientId}): ${c.groups.length} telefone(s) repetido(s)`);
    for (const g of c.groups) {
      pares += g.leads.length - 1;
      console.log(`  ${g.phone}`);
      for (const l of g.leads) {
        console.log(`    - ${l.id}  ${l.name || "(sem nome)"}  <${l.email || "sem e-mail"}>  tel ${l.phone}  compras ${l.purchaseCount}  criado ${l.createdAt ? new Date(l.createdAt).toISOString() : "?"}`);
      }
    }
  }
  console.log(`\nTotal: ${out.reduce((n, c) => n + c.groups.length, 0)} telefone(s) repetido(s), ${pares} cópia(s) a revisar. Nada foi alterado.`);
}

try {
  await main();
} catch (err) {
  console.error("Falhou:", err?.message ?? err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
