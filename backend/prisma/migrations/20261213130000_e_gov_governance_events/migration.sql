SET lock_timeout = '3s';

-- E-GOV: trilha de governança só de inserção. Tabela nova e vazia: os CHECKs entram validados.
-- Volta, nesta ordem:
--   DROP TRIGGER "governance_events_no_truncate" ON "governance_events";
--   DROP TRIGGER "governance_events_no_update_delete" ON "governance_events";
--   DROP FUNCTION "governance_events_somente_insercao"();
--   DROP TABLE "governance_events";

-- CreateTable
CREATE TABLE "governance_events" (
    "id" BIGSERIAL NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT,
    "client_id" TEXT,
    "actor_user_id" TEXT,
    "kind" TEXT NOT NULL,
    "target" TEXT,
    "before" JSONB,
    "after" JSONB,
    "motivo" TEXT NOT NULL,
    "approval_via" TEXT,

    CONSTRAINT "governance_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "governance_events_client_id_created_at_idx" ON "governance_events"("client_id", "created_at");

-- CreateIndex
CREATE INDEX "governance_events_kind_created_at_idx" ON "governance_events"("kind", "created_at");

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_kind_chk"
    CHECK ("kind" IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao'));
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_motivo_chk"
    CHECK (length(btrim("motivo")) > 0);
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_approval_via_chk"
    CHECK ("approval_via" IS NULL OR "approval_via" IN ('cliente_na_tela', 'atestado_admin', 'autoaprovado_master'));

CREATE FUNCTION "governance_events_somente_insercao"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'governance_events é só de inserção';
END;
$$;

CREATE TRIGGER "governance_events_no_update_delete"
    BEFORE UPDATE OR DELETE ON "governance_events"
    FOR EACH ROW EXECUTE FUNCTION "governance_events_somente_insercao"();

CREATE TRIGGER "governance_events_no_truncate"
    BEFORE TRUNCATE ON "governance_events"
    FOR EACH STATEMENT EXECUTE FUNCTION "governance_events_somente_insercao"();
