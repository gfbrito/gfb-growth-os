SET lock_timeout = '3s';

-- IG.4a-e: descadastro por canal (só schema; nada grava até a IG.4a-c).
-- Só o hash HMAC do contato, sem texto, nome, @ ou IGSID (D90, L1020). Tabela nova e vazia: CHECKs entram validados.
-- A linha nunca é apagada; revogar preenche revoked_at, revoked_by_user_id e revoked_reason (L1021).
-- source_item_id sem FK: a purga de 14 dias apaga o item e a supressão fica.
-- Volta:
--   DROP TABLE "contact_suppressions";
--   DROP FUNCTION "contact_suppressions_nunca_apaga"();
--   DROP FUNCTION "contact_suppressions_so_confirma_ou_revoga"();

-- CreateTable
CREATE TABLE "contact_suppressions" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT,
    "contact_hash" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending_review',
    "origin" TEXT NOT NULL,
    "source_item_id" BIGINT,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_user_id" TEXT,
    "revoked_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contact_suppressions_organization_id_idx" ON "contact_suppressions"("organization_id");

-- CreateIndex
CREATE INDEX "contact_suppressions_client_id_idx" ON "contact_suppressions"("client_id");

-- AddForeignKey
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só SQL
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_channel_chk" CHECK ("channel" IN ('instagram', 'whatsapp'));
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_scope_chk" CHECK ("scope" IN ('client', 'organization'));
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_cliente_chk" CHECK (("scope" = 'client') = ("client_id" IS NOT NULL));
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_hash_chk" CHECK ("contact_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_state_chk" CHECK ("state" IN ('pending_review', 'confirmed'));
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_origin_chk" CHECK ("origin" IN ('mensagem', 'botao', 'manual'));
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_revogacao_chk" CHECK (
    ("revoked_at" IS NULL AND "revoked_by_user_id" IS NULL AND "revoked_reason" IS NULL)
    OR ("revoked_at" IS NOT NULL AND "revoked_by_user_id" IS NOT NULL
        AND "revoked_reason" IS NOT NULL AND btrim("revoked_reason") <> ''));

-- Uma supressão ativa por canal, dono e contato; client_id e organization_id não colidem porque scope está na chave.
CREATE UNIQUE INDEX "contact_suppressions_ativa_uniq" ON "contact_suppressions"
    ("channel", "scope", (COALESCE("client_id", "organization_id")), "contact_hash") WHERE "revoked_at" IS NULL;

-- Leitura do portão de envio.
CREATE INDEX "contact_suppressions_portao_idx" ON "contact_suppressions"("channel", "contact_hash") WHERE "revoked_at" IS NULL;

CREATE FUNCTION "contact_suppressions_nunca_apaga"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'contact_suppressions não apaga linha; revogue com revoked_at, revoked_by_user_id e revoked_reason';
END;
$$;

-- Aceita só pending_review -> confirmed e a revogação, uma vez.
CREATE FUNCTION "contact_suppressions_so_confirma_ou_revoga"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'contact_suppressions: supressão revogada não muda mais';
    END IF;
    IF (NEW.id, NEW.channel, NEW.scope, NEW.organization_id, NEW.client_id, NEW.contact_hash,
        NEW.origin, NEW.source_item_id, NEW.created_at)
       IS DISTINCT FROM
       (OLD.id, OLD.channel, OLD.scope, OLD.organization_id, OLD.client_id, OLD.contact_hash,
        OLD.origin, OLD.source_item_id, OLD.created_at) THEN
        RAISE EXCEPTION 'contact_suppressions: só muda state e a revogação';
    END IF;
    IF NEW.state IS DISTINCT FROM OLD.state AND NOT (OLD.state = 'pending_review' AND NEW.state = 'confirmed') THEN
        RAISE EXCEPTION 'contact_suppressions: state só vai de pending_review para confirmed';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "contact_suppressions_no_delete"
    BEFORE DELETE ON "contact_suppressions"
    FOR EACH ROW EXECUTE FUNCTION "contact_suppressions_nunca_apaga"();

CREATE TRIGGER "contact_suppressions_no_truncate"
    BEFORE TRUNCATE ON "contact_suppressions"
    FOR EACH STATEMENT EXECUTE FUNCTION "contact_suppressions_nunca_apaga"();

CREATE TRIGGER "contact_suppressions_so_confirma_ou_revoga"
    BEFORE UPDATE ON "contact_suppressions"
    FOR EACH ROW EXECUTE FUNCTION "contact_suppressions_so_confirma_ou_revoga"();
