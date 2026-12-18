SET lock_timeout = '3s';
-- segunda-versao: 20261221165100_6_5_1_qualificacao_fila

-- 6.7: sugestão de resposta a comentário do Instagram em ai_suggestions.
-- Aditiva: colunas novas, todas nulas (só metadado); CHECKs e FK entram NOT VALID (docs/MIGRACOES.md, N-1).
-- O alvo do comentário é (client_id, ig_user_id, comment_id), a chave de organic_comments. Nenhum texto do comentário
-- é guardado aqui: o input_summary leva só o id.
-- Envio: send_status nulo (não aprovada ou outro tipo), SENDING (aprovada, envio em curso ou sem desfecho conhecido),
-- SENT (a Graph confirmou, com sent_reply_id), FAILED (a Graph recusou; send_error, sem reenvio automático).
--
-- ai_suggestions_alvo_chk (6.5/1) passa a aceitar o comentário como alvo. É afrouxar, não apertar: o código no ar
-- (N-1) continua cumprindo a regra nova. A marca de segunda versão acima é exigida pelo CI para o DROP CONSTRAINT.
--
-- Volta (executar manualmente, na ordem de docs/SQL_MANUAL.md, seção 6.7): desligar AI_COMMENT_REPLY_ENABLED e
-- esperar os envios; backup e DELETE das sugestões de comentário; voltar TODAS as instâncias do backend para a versão
-- anterior à 6.7 (o código novo lê as colunas em toda listagem da 6.11, mesmo com a chave desligada); só então o DDL:
--   SET lock_timeout = '3s';
--   DELETE FROM "ai_suggestions" WHERE "comment_id" IS NOT NULL;
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_alvo_chk";
--   ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_alvo_chk" CHECK (num_nonnulls("lead_id", "channel_contact_id") >= 1) NOT VALID;
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_comentario_fkey";
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_comentario_chk";
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_envio_chk";
--   ALTER TABLE "ai_suggestions" DROP COLUMN "ig_user_id", DROP COLUMN "comment_id", DROP COLUMN "send_status",
--     DROP COLUMN "sent_at", DROP COLUMN "sent_reply_id", DROP COLUMN "send_error";
--   (os dois índices das pastas 20261222110100 e 20261222110200 saem junto com a coluna)

ALTER TABLE "ai_suggestions"
  ADD COLUMN "ig_user_id" TEXT,
  ADD COLUMN "comment_id" TEXT,
  ADD COLUMN "send_status" TEXT,
  ADD COLUMN "sent_at" TIMESTAMPTZ(3),
  ADD COLUMN "sent_reply_id" TEXT,
  ADD COLUMN "send_error" TEXT;

ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_alvo_chk";
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_alvo_chk"
  CHECK (num_nonnulls("lead_id", "channel_contact_id", "comment_id") >= 1) NOT VALID;

-- Comentário: conta e id juntos, só no tipo de resposta a comentário.
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_comentario_chk"
  CHECK (("comment_id" IS NULL) = ("ig_user_id" IS NULL) AND ("comment_id" IS NULL OR "type" = 'INSTAGRAM_COMMENT_REPLY')) NOT VALID;

-- Envio: estado fechado; SENT exige a confirmação da Graph (id da resposta e hora).
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_envio_chk"
  CHECK ("send_status" IS NULL
    OR ("send_status" IN ('SENDING', 'FAILED') AND "status" IN ('APPROVED', 'EDITED'))
    OR ("send_status" = 'SENT' AND "status" IN ('APPROVED', 'EDITED') AND "sent_reply_id" IS NOT NULL AND "sent_at" IS NOT NULL)) NOT VALID;

-- Comentário apagado da base local (conta do Instagram removida do cliente) leva a sugestão junto.
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_comentario_fkey"
  FOREIGN KEY ("client_id", "ig_user_id", "comment_id") REFERENCES "organic_comments"("client_id", "ig_user_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
