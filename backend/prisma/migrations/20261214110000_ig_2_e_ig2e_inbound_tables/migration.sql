SET lock_timeout = '3s';

-- IG.2-e: entrada de eventos do canal (só schema; nada grava até a IG.2r). Tabelas novas e vazias: CHECKs entram validados.
-- D88 provisória: Instagram em paralelo com a V3, motor único. D90 provisória: body apagado depois de processado, no máximo 7 dias.
-- Volta, nesta ordem:
--   DROP TRIGGER "inbound_items_recusa_troca_de_dono" ON "inbound_items";
--   DROP TRIGGER "channel_accounts_recusa_troca_de_dono" ON "channel_accounts";
--   DROP FUNCTION "recusa_troca_de_dono"();
--   DROP TABLE "inbound_items";
--   DROP TABLE "inbound_events";
--   DROP TABLE "channel_accounts";

-- CreateTable
CREATE TABLE "channel_accounts" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "client_id" TEXT,
    "organization_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "active_since" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_at" TIMESTAMPTZ(3),
    "meta_app_key" TEXT NOT NULL,
    "login_type" TEXT NOT NULL,
    "page_id" TEXT,
    "subscribed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbound_events" (
    "id" BIGSERIAL NOT NULL,
    "channel" TEXT NOT NULL,
    "meta_app_key" TEXT,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "body" JSONB,
    "body_bytes" INTEGER,
    "body_purged_at" TIMESTAMPTZ(3),

    CONSTRAINT "inbound_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbound_items" (
    "id" BIGSERIAL NOT NULL,
    "event_id" BIGINT,
    "channel" TEXT NOT NULL,
    "channel_account_id" TEXT,
    "external_account_id" TEXT NOT NULL,
    "sender_external_id" TEXT,
    "client_id" TEXT,
    "organization_id" TEXT,
    "scope" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'recebido',
    "via" TEXT NOT NULL DEFAULT 'webhook',
    "optout_candidate" BOOLEAN NOT NULL DEFAULT false,
    "meta_app_key" TEXT,
    "provider_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbound_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_accounts_client_id_idx" ON "channel_accounts"("client_id");

-- CreateIndex
CREATE INDEX "channel_accounts_organization_id_idx" ON "channel_accounts"("organization_id");

-- CreateIndex
CREATE INDEX "inbound_items_ordem_contato_idx" ON "inbound_items"("channel", "external_account_id", "sender_external_id", "provider_at");

-- CreateIndex
CREATE INDEX "inbound_items_event_id_idx" ON "inbound_items"("event_id");

-- CreateIndex
CREATE INDEX "inbound_items_channel_account_id_idx" ON "inbound_items"("channel_account_id");

-- CreateIndex
CREATE INDEX "inbound_items_client_id_idx" ON "inbound_items"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_items_dedupe_uniq" ON "inbound_items"("channel", "external_account_id", "dedupe_key");

-- AddForeignKey
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "inbound_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só de SQL (docs/SQL_MANUAL.md)
CREATE UNIQUE INDEX "channel_accounts_active_uniq" ON "channel_accounts"("channel", "external_id") WHERE "status" = 'active';

ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_channel_chk"
    CHECK ("channel" IN ('instagram', 'whatsapp'));
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_scope_chk"
    CHECK ("scope" IN ('CLIENT', 'AGENCY_SHARED', 'MASTER'));
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_cliente_chk"
    CHECK ("client_id" IS NOT NULL OR "scope" = 'MASTER');
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_status_chk"
    CHECK ("status" IN ('active', 'released'));
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_released_chk"
    CHECK (("status" = 'released') = ("released_at" IS NOT NULL));

ALTER TABLE "inbound_events" ADD CONSTRAINT "inbound_events_channel_chk"
    CHECK ("channel" IN ('instagram', 'whatsapp'));

ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_channel_chk"
    CHECK ("channel" IN ('instagram', 'whatsapp'));
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_scope_chk"
    CHECK ("scope" IN ('CLIENT', 'MASTER', 'UNKNOWN'));
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_state_chk"
    CHECK ("state" IN ('recebido', 'processando', 'feito', 'falhou', 'ignorado'));
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_via_chk"
    CHECK ("via" IN ('webhook', 'poll'));
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_cliente_chk"
    CHECK ("scope" <> 'CLIENT' OR "client_id" IS NOT NULL);
ALTER TABLE "inbound_items" ADD CONSTRAINT "inbound_items_sem_dono_chk"
    CHECK ("client_id" IS NOT NULL OR ("scope" = 'MASTER' AND "organization_id" IS NOT NULL) OR "state" = 'ignorado');

CREATE INDEX "inbound_items_fila_idx" ON "inbound_items"("state", "locked_until") WHERE "state" IN ('recebido', 'processando');

-- Reatribuir nunca é UPDATE de dono: libera a conta (released) e cria outra linha.
CREATE FUNCTION "recusa_troca_de_dono"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
        RAISE EXCEPTION 'troca de dono por UPDATE não é aceita; libere a conta e crie outra';
    END IF;
    -- Separado: channel_accounts não tem channel_account_id.
    IF TG_TABLE_NAME = 'inbound_items' THEN
        IF NEW.channel_account_id IS DISTINCT FROM OLD.channel_account_id THEN
            RAISE EXCEPTION 'troca de dono por UPDATE não é aceita; libere a conta e crie outra';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "channel_accounts_recusa_troca_de_dono"
    BEFORE UPDATE ON "channel_accounts"
    FOR EACH ROW EXECUTE FUNCTION "recusa_troca_de_dono"();

CREATE TRIGGER "inbound_items_recusa_troca_de_dono"
    BEFORE UPDATE ON "inbound_items"
    FOR EACH ROW EXECUTE FUNCTION "recusa_troca_de_dono"();
