SET lock_timeout = '3s';

-- 0.12c: estado do aviso de lead por destino (aditiva, sem default).
-- Volta: ALTER TABLE "ads_leads" DROP COLUMN "notify_channels";

-- AlterTable
ALTER TABLE "ads_leads" ADD COLUMN     "notify_channels" JSONB;
