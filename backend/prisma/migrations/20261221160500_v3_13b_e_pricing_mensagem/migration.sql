SET lock_timeout = '3s';

-- C2: dados de cobrança recebidos no status; NULL significa desconhecido.
-- Volta: ALTER TABLE "chat_messages" DROP COLUMN "pricing_billable", DROP COLUMN "pricing_category";
ALTER TABLE "chat_messages" ADD COLUMN "pricing_category" TEXT,
                            ADD COLUMN "pricing_billable" BOOLEAN;
