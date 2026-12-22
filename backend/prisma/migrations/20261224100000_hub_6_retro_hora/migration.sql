SET lock_timeout = '3s';

-- HUB.6: retro da linha de base (Black Friday 2025). Duas tabelas novas e vazias; só o scripts/hub-backfill.mjs
-- grava nelas, e só com HUB_BACKFILL_ENABLED=1. Nada do app lê ainda (a HUB.21 usa a mesma tabela).
-- Aditiva (docs/MIGRACOES.md, N-1): FKs e CHECK entram NOT VALID. Sem índice além das chaves primárias
-- (criadas com a tabela vazia, sem CONCURRENTLY). A chave primária (ad_account_id, date, hour) é a chave
-- única por conta e hora que torna a gravação idempotente.
-- Volta: docs/SQL_MANUAL.md, seção HUB.6.

CREATE TABLE "hub_retro_account_hour" (
    "ad_account_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "hour" SMALLINT NOT NULL,
    "client_id" TEXT NOT NULL,
    "timezone_name" TEXT,
    "currency" TEXT,
    "spend" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "inline_link_clicks" INTEGER NOT NULL DEFAULT 0,
    "actions" JSONB,
    "action_values" JSONB,
    "attribution_windows" TEXT NOT NULL,
    "api_version" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_retro_account_hour_pkey" PRIMARY KEY ("ad_account_id","date","hour")
);

CREATE TABLE "hub_backfill_progress" (
    "job" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "since" DATE NOT NULL,
    "until" DATE NOT NULL,
    "timezone_name" TEXT,
    "spend_days" JSONB,
    "covered" JSONB NOT NULL DEFAULT '[]',
    "first_hourly_day" DATE,
    "days_out_of_window" JSONB NOT NULL DEFAULT '[]',
    "rows" INTEGER NOT NULL DEFAULT 0,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "max_usage_pct" DOUBLE PRECISION,
    "last_error" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_backfill_progress_pkey" PRIMARY KEY ("job","ad_account_id")
);

ALTER TABLE "hub_retro_account_hour" ADD CONSTRAINT "hub_retro_account_hour_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "hub_backfill_progress" ADD CONSTRAINT "hub_backfill_progress_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- Só de SQL (docs/SQL_MANUAL.md)
-- Hora do fuso da conta, de 0 a 23.
ALTER TABLE "hub_retro_account_hour" ADD CONSTRAINT "hub_retro_account_hour_hour_chk"
    CHECK ("hour" BETWEEN 0 AND 23) NOT VALID;
