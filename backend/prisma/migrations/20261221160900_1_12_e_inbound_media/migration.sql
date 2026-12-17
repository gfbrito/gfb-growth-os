SET lock_timeout = '3s';
-- 1.12-e: fila de mídia recebida (uma por vez por cliente) e origem/vencimento em media_assets (D17: 90 dias).
-- Volta:
--   DROP INDEX "inbound_media_jobs_one_processing_uq"; DROP INDEX "inbound_media_jobs_claim_idx"; DROP INDEX "inbound_media_jobs_message_uq"; DROP TABLE "inbound_media_jobs";
--   DROP INDEX "media_assets_expires_idx"; ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_source_chk";
--   ALTER TABLE "media_assets" DROP COLUMN "source", DROP COLUMN "expires_at";
ALTER TABLE "media_assets" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'UPLOAD', ADD COLUMN "expires_at" TIMESTAMPTZ(3);
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_source_chk" CHECK ("source" IN ('UPLOAD', 'INBOUND')) NOT VALID;
CREATE INDEX "media_assets_expires_idx" ON "media_assets"("expires_at") WHERE "expires_at" IS NOT NULL;
CREATE TABLE "inbound_media_jobs" (
  "id" BIGSERIAL NOT NULL, "inbound_item_id" BIGINT, "client_id" TEXT NOT NULL, "organization_id" TEXT NOT NULL,
  "channel_account_id" TEXT NOT NULL, "message_id" TEXT, "provider_message_id" TEXT NOT NULL, "provider" TEXT NOT NULL,
  "media_ref" TEXT, "state" TEXT NOT NULL DEFAULT 'recebido', "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "locked_until" TIMESTAMPTZ(3), "last_error" TEXT, "asset_id" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inbound_media_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inbound_media_jobs_provider_chk" CHECK ("provider" IN ('meta', 'evogo', 'evolution')),
  CONSTRAINT "inbound_media_jobs_state_chk" CHECK ("state" IN ('recebido', 'processando', 'feito', 'falhou', 'ignorado')),
  CONSTRAINT "inbound_media_jobs_item_fkey" FOREIGN KEY ("inbound_item_id") REFERENCES "inbound_items"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "inbound_media_jobs_client_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "inbound_media_jobs_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "inbound_media_jobs_account_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "inbound_media_jobs_message_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "inbound_media_jobs_asset_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "inbound_media_jobs_message_uq" ON "inbound_media_jobs"("channel_account_id", "provider_message_id");
CREATE INDEX "inbound_media_jobs_claim_idx" ON "inbound_media_jobs"("client_id", "next_at") WHERE "state" IN ('recebido', 'processando');
CREATE UNIQUE INDEX "inbound_media_jobs_one_processing_uq" ON "inbound_media_jobs"("client_id") WHERE "state" = 'processando';
COMMENT ON COLUMN "inbound_media_jobs"."media_ref" IS 'Pode conter URL assinada (credencial de vida curta). Zerado ao terminar o job (feito, falhou ou ignorado). Nunca vai para log nem para SELECT * em ferramentas de suporte.';
