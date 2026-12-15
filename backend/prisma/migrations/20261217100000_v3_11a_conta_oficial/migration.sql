SET lock_timeout = '3s';

-- V3.11a: lugar do token e da situação da conta oficial. Só aditiva: colunas anuláveis sem DEFAULT,
-- CHECKs NOT VALID (valem para linha nova). Nenhuma linha entra aqui; quem grava vem depois da D8 e da D11.
-- O VALIDATE é migração separada, quando o código que grava estiver no ar.
-- Volta (somente com a porta oficial parada e o token anotado fora do banco):
--   ALTER TABLE "whatsapp_cloud_accounts" DROP CONSTRAINT "whatsapp_cloud_accounts_status_chk";
--   ALTER TABLE "whatsapp_cloud_accounts" DROP CONSTRAINT "whatsapp_cloud_accounts_token_v3_chk";
--   ALTER TABLE "whatsapp_cloud_accounts" DROP COLUMN "status_reason";
--   ALTER TABLE "whatsapp_cloud_accounts" DROP COLUMN "status";
--   ALTER TABLE "whatsapp_cloud_accounts" DROP COLUMN "token_updated_at";
--   ALTER TABLE "whatsapp_cloud_accounts" DROP COLUMN "access_token";

ALTER TABLE "whatsapp_cloud_accounts" ADD COLUMN "access_token" TEXT;
ALTER TABLE "whatsapp_cloud_accounts" ADD COLUMN "token_updated_at" TIMESTAMPTZ(3);
ALTER TABLE "whatsapp_cloud_accounts" ADD COLUMN "status" TEXT;
ALTER TABLE "whatsapp_cloud_accounts" ADD COLUMN "status_reason" TEXT;

-- Só SQL
ALTER TABLE "whatsapp_cloud_accounts" ADD CONSTRAINT "whatsapp_cloud_accounts_token_v3_chk" CHECK ("access_token" IS NULL OR "access_token" LIKE 'enc:v3:%') NOT VALID;
ALTER TABLE "whatsapp_cloud_accounts" ADD CONSTRAINT "whatsapp_cloud_accounts_status_chk" CHECK ("status" IS NULL OR "status" IN ('CONNECTED', 'NEEDS_PAYMENT', 'TOKEN_INVALID', 'DISABLED')) NOT VALID;
