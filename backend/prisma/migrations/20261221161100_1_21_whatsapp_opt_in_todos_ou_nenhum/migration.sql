SET lock_timeout = '3s';

-- 1.21 (R1 da revisão da 1.21-e): a prova de permissão WhatsApp tem 4 campos que só valem juntos.
-- "Todos ou nenhum": whatsapp_opt_in_at, _source, _text_version e _category nulos juntos ou preenchidos juntos.
-- NOT VALID (política N-1, docs/MIGRACOES.md): não varre a tabela; vale para toda escrita nova.
-- VALIDATE CONSTRAINT em migração posterior, 7 dias depois do escritor da 1.21 em produção (docs/SQL_MANUAL.md).
-- Nenhum dado é alterado: as linhas antigas ficam com os 4 campos nulos (sem prova).

ALTER TABLE "leads" ADD CONSTRAINT "leads_whatsapp_opt_in_todos_chk"
  CHECK (num_nonnulls("whatsapp_opt_in_at", "whatsapp_opt_in_source", "whatsapp_opt_in_text_version", "whatsapp_opt_in_category") IN (0, 4)) NOT VALID;
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_whatsapp_opt_in_todos_chk"
  CHECK (num_nonnulls("whatsapp_opt_in_at", "whatsapp_opt_in_source", "whatsapp_opt_in_text_version", "whatsapp_opt_in_category") IN (0, 4)) NOT VALID;

-- Volta: executar manualmente; não mexe em dado.
-- SET lock_timeout = '3s';
-- ALTER TABLE "leads" DROP CONSTRAINT "leads_whatsapp_opt_in_todos_chk";
-- ALTER TABLE "channel_contacts" DROP CONSTRAINT "channel_contacts_whatsapp_opt_in_todos_chk";
