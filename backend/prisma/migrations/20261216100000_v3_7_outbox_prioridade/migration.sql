SET lock_timeout = '3s';

-- V3.7 (1.11a): prioridade da fila. Só aditiva; ninguém grava nem lê até a V3.7-a.
-- 0 resposta ao lead, 1 automação, 2 envio em massa; menor sai primeiro. Nulo = normal (a V3.7-a decide o peso).
-- Sem valor padrão e CHECK NOT VALID: nada reescreve nem varre a tabela. Índice de ordenação vem com a V3.7-a.
-- Volta:
--   ALTER TABLE "whatsapp_outbox" DROP CONSTRAINT "whatsapp_outbox_priority_chk";
--   ALTER TABLE "whatsapp_outbox" DROP COLUMN "priority";

-- AlterTable
ALTER TABLE "whatsapp_outbox" ADD COLUMN     "priority" SMALLINT;

-- Só SQL
ALTER TABLE "whatsapp_outbox" ADD CONSTRAINT "whatsapp_outbox_priority_chk" CHECK ("priority" IS NULL OR "priority" IN (0, 1, 2)) NOT VALID;
