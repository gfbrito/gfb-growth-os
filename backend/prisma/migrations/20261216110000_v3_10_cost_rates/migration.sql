SET lock_timeout = '3s';

-- V3.10 (C1): tarifa por categoria com vigência. Tabela nova e vazia; ninguém grava nem lê até a V3.10-imp e a V3.13b.
-- Tarifa nova é linha nova (outra valid_from), nunca UPDATE do valor. Sem client_id: a tarifa é da Meta, igual para a agência.
-- Volta:
--   DROP TABLE "cost_rates";

-- CreateTable
CREATE TABLE "cost_rates" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "amount" DECIMAL(12,6) NOT NULL,
    "currency" TEXT NOT NULL,
    "valid_from" DATE NOT NULL,
    "read_at" DATE NOT NULL,
    "source_url" TEXT NOT NULL,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cost_rates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cost_rates_provider_category_country_currency_valid_from_key" ON "cost_rates"("provider", "category", "country", "currency", "valid_from");

-- AddForeignKey
ALTER TABLE "cost_rates" ADD CONSTRAINT "cost_rates_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Só SQL (tabela vazia, então entram validados)
ALTER TABLE "cost_rates" ADD CONSTRAINT "cost_rates_provider_chk" CHECK ("provider" IN ('meta_whatsapp'));
ALTER TABLE "cost_rates" ADD CONSTRAINT "cost_rates_category_chk" CHECK ("category" IN ('marketing', 'utility', 'authentication', 'service'));
ALTER TABLE "cost_rates" ADD CONSTRAINT "cost_rates_amount_chk" CHECK ("amount" >= 0);
ALTER TABLE "cost_rates" ADD CONSTRAINT "cost_rates_country_chk" CHECK ("country" ~ '^[A-Z]{2}$');
ALTER TABLE "cost_rates" ADD CONSTRAINT "cost_rates_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "cost_rates" ADD CONSTRAINT "cost_rates_source_url_chk" CHECK ("source_url" LIKE 'https://%');
