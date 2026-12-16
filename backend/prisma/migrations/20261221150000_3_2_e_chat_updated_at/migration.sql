SET lock_timeout = '3s';

-- 3.2-e: linhas existentes permanecem nulas; a escrita será implementada na 3.2.
-- Volta:
--   ALTER TABLE "chat_messages" DROP COLUMN "updated_at";
--   ALTER TABLE "chat_conversations" DROP COLUMN "updated_at";
ALTER TABLE "chat_conversations" ADD COLUMN "updated_at" TIMESTAMPTZ(3);
ALTER TABLE "chat_messages" ADD COLUMN "updated_at" TIMESTAMPTZ(3);
