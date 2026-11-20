-- Mensagem de lançamento com mídia (só pela Evolution API): URL e tipo da mídia na fila de envio.
-- Aditiva: linhas existentes ficam sem mídia (texto puro).
ALTER TABLE "whatsapp_outbox" ADD COLUMN "media_url" TEXT;
ALTER TABLE "whatsapp_outbox" ADD COLUMN "media_type" TEXT;
