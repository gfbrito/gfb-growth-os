SET lock_timeout = '3s';

-- GT.2: task_history.author_id, anulável e sem backfill (o histórico antigo fica sem id; authorName continua).
-- Nulo também para evento do sistema, sem autor humano. Os escritores atuais seguem gravando como antes
-- (o authorId nos escritores é a GT.3). Aditiva (docs/MIGRACOES.md, N-1): coluna anulável sem default,
-- FK NOT VALID, ON DELETE SET NULL (como ai_suggestions/outros autores opcionais: excluir usuário não apaga histórico).
-- A FK não tem índice: a tabela é lida por task_id e ninguém busca por autor ainda.
-- Volta: docs/SQL_MANUAL.md, seção GT.2.

ALTER TABLE "task_history" ADD COLUMN "author_id" TEXT;

ALTER TABLE "task_history" ADD CONSTRAINT "task_history_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
