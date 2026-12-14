SET lock_timeout = '3s';

-- IG.3a-e: tabelas do motor e do contato por canal (só schema; nada grava até a IG.3b, atrás de automations.run).
-- DECISAO PROVISÓRIA D88: Instagram em paralelo com a V3, motor único. Tabelas novas e vazias: CHECKs entram validados.
-- channel_accounts ganha só o único (id, client_id): tabela vazia em produção até a IG.2r.
-- IG.3a-e2 (editada no lugar, nunca aplicada em produção): conta presa ao cliente, contato à conta, versão ao fluxo.
-- Volta, nesta ordem:
--   DROP TRIGGER "channel_contacts_mesmo_canal_da_conta" ON "channel_contacts";
--   DROP FUNCTION "contato_mesmo_canal_da_conta"();
--   DROP TRIGGER "channel_contacts_recusa_troca_de_dono" ON "channel_contacts";
--   DROP FUNCTION "recusa_troca_de_dono_contato"();
--   DROP TABLE "automation_run_steps";
--   DROP TABLE "automation_runs";
--   DROP TABLE "automation_triggers";
--   ALTER TABLE "automation_flows" DROP CONSTRAINT "automation_flows_draft_version_id_id_fkey", DROP CONSTRAINT "automation_flows_current_version_id_id_fkey";
--   DROP TABLE "automation_flow_versions";
--   DROP TABLE "automation_flows";
--   DROP TABLE "channel_contacts";
--   DROP INDEX "channel_accounts_id_client_id_key";

-- CreateTable
CREATE TABLE "channel_contacts" (
    "id" TEXT NOT NULL,
    "channel_account_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "username" TEXT,
    "display_name" TEXT,
    "last_inbound_at" TIMESTAMPTZ(3),
    "human_takeover_until" TIMESTAMPTZ(3),
    "lead_ref" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_flows" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel_account_id" TEXT,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'rascunho',
    "draft_version_id" TEXT,
    "current_version_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_flows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_flow_versions" (
    "id" TEXT NOT NULL,
    "flow_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "graph" JSONB NOT NULL,
    "graph_hash" TEXT NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "published_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_flow_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_triggers" (
    "id" TEXT NOT NULL,
    "flow_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "all_posts" BOOLEAN NOT NULL DEFAULT false,
    "media_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "keywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "ref" TEXT,
    "valid_for_seconds" INTEGER,
    "min_interval_seconds" INTEGER NOT NULL DEFAULT 86400,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_triggers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_runs" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "flow_id" TEXT NOT NULL,
    "flow_version_id" TEXT NOT NULL,
    "channel_account_id" TEXT NOT NULL,
    "channel_contact_id" TEXT NOT NULL,
    "trigger_key" TEXT,
    "status" TEXT NOT NULL DEFAULT 'nova',
    "current_node_id" TEXT,
    "state" JSONB NOT NULL DEFAULT '{}',
    "next_run_at" TIMESTAMPTZ(3),
    "handoff_at" TIMESTAMPTZ(3),
    "reason" TEXT,
    "lead_ref" TEXT,
    "locked_until" TIMESTAMPTZ(3),
    "lock_owner" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_run_steps" (
    "id" BIGSERIAL NOT NULL,
    "run_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "node_id" TEXT NOT NULL,
    "passagem" SMALLINT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pendente',
    "effect" JSONB NOT NULL DEFAULT '{}',
    "after_commit_at" TIMESTAMPTZ(3),
    "outcome" TEXT,
    "done_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_run_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_contacts_client_id_idx" ON "channel_contacts"("client_id");

-- CreateIndex
CREATE INDEX "channel_contacts_organization_id_idx" ON "channel_contacts"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "channel_contacts_conta_externo_uniq" ON "channel_contacts"("channel_account_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "channel_contacts_id_client_id_key" ON "channel_contacts"("id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "channel_contacts_id_channel_account_id_key" ON "channel_contacts"("id", "channel_account_id");

-- CreateIndex
CREATE INDEX "automation_flows_client_id_idx" ON "automation_flows"("client_id");

-- CreateIndex
CREATE INDEX "automation_flows_organization_id_idx" ON "automation_flows"("organization_id");

-- CreateIndex
CREATE INDEX "automation_flows_channel_account_id_idx" ON "automation_flows"("channel_account_id");

-- CreateIndex
CREATE INDEX "automation_flows_draft_version_id_idx" ON "automation_flows"("draft_version_id");

-- CreateIndex
CREATE INDEX "automation_flows_current_version_id_idx" ON "automation_flows"("current_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_flows_id_client_id_key" ON "automation_flows"("id", "client_id");

-- CreateIndex
CREATE INDEX "automation_flow_versions_client_id_idx" ON "automation_flow_versions"("client_id");

-- CreateIndex
CREATE INDEX "automation_flow_versions_organization_id_idx" ON "automation_flow_versions"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_flow_versions_flow_id_version_key" ON "automation_flow_versions"("flow_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "automation_flow_versions_id_client_id_key" ON "automation_flow_versions"("id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_flow_versions_id_flow_id_key" ON "automation_flow_versions"("id", "flow_id");

-- CreateIndex
CREATE INDEX "automation_triggers_client_id_kind_idx" ON "automation_triggers"("client_id", "kind");

-- CreateIndex
CREATE INDEX "automation_triggers_flow_id_idx" ON "automation_triggers"("flow_id");

-- CreateIndex
CREATE INDEX "automation_triggers_organization_id_idx" ON "automation_triggers"("organization_id");

-- CreateIndex
CREATE INDEX "automation_runs_client_id_idx" ON "automation_runs"("client_id");

-- CreateIndex
CREATE INDEX "automation_runs_organization_id_idx" ON "automation_runs"("organization_id");

-- CreateIndex
CREATE INDEX "automation_runs_flow_version_id_idx" ON "automation_runs"("flow_version_id");

-- CreateIndex
CREATE INDEX "automation_runs_channel_account_id_idx" ON "automation_runs"("channel_account_id");

-- CreateIndex
CREATE INDEX "automation_runs_channel_contact_id_idx" ON "automation_runs"("channel_contact_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_runs_flow_id_trigger_key_key" ON "automation_runs"("flow_id", "trigger_key");

-- CreateIndex
CREATE UNIQUE INDEX "automation_runs_id_client_id_key" ON "automation_runs"("id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_run_steps_idempotency_key_key" ON "automation_run_steps"("idempotency_key");

-- CreateIndex
CREATE INDEX "automation_run_steps_client_id_idx" ON "automation_run_steps"("client_id");

-- CreateIndex
CREATE INDEX "automation_run_steps_organization_id_idx" ON "automation_run_steps"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_run_steps_run_id_node_id_passagem_key" ON "automation_run_steps"("run_id", "node_id", "passagem");

-- CreateIndex
CREATE UNIQUE INDEX "channel_accounts_id_client_id_key" ON "channel_accounts"("id", "client_id");

-- AddForeignKey
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_channel_account_id_client_id_fkey" FOREIGN KEY ("channel_account_id", "client_id") REFERENCES "channel_accounts"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_flows" ADD CONSTRAINT "automation_flows_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_flows" ADD CONSTRAINT "automation_flows_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_flows" ADD CONSTRAINT "automation_flows_channel_account_id_client_id_fkey" FOREIGN KEY ("channel_account_id", "client_id") REFERENCES "channel_accounts"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_flows" ADD CONSTRAINT "automation_flows_draft_version_id_id_fkey" FOREIGN KEY ("draft_version_id", "id") REFERENCES "automation_flow_versions"("id", "flow_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "automation_flows" ADD CONSTRAINT "automation_flows_current_version_id_id_fkey" FOREIGN KEY ("current_version_id", "id") REFERENCES "automation_flow_versions"("id", "flow_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "automation_flow_versions" ADD CONSTRAINT "automation_flow_versions_flow_id_client_id_fkey" FOREIGN KEY ("flow_id", "client_id") REFERENCES "automation_flows"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_flow_versions" ADD CONSTRAINT "automation_flow_versions_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_flow_versions" ADD CONSTRAINT "automation_flow_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_flow_id_client_id_fkey" FOREIGN KEY ("flow_id", "client_id") REFERENCES "automation_flows"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_flow_id_client_id_fkey" FOREIGN KEY ("flow_id", "client_id") REFERENCES "automation_flows"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_flow_version_id_flow_id_fkey" FOREIGN KEY ("flow_version_id", "flow_id") REFERENCES "automation_flow_versions"("id", "flow_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_channel_account_id_client_id_fkey" FOREIGN KEY ("channel_account_id", "client_id") REFERENCES "channel_accounts"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_channel_contact_id_channel_account_id_fkey" FOREIGN KEY ("channel_contact_id", "channel_account_id") REFERENCES "channel_contacts"("id", "channel_account_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_run_steps" ADD CONSTRAINT "automation_run_steps_run_id_client_id_fkey" FOREIGN KEY ("run_id", "client_id") REFERENCES "automation_runs"("id", "client_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_run_steps" ADD CONSTRAINT "automation_run_steps_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_run_steps" ADD CONSTRAINT "automation_run_steps_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_channel_chk"
    CHECK ("channel" IN ('instagram', 'whatsapp'));

ALTER TABLE "automation_flows" ADD CONSTRAINT "automation_flows_status_chk"
    CHECK ("status" IN ('rascunho', 'em_teste', 'no_ar', 'pausada', 'pausado_por_sinal'));

ALTER TABLE "automation_flow_versions" ADD CONSTRAINT "automation_flow_versions_schema_version_chk"
    CHECK ("schema_version" >= 1);

ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_kind_chk"
    CHECK ("kind" IN ('comentario', 'mensagem', 'resposta_story', 'mencao_story', 'link_ref', 'botao'));
-- L664: nunca passa de 7 dias.
ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_valid_for_chk"
    CHECK ("valid_for_seconds" IS NULL OR "valid_for_seconds" BETWEEN 1 AND 604800);
ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_min_interval_chk"
    CHECK ("min_interval_seconds" >= 0);

ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_status_chk"
    CHECK ("status" IN ('nova', 'esperando', 'aguardando', 'concluida', 'parada', 'humano', 'cancelada'));

ALTER TABLE "automation_run_steps" ADD CONSTRAINT "automation_run_steps_passagem_chk"
    CHECK ("passagem" BETWEEN 1 AND 3);
ALTER TABLE "automation_run_steps" ADD CONSTRAINT "automation_run_steps_state_chk"
    CHECK ("state" IN ('pendente', 'aguardando', 'feito', 'falhou', 'cancelado'));

-- Uma execução aberta por fluxo e contato.
CREATE UNIQUE INDEX "automation_runs_aberta_uniq" ON "automation_runs"("flow_id", "channel_contact_id")
    WHERE "status" IN ('nova', 'esperando', 'aguardando');

CREATE INDEX "automation_runs_fila_idx" ON "automation_runs"("next_run_at")
    WHERE "status" IN ('nova', 'esperando', 'aguardando');

-- Mesma regra da recusa_troca_de_dono (IG.2-e), para o contato.
CREATE FUNCTION "recusa_troca_de_dono_contato"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id
        OR NEW.channel_account_id IS DISTINCT FROM OLD.channel_account_id THEN
        RAISE EXCEPTION 'troca de dono por UPDATE não é aceita; libere a conta e crie outra';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "channel_contacts_recusa_troca_de_dono"
    BEFORE UPDATE ON "channel_contacts"
    FOR EACH ROW EXECUTE FUNCTION "recusa_troca_de_dono_contato"();

-- Canal do contato igual ao da conta (CHECK não cruza tabela). AFTER: os CHECKs da linha respondem antes.
CREATE FUNCTION "contato_mesmo_canal_da_conta"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    canal TEXT;
BEGIN
    SELECT "channel" INTO canal FROM "channel_accounts" WHERE "id" = NEW.channel_account_id;
    IF FOUND AND canal IS DISTINCT FROM NEW.channel THEN
        RAISE EXCEPTION 'canal do contato diferente do canal da conta';
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER "channel_contacts_mesmo_canal_da_conta"
    AFTER INSERT OR UPDATE OF "channel", "channel_account_id" ON "channel_contacts"
    FOR EACH ROW EXECUTE FUNCTION "contato_mesmo_canal_da_conta"();
