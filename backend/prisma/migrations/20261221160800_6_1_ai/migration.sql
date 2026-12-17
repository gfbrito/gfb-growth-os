-- 6.1: tabelas vazias para sugestões e consumo mensal de IA.
-- Volta: DROP TABLE "ai_suggestions"; DROP TABLE "ai_usage"; DROP INDEX "leads_id_client_id_key";
SET lock_timeout = '5s';
CREATE UNIQUE INDEX "leads_id_client_id_key" ON "leads"("id", "client_id");
CREATE TABLE "ai_suggestions" (
  "id" TEXT PRIMARY KEY,
  "organization_id" TEXT NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "client_id" TEXT NOT NULL REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "lead_id" TEXT,
  "channel_contact_id" TEXT,
  "type" TEXT NOT NULL CHECK ("type" IN ('LEAD_QUALIFICATION', 'INSTAGRAM_COMMENT_REPLY', 'WHATSAPP_REPLY', 'CONVERSATION_SUMMARY')),
  "input_summary" TEXT NOT NULL,
  "output" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "input_tokens" INTEGER NOT NULL,
  "output_tokens" INTEGER NOT NULL,
  "cost_usd" DECIMAL(18,8) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING', 'APPROVED', 'EDITED', 'REJECTED')),
  "edited_output" TEXT,
  "reviewed_by_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "reviewed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "ai_suggestions_lead_id_client_id_fkey" FOREIGN KEY ("lead_id", "client_id") REFERENCES "leads"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ai_suggestions_channel_contact_id_client_id_fkey" FOREIGN KEY ("channel_contact_id", "client_id") REFERENCES "channel_contacts"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "ai_suggestions_organization_id_client_id_status_created_at_idx" ON "ai_suggestions"("organization_id", "client_id", "status", "created_at");
CREATE INDEX "ai_suggestions_org_client_created_idx" ON "ai_suggestions"("organization_id", "client_id", "created_at");
CREATE INDEX "ai_suggestions_lead_client_idx" ON "ai_suggestions"("lead_id", "client_id");
CREATE INDEX "ai_suggestions_contact_client_idx" ON "ai_suggestions"("channel_contact_id", "client_id");
CREATE INDEX "ai_suggestions_reviewed_by_id_idx" ON "ai_suggestions"("reviewed_by_id");
CREATE TABLE "ai_usage" (
  "id" TEXT PRIMARY KEY,
  "organization_id" TEXT NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "client_id" TEXT NOT NULL REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "month" DATE NOT NULL CHECK ("month" = date_trunc('month', "month")::date),
  "input_tokens" BIGINT NOT NULL DEFAULT 0,
  "output_tokens" BIGINT NOT NULL DEFAULT 0,
  "cost_usd" DECIMAL(18,8) NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL
);
CREATE UNIQUE INDEX "ai_usage_organization_id_client_id_month_key" ON "ai_usage"("organization_id", "client_id", "month");
CREATE INDEX "ai_usage_month_idx" ON "ai_usage"("month");
