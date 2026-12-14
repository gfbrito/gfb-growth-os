SET lock_timeout = '3s';

-- V3.2 (1.1a): liga o chip e a fila à conta de canal. Só aditiva; nenhum código grava ou lê até a V3.2-b e a V3.3.
-- Colunas novas nascem nulas; FKs e CHECKs NOT VALID valem para linha nova. cloud_api fica fora de provider (vive em whatsapp_cloud_accounts, V3.4).
-- Único do chip em coluna toda nula: não colide e a tabela é pequena.
-- Volta:
--   ALTER TABLE "whatsapp_instances" DROP CONSTRAINT "whatsapp_instances_cliente_chk";
--   ALTER TABLE "whatsapp_instances" DROP CONSTRAINT "whatsapp_instances_scope_chk";
--   ALTER TABLE "whatsapp_instances" DROP CONSTRAINT "whatsapp_instances_provider_chk";
--   ALTER TABLE "whatsapp_outbox" DROP CONSTRAINT "whatsapp_outbox_channel_account_id_fkey";
--   ALTER TABLE "whatsapp_instances" DROP CONSTRAINT "whatsapp_instances_channel_account_id_fkey";
--   ALTER TABLE "whatsapp_instances" DROP CONSTRAINT "whatsapp_instances_organization_id_fkey";
--   DROP INDEX "whatsapp_instances_channel_account_id_key";
--   ALTER TABLE "whatsapp_outbox" DROP COLUMN "channel_account_id";
--   ALTER TABLE "whatsapp_instances" DROP COLUMN "scope", DROP COLUMN "provider", DROP COLUMN "organization_id", DROP COLUMN "channel_account_id";

-- AlterTable
ALTER TABLE "whatsapp_instances" ADD COLUMN     "channel_account_id" TEXT,
ADD COLUMN     "organization_id" TEXT,
ADD COLUMN     "provider" TEXT,
ADD COLUMN     "scope" TEXT;

-- AlterTable
ALTER TABLE "whatsapp_outbox" ADD COLUMN     "channel_account_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_instances_channel_account_id_key" ON "whatsapp_instances"("channel_account_id");

-- AddForeignKey
ALTER TABLE "whatsapp_instances" ADD CONSTRAINT "whatsapp_instances_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "whatsapp_instances" ADD CONSTRAINT "whatsapp_instances_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "whatsapp_outbox" ADD CONSTRAINT "whatsapp_outbox_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

-- Só SQL
ALTER TABLE "whatsapp_instances" ADD CONSTRAINT "whatsapp_instances_provider_chk" CHECK ("provider" IS NULL OR "provider" IN ('evogo', 'evolution')) NOT VALID;
ALTER TABLE "whatsapp_instances" ADD CONSTRAINT "whatsapp_instances_scope_chk" CHECK ("scope" IS NULL OR "scope" IN ('CLIENT', 'AGENCY_SHARED')) NOT VALID;
ALTER TABLE "whatsapp_instances" ADD CONSTRAINT "whatsapp_instances_cliente_chk" CHECK ("scope" IS NULL OR ("scope" = 'CLIENT') = ("client_id" IS NOT NULL)) NOT VALID;
