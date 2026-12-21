-- Roteiro do coordenador (6.5/1, R5 da revisão da 6.10). Este arquivo NÃO roda sozinho no deploy: o nome não é de pasta de migração.
-- (a) Rodar no banco real, só leitura: BEGIN READ ONLY; <esta consulta> ROLLBACK;
-- (b) Com zero linha e o escritor da 6.5/1 no ar há 7 dias, criar a migração <data>_6_5_1_validar com
--     SET lock_timeout = '3s'; e ALTER TABLE "ai_suggestions" VALIDATE CONSTRAINT "ai_suggestions_alvo_chk";
-- (c) No mesmo PR: git mv scripts/precheck/6_5_1_validar.sql scripts/precheck/<data>_6_5_1_validar.sql,
--     para o deploy.sh repetir a checagem antes do deploy.
-- (d) Com linha, não validar: a sugestão sem titular só sai no offboarding do cliente; apagar por script em lotes e repetir.
-- 6.7: o alvo pode ser também o comentário (comment_id); 6.8/2: ou a conversa do WhatsApp (conversation_id). A mesma consulta vale para validar a versão nova do CHECK.
-- Saída: (constraint, tabela, id). Só ids, nunca texto da sugestão.
SELECT 'ai_suggestions_alvo_chk' AS constraint_name, 'ai_suggestions' AS tabela, id
FROM ai_suggestions
WHERE num_nonnulls("lead_id", "channel_contact_id", "comment_id", "conversation_id") = 0
LIMIT 20;
