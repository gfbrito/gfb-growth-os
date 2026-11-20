-- LGPD do CRM (LGPD-10, DB-5, DB-6) e ligação lead de anúncio ↔ contato do CRM (SA-4).

-- Base legal e data do consentimento do titular
ALTER TABLE "leads" ADD COLUMN "legal_basis" TEXT;
ALTER TABLE "leads" ADD COLUMN "consent_at" TEXT;

-- Listagem do CRM ordena por created_at dentro do cliente
CREATE INDEX "leads_client_id_created_at_idx" ON "leads"("client_id", "created_at" DESC);

-- FKs para clients com cascata (offboarding apaga tudo do cliente). NOT VALID: vale para linhas novas
-- sem travar nem falhar por órfãos antigos. Depois de conferir os órfãos (SELECT ... WHERE NOT EXISTS),
-- rodar: ALTER TABLE "leads" VALIDATE CONSTRAINT "leads_client_id_fkey"; idem para orders.
ALTER TABLE "leads" ADD CONSTRAINT "leads_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "orders" ADD CONSTRAINT "orders_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

-- Lead de anúncio ligado ao contato do CRM (preenchido quando o funil chega a VENDA)
ALTER TABLE "ads_leads" ADD COLUMN "crm_lead_id" TEXT;
CREATE INDEX "ads_leads_client_id_crm_lead_id_idx" ON "ads_leads"("client_id", "crm_lead_id");
