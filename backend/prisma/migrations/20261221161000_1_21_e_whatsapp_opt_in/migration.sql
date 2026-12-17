SET lock_timeout = '3s';

-- Decisão do coordenador (17/12/2026): lista fechada de whatsapp_opt_in_source:
-- formulario_site, meta_lead_ads, whatsapp_contato, instagram_dm, checkout, importacao, cadastro_manual.

-- 1.21-e: prova de permissão para WhatsApp. Sem DEFAULT e sem backfill:
-- dados antigos ficam NULL (sem prova), mesmo com consent_at/base legal preenchidos.
-- Não se infere permissão a partir de formulário Meta, origem ou mensagens anteriores.

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "whatsapp_opt_in_at" TIMESTAMPTZ(3),
ADD COLUMN     "whatsapp_opt_in_category" TEXT,
ADD COLUMN     "whatsapp_opt_in_source" TEXT,
ADD COLUMN     "whatsapp_opt_in_text_version" TEXT;

-- AlterTable
ALTER TABLE "channel_contacts" ADD COLUMN     "whatsapp_opt_in_at" TIMESTAMPTZ(3),
ADD COLUMN     "whatsapp_opt_in_category" TEXT,
ADD COLUMN     "whatsapp_opt_in_source" TEXT,
ADD COLUMN     "whatsapp_opt_in_text_version" TEXT;

-- CreateIndex
CREATE INDEX "leads_client_opt_in_idx" ON "leads"("client_id", "whatsapp_opt_in_category", "whatsapp_opt_in_at");

-- CreateIndex
CREATE INDEX "channel_contacts_client_opt_in_idx" ON "channel_contacts"("client_id", "whatsapp_opt_in_category", "whatsapp_opt_in_at");

-- CHECKs NOT VALID: validar em migração posterior, após 7 dias com o escritor em produção.
ALTER TABLE "leads" ADD CONSTRAINT "leads_whatsapp_opt_in_category_chk"
  CHECK ("whatsapp_opt_in_category" IN ('marketing', 'utility')) NOT VALID;
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_whatsapp_opt_in_category_chk"
  CHECK ("whatsapp_opt_in_category" IN ('marketing', 'utility')) NOT VALID;

ALTER TABLE "leads" ADD CONSTRAINT "leads_whatsapp_opt_in_source_chk"
  CHECK ("whatsapp_opt_in_source" IN ('formulario_site', 'meta_lead_ads', 'whatsapp_contato', 'instagram_dm', 'checkout', 'importacao', 'cadastro_manual')) NOT VALID;
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_whatsapp_opt_in_source_chk"
  CHECK ("whatsapp_opt_in_source" IN ('formulario_site', 'meta_lead_ads', 'whatsapp_contato', 'instagram_dm', 'checkout', 'importacao', 'cadastro_manual')) NOT VALID;

COMMENT ON COLUMN "leads"."whatsapp_opt_in_at" IS
  '1.21: data da prova de permissão WhatsApp; NULL = sem prova. Não inferir de consent_at nem de formulário Meta. Excluída com o titular (LGPD).';
COMMENT ON COLUMN "channel_contacts"."whatsapp_opt_in_at" IS
  '1.21: data da prova de permissão WhatsApp; NULL = sem prova. Dados antigos permanecem NULL. Excluída com o contato (LGPD).';

-- Volta: executar manualmente, só após retirar os leitores/escritores destas colunas.
-- SET lock_timeout = '3s';
-- DROP INDEX "leads_client_opt_in_idx";
-- DROP INDEX "channel_contacts_client_opt_in_idx";
-- ALTER TABLE "leads" DROP CONSTRAINT "leads_whatsapp_opt_in_category_chk";
-- ALTER TABLE "channel_contacts" DROP CONSTRAINT "channel_contacts_whatsapp_opt_in_category_chk";
-- ALTER TABLE "leads" DROP CONSTRAINT "leads_whatsapp_opt_in_source_chk";
-- ALTER TABLE "channel_contacts" DROP CONSTRAINT "channel_contacts_whatsapp_opt_in_source_chk";
-- ALTER TABLE "leads" DROP COLUMN "whatsapp_opt_in_at", DROP COLUMN "whatsapp_opt_in_source", DROP COLUMN "whatsapp_opt_in_text_version", DROP COLUMN "whatsapp_opt_in_category";
-- ALTER TABLE "channel_contacts" DROP COLUMN "whatsapp_opt_in_at", DROP COLUMN "whatsapp_opt_in_source", DROP COLUMN "whatsapp_opt_in_text_version", DROP COLUMN "whatsapp_opt_in_category";
