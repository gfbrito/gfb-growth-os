-- Aviso de novo lead: estado, tentativas e reenvio (auditoria P0-1). Aditiva.
-- Linhas existentes ficam PENDING; as que já têm notified_at continuam tratadas (o despachante só pega notified_at IS NULL).
ALTER TABLE "ads_leads" ADD COLUMN IF NOT EXISTS "notify_status" TEXT NOT NULL DEFAULT 'PENDING';
ALTER TABLE "ads_leads" ADD COLUMN IF NOT EXISTS "notify_attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ads_leads" ADD COLUMN IF NOT EXISTS "notify_next_at" TIMESTAMPTZ(3);
ALTER TABLE "ads_leads" ADD COLUMN IF NOT EXISTS "notify_error" TEXT;
