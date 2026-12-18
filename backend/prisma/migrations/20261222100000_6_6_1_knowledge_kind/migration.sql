SET lock_timeout = '3s';

-- 6.6/1: tipo do item da base de conhecimento (serviços, preços, horários, tom, o que nunca prometer, outros).
-- O montador da IA ordena por tipo: "o que nunca prometer" e "tom" entram primeiro e são os últimos a sair no teto.
-- Aditiva: coluna com default constante (só metadado no PostgreSQL 11+), toda linha existente fica 'OUTROS'.
-- O CHECK entra validado: nenhum código no ar (N-1) grava knowledge_items, e o default já cumpre o CHECK.
-- Down em docs/SQL_MANUAL.md.
ALTER TABLE "knowledge_items" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'OUTROS';
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_kind_chk"
  CHECK ("kind" IN ('NUNCA_PROMETER', 'TOM', 'SERVICOS', 'PRECOS', 'HORARIOS', 'OUTROS'));
