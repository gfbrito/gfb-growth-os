SET lock_timeout = '3s';

-- V3.14a (1B.9): modelos da conta oficial como a Meta devolve. Só aditiva: tabela nova, vazia;
-- quem grava é a sincronização (channels/whatsappTemplates.ts), atrás de WHATSAPP_TEMPLATES_ENABLED (desligada).
-- Sem dado de contato: nome, idioma, categoria, situação e componentes do modelo.
-- Volta (sem perda: a tabela se refaz pela sincronização):
--   ALTER TABLE "whatsapp_templates" DROP CONSTRAINT "whatsapp_templates_whatsapp_cloud_account_id_fkey";
--   ALTER TABLE "whatsapp_templates" DROP CONSTRAINT "whatsapp_templates_client_id_fkey";
--   ALTER TABLE "whatsapp_templates" DROP CONSTRAINT "whatsapp_templates_organization_id_fkey";
--   DROP TABLE "whatsapp_templates";

-- CreateTable
CREATE TABLE "whatsapp_templates" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT,
    "whatsapp_cloud_account_id" TEXT NOT NULL,
    "meta_template_id" TEXT,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "status_reason" TEXT,
    "components" JSONB NOT NULL DEFAULT '[]',
    "parameter_spec" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "content_hash" TEXT NOT NULL,
    "missing_since" TIMESTAMPTZ(3),
    "synced_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "whatsapp_templates_organization_id_idx" ON "whatsapp_templates"("organization_id");

-- CreateIndex
CREATE INDEX "whatsapp_templates_client_id_idx" ON "whatsapp_templates"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_templates_whatsapp_cloud_account_id_name_language_key" ON "whatsapp_templates"("whatsapp_cloud_account_id", "name", "language");

-- AddForeignKey
ALTER TABLE "whatsapp_templates" ADD CONSTRAINT "whatsapp_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_templates" ADD CONSTRAINT "whatsapp_templates_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_templates" ADD CONSTRAINT "whatsapp_templates_whatsapp_cloud_account_id_fkey" FOREIGN KEY ("whatsapp_cloud_account_id") REFERENCES "whatsapp_cloud_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

