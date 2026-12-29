SET lock_timeout = '3s';

-- GT.17 (05 §4.2.6 e §4.2.7, ADR-05/06; emenda 11 §3): gov_policies (só-inserção, versionada), gov_holidays e
-- gov_absences. Aditiva (docs/MIGRACOES.md, N-1): tabelas novas e vazias, sem backfill e sem escritor no ar
-- (rotas e funções de calendário são a GT.18a). CHECKs e FKs entram validados (nada a varrer); as FKs só pegam
-- trava curta em organizations e users.
-- A lista de chaves já traz escalada.cadeia (emenda §3), para o hub não precisar trocar CHECK depois, e
-- aviso.finalidade (05 §6.6).
-- Objetos só de SQL (CHECKs, índices parciais, gatilhos): docs/SQL_MANUAL.md, seção GT.17.
-- Volta (só antes de existir dado de prova): script transacional na mesma seção.

-- CreateTable
CREATE TABLE "gov_policies" (
    "id" BIGSERIAL NOT NULL,
    "organization_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "scope" JSONB,
    "value" JSONB NOT NULL,
    "valid_from" TIMESTAMPTZ(3) NOT NULL,
    "motivo" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gov_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gov_holidays" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "nome" TEXT NOT NULL,
    "abrangencia" TEXT NOT NULL DEFAULT 'organizacao',
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "canceled_by" TEXT,
    "canceled_at" TIMESTAMPTZ(3),
    "cancel_motivo" TEXT,

    CONSTRAINT "gov_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gov_absences" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "tipo" TEXT NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "canceled_by" TEXT,
    "canceled_at" TIMESTAMPTZ(3),
    "cancel_motivo" TEXT,

    CONSTRAINT "gov_absences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gov_policies_org_key_version_key" ON "gov_policies"("organization_id", "key", "version");

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "gov_policies" ADD CONSTRAINT "gov_policies_key_chk"
    CHECK ("key" IN (
        'calendario.expediente',
        'checkin.unidade',
        'checkin.vencimento',
        'checkin.nota_obrigatoria_fora_de_normal',
        'checkin.normal_com_dado_velho',
        'checkin.quem_cumpre',
        'checkin.graca_atribuicao',
        'frescor.limiares',
        'conta_ativa.definicao',
        'alertas.prazos',
        'substituto.regras',
        'escalada.cadeia',
        'aviso.finalidade'));
ALTER TABLE "gov_policies" ADD CONSTRAINT "gov_policies_version_chk" CHECK ("version" >= 1);
ALTER TABLE "gov_policies" ADD CONSTRAINT "gov_policies_motivo_chk" CHECK (length(btrim("motivo")) > 0);

ALTER TABLE "gov_holidays" ADD CONSTRAINT "gov_holidays_nome_chk" CHECK (length(btrim("nome")) > 0);
-- Ativo: os três campos de cancelamento nulos. Cancelado: canceled_at e cancel_motivo preenchidos.
-- created_by e canceled_by são anuláveis só para a exclusão LGPD do autor (apagarAusenciasDoUsuario); o escritor
-- manda sempre.
ALTER TABLE "gov_holidays" ADD CONSTRAINT "gov_holidays_cancel_chk"
    CHECK (("canceled_at" IS NULL AND "canceled_by" IS NULL AND "cancel_motivo" IS NULL)
           OR ("canceled_at" IS NOT NULL AND length(btrim(coalesce("cancel_motivo", ''))) > 0));

ALTER TABLE "gov_absences" ADD CONSTRAINT "gov_absences_intervalo_chk" CHECK ("ends_on" >= "starts_on");
-- Minimização (LGPD): só AUSENCIA, para o motivo (médico, por exemplo) não caber na linha.
ALTER TABLE "gov_absences" ADD CONSTRAINT "gov_absences_tipo_chk" CHECK ("tipo" IN ('AUSENCIA'));
ALTER TABLE "gov_absences" ADD CONSTRAINT "gov_absences_cancel_chk"
    CHECK (("canceled_at" IS NULL AND "canceled_by" IS NULL AND "cancel_motivo" IS NULL)
           OR ("canceled_at" IS NOT NULL AND length(btrim(coalesce("cancel_motivo", ''))) > 0));

CREATE UNIQUE INDEX "gov_holidays_dia_uq" ON "gov_holidays" ("organization_id", "day") WHERE "canceled_at" IS NULL;
CREATE INDEX "gov_absences_usuario_idx" ON "gov_absences" ("user_id", "starts_on", "ends_on")
    WHERE "canceled_at" IS NULL;

-- Política é prova (cada obrigação grava a versão usada): mudar é inserir versão nova.
CREATE FUNCTION "gov_policies_somente_insercao"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'gov_policies é só de inserção';
END;
$$;

CREATE TRIGGER "gov_policies_no_update_delete"
    BEFORE UPDATE OR DELETE ON "gov_policies"
    FOR EACH ROW EXECUTE FUNCTION "gov_policies_somente_insercao"();

CREATE TRIGGER "gov_policies_no_truncate"
    BEFORE TRUNCATE ON "gov_policies"
    FOR EACH STATEMENT EXECUTE FUNCTION "gov_policies_somente_insercao"();

-- FKs por último: a trava SHARE ROW EXCLUSIVE em organizations e users entra só no fim da transação.

-- AddForeignKey
ALTER TABLE "gov_policies" ADD CONSTRAINT "gov_policies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_policies" ADD CONSTRAINT "gov_policies_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_holidays" ADD CONSTRAINT "gov_holidays_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_holidays" ADD CONSTRAINT "gov_holidays_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_holidays" ADD CONSTRAINT "gov_holidays_canceled_by_fkey" FOREIGN KEY ("canceled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_absences" ADD CONSTRAINT "gov_absences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_absences" ADD CONSTRAINT "gov_absences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_absences" ADD CONSTRAINT "gov_absences_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_absences" ADD CONSTRAINT "gov_absences_canceled_by_fkey" FOREIGN KEY ("canceled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
