SET lock_timeout = '3s';

CREATE TABLE "instagram_outbox" (
  "id" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "channel_account_id" TEXT NOT NULL,
  "channel_contact_id" TEXT NOT NULL,
  "source_type" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "comment_id" TEXT,
  "text" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "attempt_times" TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
  "ambiguous" BOOLEAN NOT NULL DEFAULT false,
  "presumed" BOOLEAN NOT NULL DEFAULT false,
  "retry_reason" TEXT,
  "provider_message_id" TEXT,
  "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "locked_until" TIMESTAMPTZ(3),
  "lock_owner" TEXT,
  "last_attempt_at" TIMESTAMPTZ(3),
  "last_error" TEXT,
  "sent_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "instagram_outbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "instagram_outbox_status_chk" CHECK ("status" IN ('PENDING', 'SENDING', 'RETRY', 'SENT', 'FAILED', 'NOT_SENT', 'SKIPPED', 'CANCELED')),
  CONSTRAINT "instagram_outbox_attempts_chk" CHECK ("attempts" >= 0)
);

CREATE UNIQUE INDEX "instagram_outbox_source_id_key" ON "instagram_outbox"("source_id");
CREATE UNIQUE INDEX "instagram_outbox_account_comment_key" ON "instagram_outbox"("channel_account_id", "comment_id") WHERE "comment_id" IS NOT NULL;
CREATE INDEX "instagram_outbox_client_id_idx" ON "instagram_outbox"("client_id");
CREATE INDEX "instagram_outbox_status_next_attempt_at_idx" ON "instagram_outbox"("status", "next_attempt_at");
CREATE INDEX "instagram_outbox_channel_account_id_last_attempt_at_idx" ON "instagram_outbox"("channel_account_id", "last_attempt_at");
CREATE INDEX "instagram_outbox_channel_account_id_sent_at_idx" ON "instagram_outbox"("channel_account_id", "sent_at");
CREATE INDEX "instagram_outbox_channel_contact_id_idx" ON "instagram_outbox"("channel_contact_id");

ALTER TABLE "instagram_outbox" ADD CONSTRAINT "instagram_outbox_client_id_fkey"
  FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "instagram_outbox" ADD CONSTRAINT "instagram_outbox_channel_account_id_client_id_fkey"
  FOREIGN KEY ("channel_account_id", "client_id") REFERENCES "channel_accounts"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "instagram_outbox" ADD CONSTRAINT "instagram_outbox_channel_contact_id_channel_account_id_fkey"
  FOREIGN KEY ("channel_contact_id", "channel_account_id") REFERENCES "channel_contacts"("id", "channel_account_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Volta:
-- DROP TABLE "instagram_outbox";
