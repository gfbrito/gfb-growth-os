/**
 * Cria (ou atualiza a senha de) um usuário.
 *
 * Uso (dentro do container do backend):
 *   node scripts/create-user.mjs --email x@y.com --name "Fulano" --role GESTOR --password 'senha-forte'
 *   node scripts/create-user.mjs --email cliente@z.com --name "Cliente" --role CLIENT --client <clientId> --password '...'
 *
 * Papéis: OWNER | ADMIN | GESTOR (agência) · CLIENT (dono do cliente) | COLLABORATOR (atendente do cliente).
 * Para CLIENT/COLLABORATOR, --client é obrigatório (id do cliente).
 * O usuário entra na organização existente (a primeira, ou --org <slug>).
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, [])
);

const ROLES = ["OWNER", "ADMIN", "GESTOR", "CLIENT", "COLLABORATOR"];
const prisma = new PrismaClient();

async function main() {
  const email = args.email?.toLowerCase().trim();
  const role = (args.role || "GESTOR").toUpperCase();
  if (!email || !args.password || args.password.length < 10) throw new Error("--email e --password (mín. 10 caracteres) são obrigatórios");
  if (!ROLES.includes(role)) throw new Error(`--role deve ser um de ${ROLES.join(", ")}`);
  if ((role === "CLIENT" || role === "COLLABORATOR") && !args.client) throw new Error("--client <clientId> é obrigatório para CLIENT/COLLABORATOR");

  const org = args.org
    ? await prisma.organization.findUnique({ where: { slug: args.org } })
    : await prisma.organization.findFirst({ orderBy: { createdAt: "asc" } });
  if (!org) throw new Error("Organização não encontrada");

  if (args.client) {
    const client = await prisma.client.findUnique({ where: { id: args.client } });
    if (!client || client.organizationId !== org.id) throw new Error("Cliente não encontrado nesta organização");
  }

  const passwordHash = await bcrypt.hash(args.password, 12);
  const user = await prisma.user.upsert({
    where: { email },
    update: { passwordHash, isActive: true, ...(args.name ? { name: args.name } : {}) },
    create: { email, name: args.name || email, passwordHash },
  });
  await prisma.organizationMember.upsert({
    where: { organizationId_userId: { organizationId: org.id, userId: user.id } },
    update: { role },
    create: { organizationId: org.id, userId: user.id, role },
  });
  if (args.client) {
    await prisma.clientMember.upsert({
      where: { clientId_userId: { clientId: args.client, userId: user.id } },
      update: {},
      create: { clientId: args.client, userId: user.id },
    });
  }
  console.log(`Usuário ${email} (${role}) pronto.`);
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
