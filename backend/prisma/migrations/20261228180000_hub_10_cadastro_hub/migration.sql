SET lock_timeout = '3s';

-- HUB.10 (PLANO_HUB 2 e 3.3): cadastro do hub. Lojas, identidades, afirmações por campo, grupo econômico e metas.
-- Aditiva (docs/MIGRACOES.md, N-1): seis tabelas novas e vazias, sem backfill (é a HUB.13) e sem escritor no app.
-- Tabela nova: CHECKs e FKs entram validados (nada a varrer); as FKs só pegam trava curta em clients e organizations.
-- Objetos só de SQL (CHECKs e índice único parcial) e script de volta: docs/SQL_MANUAL.md, seção HUB.10.

-- CreateTable
CREATE TABLE "hub_store_units" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "alcance" TEXT,
    "cnpj" TEXT,
    "lat" DECIMAL(9,6),
    "lng" DECIMAL(9,6),
    "geo_precision" TEXT,
    "ibge_city" TEXT,
    "uf" TEXT,
    "max_radius_km" INTEGER NOT NULL DEFAULT 15,
    "extra_cities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "extra_ufs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hours" JSONB NOT NULL DEFAULT '{}',
    "closures" JSONB NOT NULL DEFAULT '[]',
    "protected" BOOLEAN NOT NULL DEFAULT false,
    "protected_reason" TEXT,
    "protected_until" TIMESTAMPTZ(3),
    "pause_authorized_at" TIMESTAMPTZ(3),
    "pause_contract_version" TEXT,
    "field_trust" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_store_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hub_identities" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "unit_id" TEXT,
    "kind" TEXT NOT NULL,
    "value_norm" TEXT NOT NULL,
    "display_value" TEXT,
    "role" TEXT,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "economic_group_id" TEXT,
    "trust" INTEGER NOT NULL,
    "best_source" TEXT NOT NULL,
    "independent_sources" INTEGER NOT NULL DEFAULT 1,
    "negated_by_client_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "quarantined" BOOLEAN NOT NULL DEFAULT false,
    "revoked_at" TIMESTAMPTZ(3),
    "last_seen_in_ad_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hub_field_claims" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "unit_id" TEXT,
    "field" TEXT NOT NULL,
    "value_norm" TEXT NOT NULL,
    "value_hash" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "source_detail" TEXT NOT NULL,
    "trust" INTEGER NOT NULL,
    "polarity" TEXT NOT NULL DEFAULT 'AFIRMA',
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "actor_user_id" TEXT,
    "change_request_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ATIVA',
    "valid_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_field_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hub_economic_groups" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_economic_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hub_economic_group_members" (
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_economic_group_members_pkey" PRIMARY KEY ("client_id")
);

-- CreateTable
CREATE TABLE "hub_budget_targets" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "unit_id" TEXT,
    "platform" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "budget_cents" BIGINT,
    "extra_budget" JSONB NOT NULL DEFAULT '[]',
    "budget_basis" TEXT NOT NULL DEFAULT 'GROSS',
    "basis_source" TEXT,
    "basis_confirmed_by" TEXT,
    "basis_confirmed_at" TIMESTAMPTZ(3),
    "budget_net_cents" BIGINT,
    "regime_version_id" TEXT,
    "target_cpa_cents" BIGINT,
    "cpa_basis" TEXT NOT NULL DEFAULT 'MEDIA_NET',
    "result_event" TEXT,
    "payer" TEXT,
    "trust" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "claim_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_budget_targets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hub_store_units_org_cliente_idx" ON "hub_store_units"("organization_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "hub_store_units_id_client_org_key" ON "hub_store_units"("id", "client_id", "organization_id");

-- CreateIndex
CREATE INDEX "hub_identities_org_cliente_idx" ON "hub_identities"("organization_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "hub_identities_valor_cliente_key" ON "hub_identities"("organization_id", "kind", "value_norm", "client_id");

-- CreateIndex
CREATE INDEX "hub_field_claims_valor_idx" ON "hub_field_claims"("organization_id", "field", "value_hash", "status");

-- CreateIndex
CREATE INDEX "hub_field_claims_cliente_idx" ON "hub_field_claims"("client_id", "unit_id", "field", "status");

-- CreateIndex
CREATE UNIQUE INDEX "hub_field_claims_id_client_org_key" ON "hub_field_claims"("id", "client_id", "organization_id");

-- CreateIndex
CREATE INDEX "hub_economic_groups_org_idx" ON "hub_economic_groups"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "hub_economic_groups_id_org_key" ON "hub_economic_groups"("id", "organization_id");

-- CreateIndex
CREATE INDEX "hub_economic_group_members_group_idx" ON "hub_economic_group_members"("group_id");

-- CreateIndex
CREATE INDEX "hub_budget_targets_org_cliente_idx" ON "hub_budget_targets"("organization_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "hub_budget_targets_unidade_mes_key" ON "hub_budget_targets"("client_id", "unit_id", "platform", "month");

-- AddForeignKey
ALTER TABLE "hub_store_units" ADD CONSTRAINT "hub_store_units_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_identities" ADD CONSTRAINT "hub_identities_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_identities" ADD CONSTRAINT "hub_identities_unit_fkey" FOREIGN KEY ("unit_id", "client_id", "organization_id") REFERENCES "hub_store_units"("id", "client_id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_identities" ADD CONSTRAINT "hub_identities_group_fkey" FOREIGN KEY ("economic_group_id", "organization_id") REFERENCES "hub_economic_groups"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_field_claims" ADD CONSTRAINT "hub_field_claims_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_field_claims" ADD CONSTRAINT "hub_field_claims_unit_fkey" FOREIGN KEY ("unit_id", "client_id", "organization_id") REFERENCES "hub_store_units"("id", "client_id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_economic_groups" ADD CONSTRAINT "hub_economic_groups_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_economic_group_members" ADD CONSTRAINT "hub_economic_group_members_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_economic_group_members" ADD CONSTRAINT "hub_economic_group_members_group_fkey" FOREIGN KEY ("group_id", "organization_id") REFERENCES "hub_economic_groups"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_unit_fkey" FOREIGN KEY ("unit_id", "client_id", "organization_id") REFERENCES "hub_store_units"("id", "client_id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_claim_fkey" FOREIGN KEY ("claim_id", "client_id", "organization_id") REFERENCES "hub_field_claims"("id", "client_id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "hub_store_units" ADD CONSTRAINT "hub_store_units_alcance_chk"
    CHECK ("alcance" IN ('LOCAL', 'REGIONAL', 'ESTADUAL', 'NACIONAL', 'ECOMMERCE'));
ALTER TABLE "hub_store_units" ADD CONSTRAINT "hub_store_units_geo_chk"
    CHECK ("geo_precision" IN ('ROOFTOP', 'RANGE', 'CEP', 'CIDADE') AND ("lat" IS NULL) = ("lng" IS NULL)
           AND "lat" BETWEEN -90 AND 90 AND "lng" BETWEEN -180 AND 180);
ALTER TABLE "hub_store_units" ADD CONSTRAINT "hub_store_units_raio_chk" CHECK ("max_radius_km" > 0);
ALTER TABLE "hub_identities" ADD CONSTRAINT "hub_identities_kind_chk"
    CHECK ("kind" IN ('WHATSAPP', 'PHONE', 'PAGE', 'IG', 'DOMAIN', 'URL_PREFIX', 'PIXEL', 'DATASET', 'WABA', 'AD_ACCOUNT',
                      'FORM', 'LOCATION_PAGE', 'GADS_CUSTOMER', 'PLACE_ID', 'GBP_LISTING', 'MERCHANT_ID',
                      'LEAD_WEBHOOK_HOST', 'BUSINESS_NAME'));
-- Telefone só entra como contactKey (utils/phoneBr.ts): nunca o número digitado.
ALTER TABLE "hub_identities" ADD CONSTRAINT "hub_identities_telefone_chk"
    CHECK ("kind" NOT IN ('WHATSAPP', 'PHONE') OR "value_norm" ~ '^[MFNUX][0-9]{7,20}$');
ALTER TABLE "hub_identities" ADD CONSTRAINT "hub_identities_trust_chk" CHECK ("trust" BETWEEN 0 AND 90);
ALTER TABLE "hub_field_claims" ADD CONSTRAINT "hub_field_claims_source_chk"
    CHECK ("source" IN ('AUTO_HISTORICO', 'AUTO_PLATAFORMA', 'MIGRADO_CLIENT', 'PADRAO_SEGMENTO', 'CONFIRMADO_GESTOR',
                        'CONFIRMADO_DONO_LOJA', 'VERIFICADO_EXTERNO'));
ALTER TABLE "hub_field_claims" ADD CONSTRAINT "hub_field_claims_polarity_chk" CHECK ("polarity" IN ('AFIRMA', 'NEGA'));
ALTER TABLE "hub_field_claims" ADD CONSTRAINT "hub_field_claims_status_chk"
    CHECK ("status" IN ('ATIVA', 'PENDENTE', 'SUPERADA', 'EXPIRADA', 'REVOGADA', 'QUARENTENA'));
ALTER TABLE "hub_field_claims" ADD CONSTRAINT "hub_field_claims_telefone_chk"
    CHECK ("field" NOT IN ('identity.WHATSAPP', 'identity.PHONE') OR "value_norm" ~ '^[MFNUX][0-9]{7,20}$');
ALTER TABLE "hub_field_claims" ADD CONSTRAINT "hub_field_claims_trust_chk" CHECK ("trust" BETWEEN 0 AND 90);
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_platform_chk" CHECK ("platform" IN ('META', 'GOOGLE', 'TOTAL'));
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_month_chk" CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_basis_chk"
    CHECK ("budget_basis" IN ('GROSS', 'MEDIA_NET', 'UNKNOWN') AND "cpa_basis" IN ('GROSS', 'MEDIA_NET', 'UNKNOWN'));
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_valores_chk"
    CHECK ("budget_cents" >= 0 AND "budget_net_cents" >= 0 AND "target_cpa_cents" >= 0);
ALTER TABLE "hub_budget_targets" ADD CONSTRAINT "hub_budget_targets_trust_chk" CHECK ("trust" BETWEEN 0 AND 90);

-- unit_id nulo (meta do cliente todo) não entra no único de 4 colunas: um por cliente, plataforma e mês.
CREATE UNIQUE INDEX "hub_budget_targets_cliente_uq" ON "hub_budget_targets" ("client_id", "platform", "month")
    WHERE "unit_id" IS NULL;
