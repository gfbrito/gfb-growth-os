/**
 * Cria (ou atualiza a senha de) um usuário.
 *
 * Uso (dentro do container do backend). A senha vem de USER_PASSWORD (não fica no histórico do shell
 * nem no `ps`); --password ainda funciona, com aviso:
 *   USER_PASSWORD='senha-forte' node scripts/create-user.mjs --email x@y.com --name "Fulano" --role GESTOR
 *   USER_PASSWORD='...' node scripts/create-user.mjs --email cliente@z.com --name "Cliente" --role CLIENT --client <clientId>
 *
 * Papéis: OWNER | ADMIN | GESTOR (agência) · CLIENT (dono do cliente) | COLLABORATOR (atendente do cliente).
 * Para CLIENT/COLLABORATOR, --client é obrigatório (id do cliente).
 * Módulos do vínculo com o cliente: --modules organic,traffic,tasks (padrão CLIENT: organic,traffic,tasks;
 * COLLABORATOR: organic,traffic). Num vínculo que já existe, os módulos só mudam com --modules.
 * Usuário existente desativado continua desativado; para reativar, --reactivate.
 * O usuário entra na organização existente (a primeira, ou --org <slug>).
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const FLAGS = new Set(["reactivate"]);
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) {
      const k = cur.slice(2);
      acc.push([k, FLAGS.has(k) ? true : arr[i + 1]]);
    }
    return acc;
  }, [])
);

const ROLES = ["OWNER", "ADMIN", "GESTOR", "CLIENT", "COLLABORATOR"];
const MODULES = ["dashboard", "organic", "traffic", "tasks", "reports", "crm", "whatsapp", "media"];
const DEFAULT_MODULES = { CLIENT: ["organic", "traffic", "tasks"], COLLABORATOR: ["organic", "traffic"] };
const prisma = new PrismaClient();

async function main() {
  const email = args.email?.toLowerCase().trim();
  const role = (args.role || "GESTOR").toUpperCase();
  if (args.password) console.warn("Aviso: --password fica no histórico do shell e no ps; prefira USER_PASSWORD=...");
  const password = process.env.USER_PASSWORD || args.password;
  if (!email || !password || password.length < 10) throw new Error("--email e a senha (USER_PASSWORD, mín. 10 caracteres) são obrigatórios");
  if (!ROLES.includes(role)) throw new Error(`--role deve ser um de ${ROLES.join(", ")}`);
  if ((role === "CLIENT" || role === "COLLABORATOR") && !args.client) throw new Error("--client <clientId> é obrigatório para CLIENT/COLLABORATOR");
  let modules = null;
  if (args.modules) {
    modules = [...new Set(String(args.modules).split(",").map((m) => m.trim()).filter(Boolean))];
    const bad = modules.filter((m) => !MODULES.includes(m.split(":")[0]));
    if (bad.length || !modules.length) throw new Error(`--modules inválido (${bad.join(", ") || "vazio"}); use: ${MODULES.join(", ")}`);
  }

  const org = args.org
    ? await prisma.organization.findUnique({ where: { slug: args.org } })
    : await prisma.organization.findFirst({ orderBy: { createdAt: "asc" } });
  if (!org) throw new Error("Organização não encontrada");

  if (args.client) {
    const client = await prisma.client.findUnique({ where: { id: args.client } });
    if (!client || client.organizationId !== org.id) throw new Error("Cliente não encontrado nesta organização");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await prisma.user.findUnique({ where: { email }, select: { isActive: true } });
  if (existing && !existing.isActive && !args.reactivate) {
    console.warn(`Usuário ${email} está desativado: a senha foi trocada, mas ele continua desativado (use --reactivate).`);
  }
  const user = await prisma.user.upsert({
    where: { email },
    update: { passwordHash, ...(args.reactivate ? { isActive: true } : {}), ...(args.name ? { name: args.name } : {}) },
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
      update: modules ? { modules } : {},
      create: { clientId: args.client, userId: user.id, modules: modules ?? DEFAULT_MODULES[role] ?? MODULES },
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
