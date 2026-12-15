SET lock_timeout = '3s';

ALTER TABLE "chat_conversations" ADD COLUMN "number_id" TEXT;

-- Volta:
-- ALTER TABLE "chat_conversations" DROP COLUMN "number_id";
