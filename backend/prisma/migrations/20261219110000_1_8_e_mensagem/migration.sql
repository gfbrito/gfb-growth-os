SET lock_timeout = '3s';

-- origin sem DEFAULT de propósito (D18 provisória): nulo = histórico ou indefinido até a 1.9 gravar a origem.
-- Assim as mensagens novas do código atual não recebem a marca de histórico ('HISTORY', plano L1016/L1125).
ALTER TABLE "chat_messages"
  ADD COLUMN "client_id" TEXT,
  ADD COLUMN "number_id" TEXT,
  ADD COLUMN "direction" TEXT,
  ADD COLUMN "kind" TEXT,
  ADD COLUMN "origin" TEXT,
  ADD COLUMN "message_at" TIMESTAMPTZ(3),
  ADD COLUMN "provider_message_id" TEXT,
  ADD COLUMN "delivery_status" TEXT,
  ADD COLUMN "delivered_at" TIMESTAMPTZ(3),
  ADD COLUMN "read_at" TIMESTAMPTZ(3),
  ADD COLUMN "delivery_error" TEXT;

-- Volta:
-- ALTER TABLE "chat_messages" DROP COLUMN "delivery_error", DROP COLUMN "read_at", DROP COLUMN "delivered_at", DROP COLUMN "delivery_status", DROP COLUMN "provider_message_id", DROP COLUMN "message_at", DROP COLUMN "origin", DROP COLUMN "kind", DROP COLUMN "direction", DROP COLUMN "number_id", DROP COLUMN "client_id";
