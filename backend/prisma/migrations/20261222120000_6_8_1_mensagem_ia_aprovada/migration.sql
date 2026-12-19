SET lock_timeout = '3s';

-- 6.8/1: mensagem da IA no WhatsApp só depois da aprovação humana.
-- Aditiva: duas colunas nulas em chat_messages e um CHECK NOT VALID (docs/MIGRACOES.md, N-1). O CHECK vale para toda
-- linha nova ou alterada: sender 'AI' exige a sugestão de origem e quem aprovou. Nenhuma linha AI existe hoje.
-- Sem FK para ai_suggestions: a exclusão do titular e o offboarding apagam a sugestão, e a mensagem enviada continua
-- na conversa até sair pelo caminho dela.
--
-- Volta (executar manualmente, ver docs/SQL_MANUAL.md, seção 6.8/1): desligar AI_WHATSAPP_SUGGEST_ENABLED, voltar todas as
-- instâncias do backend para a versão anterior e só então:
--   SET lock_timeout = '3s';
--   ALTER TABLE "chat_messages" DROP CONSTRAINT "chat_messages_ia_aprovada_chk";
--   ALTER TABLE "chat_messages" DROP COLUMN "ai_suggestion_id", DROP COLUMN "approved_by_user_id";

ALTER TABLE "chat_messages"
  ADD COLUMN "ai_suggestion_id" TEXT,
  ADD COLUMN "approved_by_user_id" TEXT;

ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_ia_aprovada_chk"
  CHECK ("sender" <> 'AI' OR ("ai_suggestion_id" IS NOT NULL AND "approved_by_user_id" IS NOT NULL)) NOT VALID;
