-- Mudança de etapa do funil não liga mais o CRM dentro da transação: marca pendente e reprocessa depois.
ALTER TABLE "ads_leads" ADD COLUMN "crm_sync_pending_at" TIMESTAMP(3);
CREATE INDEX "ads_leads_crm_sync_pending_at_idx" ON "ads_leads"("crm_sync_pending_at");
