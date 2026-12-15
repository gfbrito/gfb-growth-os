SET lock_timeout = '3s';

ALTER TABLE "chat_conversations"
  ADD COLUMN "last_message_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_inbound_at" TIMESTAMPTZ(3),
  ADD COLUMN "contact_key" TEXT;

-- Volta:
-- ALTER TABLE "chat_conversations" DROP COLUMN "contact_key", DROP COLUMN "last_inbound_at", DROP COLUMN "last_message_at";
