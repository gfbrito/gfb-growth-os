SET lock_timeout = '3s';

-- D18 provisória: datas desconhecidas e histórico não fornecem base para resposta.
-- Volta:
--   DROP INDEX "chat_conversation_notes_client_conversation_idx";
--   DROP TABLE "chat_conversation_notes";
--   ALTER TABLE "chat_conversations" DROP CONSTRAINT "chat_conversations_situation_chk";
--   ALTER TABLE "chat_conversations" DROP COLUMN "situation", DROP COLUMN "first_inbound_at", DROP COLUMN "first_response_at";
ALTER TABLE "chat_conversations" ADD COLUMN "situation" TEXT, ADD COLUMN "first_inbound_at" TIMESTAMPTZ(3), ADD COLUMN "first_response_at" TIMESTAMPTZ(3);
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_situation_chk" CHECK ("situation" IS NULL OR "situation" IN ('OPEN', 'PENDING', 'RESOLVED')) NOT VALID;
CREATE TABLE "chat_conversation_notes" (
  "id" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "author_id" TEXT,
  "text" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_conversation_notes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_conversation_notes_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chat_conversation_notes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chat_conversation_notes_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "chat_conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chat_conversation_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "chat_conversation_notes_client_conversation_idx" ON "chat_conversation_notes"("client_id", "conversation_id", "created_at");
