SET lock_timeout = '3s';

-- HUB.4: regime fiscal versionado (tabela nova, só inserção) e entidade faturadora na conta de anúncio.
-- Aditiva; compatível com N-1 (docs/MIGRACOES.md). Os seeds entram por backend/scripts/hub-regimes-carga.mjs.
-- Volta manual transacional: docs/SQL_MANUAL.md, seção HUB.4.

ALTER TABLE "ads_accounts" ADD COLUMN     "billing_entity" TEXT,
ADD COLUMN     "billing_entity_source" TEXT;

CREATE TABLE "hub_tax_regime_versions" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "billing_entity" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "pay_mode" TEXT NOT NULL DEFAULT 'ANY',
    "delivery_country" TEXT NOT NULL DEFAULT 'ANY',
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "mode" TEXT NOT NULL,
    "components" JSONB NOT NULL,
    "factor_gross_over_net" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sources" JSONB NOT NULL,
    "confirmed_by" TEXT,
    "confirmed_at" TIMESTAMPTZ(3),
    "evidence_ref" TEXT,
    "supersedes" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_tax_regime_versions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "hub_tax_regime_versions_vigencia_idx" ON "hub_tax_regime_versions"("platform", "billing_entity", "currency", "valid_from");

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "ads_accounts" ADD CONSTRAINT "ads_accounts_billing_entity_chk"
    CHECK ("billing_entity" IN ('FSOB', 'FOREIGN', 'UNKNOWN')) NOT VALID;
ALTER TABLE "ads_accounts" ADD CONSTRAINT "ads_accounts_billing_entity_source_chk"
    CHECK ("billing_entity_source" IN ('INFERRED_CURRENCY', 'DOCUMENT', 'MANUAL')) NOT VALID;

ALTER TABLE "hub_tax_regime_versions" ADD CONSTRAINT "hub_tax_regime_versions_platform_chk" CHECK ("platform" IN ('META', 'GOOGLE'));
ALTER TABLE "hub_tax_regime_versions" ADD CONSTRAINT "hub_tax_regime_versions_entity_chk" CHECK ("billing_entity" IN ('FSOB', 'GOOGLE_BR', 'FOREIGN', 'ANY'));
ALTER TABLE "hub_tax_regime_versions" ADD CONSTRAINT "hub_tax_regime_versions_mode_chk" CHECK ("mode" IN ('NONE', 'IN', 'OUT', 'MIX'));
ALTER TABLE "hub_tax_regime_versions" ADD CONSTRAINT "hub_tax_regime_versions_status_chk" CHECK ("status" IN ('CONFIRMED', 'PROVISIONAL', 'UNKNOWN'));
ALTER TABLE "hub_tax_regime_versions" ADD CONSTRAINT "hub_tax_regime_versions_factor_chk" CHECK ("factor_gross_over_net" ~ '^[0-9]+(\.[0-9]+)?$');
ALTER TABLE "hub_tax_regime_versions" ADD CONSTRAINT "hub_tax_regime_versions_vigencia_chk" CHECK ("valid_to" > "valid_from");
ALTER TABLE "hub_tax_regime_versions" ADD CONSTRAINT "hub_tax_regime_versions_supersedes_chk" CHECK ("supersedes" <> "id");

CREATE FUNCTION "hub_tax_regime_somente_insercao"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'hub_tax_regime_versions é só inserção (corrija com linha nova em supersedes)';
END $$;
CREATE TRIGGER "hub_tax_regime_versions_no_update_delete" BEFORE UPDATE OR DELETE ON "hub_tax_regime_versions"
    FOR EACH ROW EXECUTE FUNCTION "hub_tax_regime_somente_insercao"();
CREATE TRIGGER "hub_tax_regime_versions_no_truncate" BEFORE TRUNCATE ON "hub_tax_regime_versions"
    FOR EACH STATEMENT EXECUTE FUNCTION "hub_tax_regime_somente_insercao"();
