-- Aviso de novo lead (Meta Lead Ads)
ALTER TABLE "clients" ADD COLUMN "lead_notify_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "clients" ADD COLUMN "lead_notify_whatsapp" TEXT;
ALTER TABLE "clients" ADD COLUMN "lead_notify_email" TEXT;

ALTER TABLE "ads_leads" ADD COLUMN "notified_at" TIMESTAMPTZ(3);
-- Leads que já existem não geram aviso
UPDATE "ads_leads" SET "notified_at" = CURRENT_TIMESTAMP;
CREATE INDEX "ads_leads_notified_at_idx" ON "ads_leads"("notified_at");

CREATE TABLE "app_settings" (
    "organization_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT,
    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("organization_id","key")
);

CREATE TABLE "lead_notify_forms" (
    "client_id" TEXT NOT NULL,
    "form_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "channels" JSONB NOT NULL DEFAULT '{"app": true, "whatsapp": true, "email": true}',
    "fields" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lead_notify_forms_pkey" PRIMARY KEY ("client_id","form_id")
);
