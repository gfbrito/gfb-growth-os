-- Relatório v2: comentário por seção, configuração por cliente, links públicos e modelos (construtor).
-- Aditiva. A única troca é o índice único das notas: o novo (client_id, mes, secao) é criado ANTES de
-- remover o antigo (client_id, mes); as linhas existentes ganham secao='geral' e continuam únicas.

-- AlterTable
ALTER TABLE "client_report_notes" ADD COLUMN "secao" TEXT NOT NULL DEFAULT 'geral';

-- CreateIndex (novo único) e DropIndex (antigo único, agora mais restritivo que o necessário)
CREATE UNIQUE INDEX "client_report_notes_client_id_mes_secao_key" ON "client_report_notes"("client_id", "mes", "secao");
DROP INDEX IF EXISTS "client_report_notes_client_id_mes_key";

-- CreateTable
CREATE TABLE "client_report_configs" (
    "client_id" TEXT NOT NULL,
    "secoes_visiveis" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "layout" JSONB,
    "envio" JSONB NOT NULL DEFAULT '{}',
    "ultimo_envio_mes" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT,

    CONSTRAINT "client_report_configs_pkey" PRIMARY KEY ("client_id")
);

-- CreateTable
CREATE TABLE "client_report_links" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "mes" TEXT,
    "origem" TEXT NOT NULL DEFAULT 'manual',
    "expires_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "last_viewed_at" TIMESTAMPTZ(3),

    CONSTRAINT "client_report_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_templates" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "descricao" TEXT,
    "layout" JSONB NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "client_report_links_token_hash_key" ON "client_report_links"("token_hash");
CREATE INDEX "client_report_links_client_id_created_at_idx" ON "client_report_links"("client_id", "created_at" DESC);
CREATE INDEX "report_templates_organization_id_nome_idx" ON "report_templates"("organization_id", "nome");

-- AddForeignKey
ALTER TABLE "client_report_configs" ADD CONSTRAINT "client_report_configs_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_report_links" ADD CONSTRAINT "client_report_links_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "report_templates" ADD CONSTRAINT "report_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
