SET lock_timeout = '3s';

-- 2.1a-e: conversas existentes permanecem sem responsável; a aplicação fará a atribuição.
-- FK NOT VALID: validar em migração posterior após pelo menos sete dias de escrita em produção.
-- Volta:
--   ALTER TABLE "chat_conversations" DROP CONSTRAINT "chat_conversations_assigned_user_id_fkey";
--   ALTER TABLE "chat_conversations" DROP COLUMN "assigned_at", DROP COLUMN "assigned_user_id";
ALTER TABLE "chat_conversations" ADD COLUMN "assigned_user_id" TEXT, ADD COLUMN "assigned_at" TIMESTAMPTZ(3);
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_assigned_user_id_fkey" FOREIGN KEY ("assigned_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
