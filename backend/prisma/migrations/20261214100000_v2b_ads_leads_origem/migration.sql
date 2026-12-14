SET lock_timeout = '3s';

-- V2b: origem do lead e grupo do sorteio (aditiva, sem default; nada grava ainda).
-- CHECK entra NOT VALID (tabela com dados); VALIDATE vai no segundo PR, 7 dias depois do código que grava.
-- Volta:
--   ALTER TABLE "ads_leads" DROP CONSTRAINT IF EXISTS "ads_leads_kick_arm_chk";
--   ALTER TABLE "ads_leads" DROP CONSTRAINT IF EXISTS "ads_leads_received_via_chk";
--   ALTER TABLE "ads_leads" DROP COLUMN IF EXISTS "kick_arm", DROP COLUMN IF EXISTS "webhook_received_at", DROP COLUMN IF EXISTS "received_via";

-- AlterTable
ALTER TABLE "ads_leads" ADD COLUMN     "received_via" TEXT,
ADD COLUMN     "webhook_received_at" TIMESTAMPTZ(3),
ADD COLUMN     "kick_arm" TEXT;

ALTER TABLE "ads_leads" ADD CONSTRAINT "ads_leads_received_via_chk"
  CHECK ("received_via" IS NULL OR "received_via" IN ('webhook', 'busca')) NOT VALID;
ALTER TABLE "ads_leads" ADD CONSTRAINT "ads_leads_kick_arm_chk"
  CHECK ("kick_arm" IS NULL OR "kick_arm" IN ('A', 'B')) NOT VALID;
