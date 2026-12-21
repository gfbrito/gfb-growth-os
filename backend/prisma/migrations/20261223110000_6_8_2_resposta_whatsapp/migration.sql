SET lock_timeout = '3s';
-- segunda-versao: 20261222110000_6_7_resposta_comentario

-- 6.8/2: sugestão de resposta da IA no WhatsApp em ai_suggestions, ligada à conversa.
-- Aditiva: uma coluna nula; CHECKs e FK entram NOT VALID (docs/MIGRACOES.md, N-1). Nenhum texto da conversa é guardado
-- aqui: o input_summary leva só ids e contagens. O envio fica na fila (whatsapp_outbox, source_type AI_REPLY).
--
-- ai_suggestions_alvo_chk (6.5/1, recriado na 6.7) passa a aceitar a conversa como alvo (conversa sem lead). É afrouxar,
-- não apertar: o código no ar (N-1) continua cumprindo a regra nova. A marca de segunda versão acima é exigida pelo CI
-- para o DROP CONSTRAINT; a pasta citada é a que deixou o CHECK como está hoje.
--
-- Volta (executar manualmente, na ordem de docs/SQL_MANUAL.md, seção 6.8/2): desligar AI_WHATSAPP_SUGGEST_ENABLED e esperar
-- a fila AI_REPLY esvaziar; backup e DELETE das sugestões de WhatsApp; voltar TODAS as instâncias do backend para a versão
-- anterior à 6.8/2 (o cliente Prisma novo lê conversation_id em toda listagem da 6.11); só então o DDL:
--   SET lock_timeout = '3s';
--   DELETE FROM "ai_suggestions" WHERE "conversation_id" IS NOT NULL;
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_alvo_chk";
--   ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_alvo_chk" CHECK (num_nonnulls("lead_id", "channel_contact_id", "comment_id") >= 1) NOT VALID;
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_conversa_fkey";
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_conversa_chk";
--   ALTER TABLE "ai_suggestions" DROP COLUMN "conversation_id";
--   (os dois índices das pastas 20261223110100 e 20261223110200 saem junto com a coluna)

ALTER TABLE "ai_suggestions" ADD COLUMN "conversation_id" TEXT;

ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_alvo_chk";
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_alvo_chk"
  CHECK (num_nonnulls("lead_id", "channel_contact_id", "comment_id", "conversation_id") >= 1) NOT VALID;

-- Conversa só no tipo de resposta no WhatsApp, e a resposta no WhatsApp sempre com a conversa.
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_conversa_chk"
  CHECK (("conversation_id" IS NULL) = ("type" <> 'WHATSAPP_REPLY')) NOT VALID;

-- Conversa apagada (exclusão do titular, offboarding) leva a sugestão junto. A mensagem enviada fica (chat_messages sem FK).
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_conversa_fkey"
  FOREIGN KEY ("conversation_id") REFERENCES "chat_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
