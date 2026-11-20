-- Webhooks de venda autenticados por cliente (PAY-2, LGPD-8, SECR-4).
-- Aditiva: colunas novas e nulas; sem segredo configurado o webhook responde 401.
ALTER TABLE "clients" ADD COLUMN "sales_webhook_secret" TEXT;
ALTER TABLE "clients" ADD COLUMN "kiwify_webhook_token" TEXT;
ALTER TABLE "clients" ADD COLUMN "hotmart_hottok" TEXT;
ALTER TABLE "clients" ADD COLUMN "eduzz_webhook_key" TEXT;
CREATE UNIQUE INDEX "clients_sales_webhook_secret_key" ON "clients"("sales_webhook_secret");
