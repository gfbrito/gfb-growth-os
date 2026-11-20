-- Lançamentos e WhatsApp: fila única de envios (outbox), freio por cliente, contador diário por chip,
-- autor das ações e mensagens de chat em tabela própria. Só ADD (expand); nada é apagado.

-- Freio de emergência por cliente
ALTER TABLE "clients" ADD COLUMN "whatsapp_sends_paused_at" TIMESTAMPTZ(3);
ALTER TABLE "clients" ADD COLUMN "whatsapp_sends_paused_by" TEXT;

-- SendGate: contador diário com dia de referência e intervalo mínimo aplicado no banco
ALTER TABLE "whatsapp_instances" ADD COLUMN "sent_count_day" TEXT;
ALTER TABLE "whatsapp_instances" ADD COLUMN "next_send_at" TIMESTAMPTZ(3);
ALTER TABLE "whatsapp_instances" ADD COLUMN "consecutive_failures" INTEGER NOT NULL DEFAULT 0;

-- Autor, motivo e tentativas
ALTER TABLE "launch_messages" ADD COLUMN "status_reason" TEXT;
ALTER TABLE "launch_messages" ADD COLUMN "created_by_user_id" TEXT;
ALTER TABLE "launch_scheduled_actions" ADD COLUMN "status_reason" TEXT;
ALTER TABLE "launch_scheduled_actions" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "launch_scheduled_actions" ADD COLUMN "created_by_user_id" TEXT;
ALTER TABLE "launch_creation_queue" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "launch_creation_queue" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(3);
ALTER TABLE "launch_creation_queue" ADD COLUMN "created_by_user_id" TEXT;
ALTER TABLE "launch_inbox_messages" ADD COLUMN "status_reason" TEXT;
ALTER TABLE "launch_inbox_messages" ADD COLUMN "replied_by_user_id" TEXT;

-- Fila única de envios
CREATE TABLE "whatsapp_outbox" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "instance_key" TEXT,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "launch_id" TEXT,
    "recipient" TEXT NOT NULL,
    "recipient_kind" TEXT NOT NULL,
    "recipient_name" TEXT,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "status_reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "provider_message_id" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),
    CONSTRAINT "whatsapp_outbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "whatsapp_outbox_source_type_source_id_recipient_key" ON "whatsapp_outbox"("source_type", "source_id", "recipient");
CREATE INDEX "whatsapp_outbox_status_next_attempt_at_idx" ON "whatsapp_outbox"("status", "next_attempt_at");
CREATE INDEX "whatsapp_outbox_client_id_sent_at_idx" ON "whatsapp_outbox"("client_id", "sent_at");

-- Mensagens de chat fora do JSON (DB-9)
CREATE TABLE "chat_messages" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "status_reason" TEXT,
    "outbox_id" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "chat_messages_conversation_id_created_at_idx" ON "chat_messages"("conversation_id", "created_at");

-- Cópia do histórico do JSON (a coluna antiga fica, só leitura, para rollback).
-- Mensagem da equipe gravada como "entregue" nunca saiu: vira NOT_SENT. O JSON só tinha "HH:MM": a data vira a da
-- migração, com a ordem do array preservada.
INSERT INTO "chat_messages" ("id", "conversation_id", "sender", "text", "status", "status_reason", "created_at")
SELECT
  c.id || ':' || m.pos,
  c.id,
  COALESCE(m.msg->>'sender', 'CONTACT'),
  COALESCE(m.msg->>'text', ''),
  CASE WHEN COALESCE(m.msg->>'sender', 'CONTACT') = 'CONTACT' THEN 'RECEIVED' ELSE 'NOT_SENT' END,
  CASE WHEN COALESCE(m.msg->>'sender', 'CONTACT') = 'CONTACT' THEN NULL
       ELSE 'Registrada antes do envio real existir: não saiu para o WhatsApp' END,
  CURRENT_TIMESTAMP + (m.pos || ' milliseconds')::interval
FROM "chat_conversations" c,
     jsonb_array_elements(CASE WHEN jsonb_typeof(c.messages) = 'array' THEN c.messages ELSE '[]'::jsonb END)
       WITH ORDINALITY AS m(msg, pos);

-- Status honesto do que foi gravado antes do executor existir (nada disso saiu para o WhatsApp)
UPDATE "launch_messages"
   SET "status" = 'NOT_SENT',
       "status_reason" = CASE WHEN "status" = 'SCHEDULED'
         THEN 'Agendada antes do envio real existir: reagende se ainda fizer sentido'
         ELSE 'Registrada antes do envio real existir: não saiu para o WhatsApp' END
 WHERE "status" IN ('SENT', 'DELIVERED', 'SCHEDULED', 'SENDING');
UPDATE "launch_scheduled_actions"
   SET "status" = 'NOT_SENT',
       "status_reason" = 'Registrada antes do executor existir: não foi aplicada no WhatsApp'
 WHERE "status" IN ('SCHEDULED', 'EXECUTED');
UPDATE "launch_inbox_messages"
   SET "status" = 'NOT_SENT',
       "status_reason" = 'Registrada antes do envio real existir: não saiu para o WhatsApp'
 WHERE "status" = 'SENT';
UPDATE "launch_creation_queue"
   SET "status" = 'FAILED', "error" = 'Enfileirado antes da criação real existir: peça os grupos de novo'
 WHERE "status" IN ('PENDING', 'CREATING');

-- Grupos com ID/convite inventados (invite_<slug>_<n>, linked_<n>) não recebem ninguém
UPDATE "launch_groups"
   SET "status" = 'PAUSED'
 WHERE "invite_url" ~ '^https://chat\.whatsapp\.com/(invite|linked)_';
