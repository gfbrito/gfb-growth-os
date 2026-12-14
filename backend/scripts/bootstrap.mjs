/**
 * Bootstrap de produção — roda a cada subida do container (scripts/start.sh),
 * depois do `prisma migrate deploy`. É idempotente:
 *  - Se não existe nenhum usuário, cria a organização e o usuário OWNER a partir
 *    de ADMIN_EMAIL / ADMIN_PASSWORD (/ ADMIN_NAME / ORG_NAME / ORG_SLUG).
 *  - Se não existe nenhuma rotina de tarefas, cria as rotinas padrão.
 * Não cria clientes nem dados de demonstração.
 * Com MIGRATE_ON_START=0 a migração não roda no start: sai 1 se sobrou pasta pendente.
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { migracoesPendentes } from "./migracoesPendentes.mjs";

const prisma = new PrismaClient();

const DEFAULT_ROUTINES = [
  {
    id: "rtn_meta_ads",
    name: "Gestão Operacional de Meta Ads",
    description:
      "Rotina operacional semanal de otimização de campanhas, verificação de CAPI e emissão de relatório de ROAS.",
    templates: [
      {
        id: "tpl_meta_otimizacao",
        title: "Otimização de Campanhas e Públicos Meta Ads",
        area: "META_ADS",
        priority: "HIGH",
        visibility: "INTERNAL",
        frequency: "WEEKLY",
        weekday: 1,
        defaultChecklists: [
          "Pausar anúncios com CPA acima da meta",
          "Remanejar verba para criativos com melhor retenção",
          "Verificar Event Match Quality (EMQ) no Events Manager",
        ],
      },
      {
        id: "tpl_meta_relatorio",
        title: "Relatório Semanal de Desempenho e ROAS",
        area: "META_ADS",
        priority: "NORMAL",
        visibility: "CLIENT",
        frequency: "WEEKLY",
        weekday: 5,
        defaultChecklists: [
          "Consolidar investimento e faturamento da semana",
          "Calcular métricas-chave (ROAS, CPA, CPC, CPM)",
          "Enviar resumo executivo para o cliente",
        ],
      },
    ],
  },
  {
    id: "rtn_whatsapp",
    name: "Rotina Semanal de WhatsApp & Aquecimento",
    description:
      "Rotina semanal de verificação de chips, disparos preventivos e monitoramento de alertas anti-ban.",
    templates: [
      {
        id: "tpl_wpp_chips",
        title: "Check de Instâncias e Aquecimento WhatsApp",
        area: "WHATSAPP",
        priority: "URGENT",
        visibility: "INTERNAL",
        frequency: "WEEKLY",
        weekday: 1,
        defaultChecklists: [
          "Conferir status de conexão de todas as instâncias Evolution API",
          "Verificar fila de mensagens e taxas de entrega",
          "Ajustar delay e volume caso haja aumento de denúncias",
        ],
      },
    ],
  },
];

async function main() {
  if (process.env.MIGRATE_ON_START === "0") {
    const faltam = await migracoesPendentes(prisma);
    if (faltam.length > 0) {
      console.error(
        `[bootstrap] Migração pendente, o app não sobe: ${faltam.join(", ")}. Rode scripts/migrate.sh <ref> antes do deploy.`
      );
      process.exitCode = 1;
      return;
    }
  }

  const userCount = await prisma.user.count();
  if (userCount === 0) {
    const email = process.env.ADMIN_EMAIL?.toLowerCase().trim();
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password || password.length < 10) {
      console.error(
        "[bootstrap] Banco sem usuários e ADMIN_EMAIL/ADMIN_PASSWORD (mín. 10 caracteres) não definidos — ninguém conseguirá logar."
      );
    } else {
      const orgName = process.env.ORG_NAME || "GFB Digital";
      const orgSlug = process.env.ORG_SLUG || "gfb-digital";
      const org = await prisma.organization.upsert({
        where: { slug: orgSlug },
        update: {},
        create: { name: orgName, slug: orgSlug },
      });
      const user = await prisma.user.create({
        data: {
          email,
          name: process.env.ADMIN_NAME || "Administrador",
          passwordHash: await bcrypt.hash(password, 12),
          memberships: { create: { organizationId: org.id, role: "OWNER" } },
        },
      });
      console.log(`[bootstrap] Organização "${org.name}" e usuário OWNER ${user.email} criados.`);
    }
  }

  if ((await prisma.taskRoutine.count()) === 0) {
    const now = new Date();
    await prisma.taskRoutine.createMany({
      data: DEFAULT_ROUTINES.map((r) => ({ ...r, createdAt: now, updatedAt: now })),
    });
    console.log(`[bootstrap] ${DEFAULT_ROUTINES.length} rotinas de tarefas padrão criadas.`);
  }
}

main()
  .catch((err) => {
    console.error("[bootstrap] Falhou:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
