-- V3.2-i: índice da fila por conta de canal, sem travar a escrita do app (whatsapp_outbox já tem linhas).
-- Um comando só e sem SET lock_timeout: com dois comandos o Postgres abre transação e o CONCURRENTLY falha.
-- Depois do deploy, conferir que ficou válido:
--   SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid = '"whatsapp_outbox_channel_account_id_idx"'::regclass;
-- Se indisvalid for falso, apagar e rodar de novo. Volta:
--   DROP INDEX CONCURRENTLY IF EXISTS "whatsapp_outbox_channel_account_id_idx";
CREATE INDEX CONCURRENTLY IF NOT EXISTS "whatsapp_outbox_channel_account_id_idx" ON "whatsapp_outbox"("channel_account_id");
