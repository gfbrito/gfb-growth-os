SET lock_timeout = '3s';

-- GT.19 (05 §4.2.8 a §4.2.10; GOV-13, GOV-15, GOV-16): gov_checkin_obligations, gov_checkins (só-inserção, `late` por
-- gatilho, retificação por supersedes_id) e gov_notifications (dedupe_key único, sem lease, A-03).
-- Aditiva (docs/MIGRACOES.md, N-1): tabelas novas e vazias, sem backfill e sem escritor no ar (job da GT.20, API da GT.21,
-- avisos da GT.23). CHECKs e FKs entram validados (nada a varrer); as FKs só pegam trava curta (SHARE ROW EXCLUSIVE) em
-- clients, users, tasks, organizations e gov_assignments, no fim da transação.
-- Objetos só de SQL (CHECKs, índices parciais, gatilhos): docs/SQL_MANUAL.md, seção GT.19.
-- Volta (só antes de existir dado de prova): script transacional na mesma seção; recusa se houver linha.

-- CreateTable
CREATE TABLE "gov_checkin_obligations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "reference_date" DATE NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'DIARIO',
    "subject_key" TEXT NOT NULL DEFAULT 'client',
    "status" TEXT NOT NULL,
    "responsible_user_id" TEXT,
    "responsible_role" TEXT,
    "assignment_id" TEXT,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "mode" TEXT NOT NULL,
    "policy_versions" JSONB NOT NULL,
    "generated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispensed_at" TIMESTAMPTZ(3),
    "dispense_reason" TEXT,

    CONSTRAINT "gov_checkin_obligations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gov_checkins" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "obligation_id" TEXT NOT NULL,
    "supersedes_id" TEXT,
    "resultado" TEXT NOT NULL,
    "ressalva" TEXT,
    "nota" TEXT,
    "prefill_snapshot" JSONB NOT NULL,
    "recorded_by" TEXT NOT NULL,
    "recorded_role" TEXT NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "task_id" TEXT,
    "request_id" TEXT,

    CONSTRAINT "gov_checkins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gov_notifications" (
    "id" BIGSERIAL NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT,
    "recipient_user_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "detected_at" TIMESTAMPTZ(3) NOT NULL,
    "deliver_after" TIMESTAMPTZ(3) NOT NULL,
    "mode" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "payload" JSONB NOT NULL,

    CONSTRAINT "gov_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gov_obl_responsavel_idx" ON "gov_checkin_obligations"("responsible_user_id", "reference_date");

-- CreateIndex
CREATE UNIQUE INDEX "gov_checkin_obligations_chave_uq" ON "gov_checkin_obligations"("organization_id", "client_id", "reference_date", "kind", "subject_key");

-- CreateIndex
CREATE UNIQUE INDEX "gov_checkin_obligations_id_org_cliente_key" ON "gov_checkin_obligations"("id", "organization_id", "client_id");

-- CreateIndex
CREATE INDEX "gov_checkins_cliente_idx" ON "gov_checkins"("client_id", "recorded_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "gov_checkins_autor_idx" ON "gov_checkins"("recorded_by", "recorded_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "gov_checkins_id_obrigacao_key" ON "gov_checkins"("id", "obligation_id");

-- CreateIndex
CREATE UNIQUE INDEX "gov_notifications_dedupe_key_key" ON "gov_notifications"("dedupe_key");

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_kind_chk" CHECK ("kind" IN ('DIARIO'));
-- D-01 = C: padrão cliente; exceção por conta de anúncio ('ad:<ad_account_id>').
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_subject_chk"
    CHECK ("subject_key" = 'client' OR "subject_key" ~ '^ad:[^[:space:]]+$');
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_status_chk"
    CHECK ("status" IN ('PENDENTE', 'DISPENSADO_FOLGA', 'DISPENSADO_FERIADO', 'DISPENSADO_CLIENTE_PAUSADO',
                        'SUBSTITUIDO', 'SEM_RESPONSAVEL'));
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_mode_chk" CHECK ("mode" IN ('SOMBRA', 'ATIVO'));
-- Responsável e papel andam juntos; papel só TITULAR ou SUBSTITUTO.
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_responsavel_chk"
    CHECK (("responsible_user_id" IS NULL) = ("responsible_role" IS NULL)
           AND ("responsible_role" IS NULL OR "responsible_role" IN ('TITULAR', 'SUBSTITUTO')));
-- PENDENTE tem responsável; SEM_RESPONSAVEL não tem.
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_status_responsavel_chk"
    CHECK (("status" <> 'PENDENTE' OR "responsible_user_id" IS NOT NULL)
           AND ("status" <> 'SEM_RESPONSAVEL' OR "responsible_user_id" IS NULL));
-- Dispensa tardia: os dois campos juntos, motivo não vazio, só em DISPENSADO_*.
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_dispensa_chk"
    CHECK (("dispensed_at" IS NULL AND "dispense_reason" IS NULL)
           OR ("dispensed_at" IS NOT NULL AND "status" LIKE 'DISPENSADO\_%'
               AND length(btrim(coalesce("dispense_reason", ''))) > 0));
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_policy_versions_chk"
    CHECK (jsonb_typeof("policy_versions") = 'object');

ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_resultado_chk"
    CHECK ("resultado" IN ('NORMAL', 'PROBLEMA', 'ACAO_TOMADA', 'AGUARDANDO_TERCEIRO', 'PRECISA_APROVACAO'));
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_recorded_role_chk"
    CHECK ("recorded_role" IN ('TITULAR', 'SUBSTITUTO', 'APOIO', 'OWNER', 'ADMIN'));
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_nota_chk" CHECK ("nota" IS NULL OR length(btrim("nota")) > 0);
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_ressalva_chk"
    CHECK ("ressalva" IS NULL OR length(btrim("ressalva")) > 0);
-- Retificação: nota obrigatória e nunca aponta para si mesma.
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_retificacao_chk"
    CHECK ("supersedes_id" IS NULL OR ("nota" IS NOT NULL AND "supersedes_id" <> "id"));
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_prefill_chk" CHECK (jsonb_typeof("prefill_snapshot") = 'object');

ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_kind_chk"
    CHECK ("kind" IN ('CHECKIN_VENCIDO', 'SEM_TITULAR', 'FONTE_OBSOLETA', 'ESCALADA_OWNER'));
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_state_chk"
    CHECK ("state" IN ('pendente', 'enviado', 'sombra', 'descartado', 'falhou'));
-- Em SOMBRA o aviso é gravado e nunca enviado (GOV-19).
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_mode_chk"
    CHECK (("mode" = 'ATIVO' AND "state" <> 'sombra') OR ("mode" = 'SOMBRA' AND "state" IN ('sombra', 'descartado')));
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_enviado_chk" CHECK (("state" = 'enviado') = ("sent_at" IS NOT NULL));
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_dedupe_chk" CHECK (length(btrim("dedupe_key")) > 0);
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_entrega_chk" CHECK ("deliver_after" >= "detected_at");
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_payload_chk" CHECK (jsonb_typeof("payload") = 'object');

CREATE INDEX "gov_obl_pendente_idx" ON "gov_checkin_obligations" ("organization_id", "due_at") WHERE "status" = 'PENDENTE';
-- Um registro original por obrigação (T4: o segundo INSERT do mesmo dia é recusado no banco).
CREATE UNIQUE INDEX "gov_checkins_original_uq" ON "gov_checkins" ("obligation_id") WHERE "supersedes_id" IS NULL;
-- Cada linha é retificada no máximo uma vez: a cadeia é linear e só a cabeça pode ser corrigida.
CREATE UNIQUE INDEX "gov_checkins_cadeia_uq" ON "gov_checkins" ("supersedes_id") WHERE "supersedes_id" IS NOT NULL;
CREATE INDEX "gov_notifications_fila_idx" ON "gov_notifications" ("deliver_after", "id") WHERE "state" = 'pendente';

-- Obrigação: a única mudança é PENDENTE -> DISPENSADO_* (com dispensed_at e motivo), e só sem check-in registrado.
-- UPDATE idêntico passa. O vencimento e a chave natural não mudam.
CREATE FUNCTION "gov_checkin_obligations_so_dispensa"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW.*) IS NOT DISTINCT FROM ROW(OLD.*) THEN
        RETURN NEW;
    END IF;
    IF OLD."status" <> 'PENDENTE' OR NEW."status" NOT LIKE 'DISPENSADO\_%' OR NEW."dispensed_at" IS NULL
       OR (NEW."id", NEW."organization_id", NEW."client_id", NEW."reference_date", NEW."kind", NEW."subject_key",
           NEW."responsible_user_id", NEW."responsible_role", NEW."assignment_id", NEW."due_at", NEW."mode",
           NEW."policy_versions", NEW."generated_at", NEW."created_at")
          IS DISTINCT FROM
          (OLD."id", OLD."organization_id", OLD."client_id", OLD."reference_date", OLD."kind", OLD."subject_key",
           OLD."responsible_user_id", OLD."responsible_role", OLD."assignment_id", OLD."due_at", OLD."mode",
           OLD."policy_versions", OLD."generated_at", OLD."created_at") THEN
        RAISE EXCEPTION 'gov_checkin_obligations: só PENDENTE -> DISPENSADO_* com dispensed_at e motivo; o resto não muda'
            USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "gov_checkins" WHERE "obligation_id" = OLD."id") THEN
        RAISE EXCEPTION 'gov_checkin_obligations: obrigação com check-in não é dispensada' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "gov_checkin_obligations_so_dispensa"
    BEFORE UPDATE ON "gov_checkin_obligations"
    FOR EACH ROW EXECUTE FUNCTION "gov_checkin_obligations_so_dispensa"();

-- Obrigação é prova (depois do piloto, nunca apagar).
CREATE FUNCTION "gov_checkin_obligations_sem_apagar"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'gov_checkin_obligations não se apaga';
END;
$$;

CREATE TRIGGER "gov_checkin_obligations_no_delete"
    BEFORE DELETE ON "gov_checkin_obligations"
    FOR EACH ROW EXECUTE FUNCTION "gov_checkin_obligations_sem_apagar"();

CREATE TRIGGER "gov_checkin_obligations_no_truncate"
    BEFORE TRUNCATE ON "gov_checkin_obligations"
    FOR EACH STATEMENT EXECUTE FUNCTION "gov_checkin_obligations_sem_apagar"();

-- Check-in: retificação só sobre cabeça já existente; recorded_at é o relógio do servidor e late = recorded_at > due_at
-- da obrigação; o que a aplicação mandar nesses dois campos é sobrescrito. FOR SHARE na obrigação: uma dispensa concorrente espera este INSERT terminar e
-- então enxerga o check-in.
CREATE FUNCTION "gov_checkins_calcula_late"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    v_due timestamptz;
BEGIN
    SELECT "due_at" INTO v_due FROM "gov_checkin_obligations" WHERE "id" = NEW."obligation_id" FOR SHARE;
    -- Retificação só sobre linha que já existe (o BEFORE ROW enxerga as linhas anteriores do mesmo comando, nunca as
    -- seguintes), da mesma obrigação e ainda cabeça da cadeia. Como toda linha aponta para uma que já existia, não há
    -- ciclo e toda cadeia desce até o original. Corrida entre duas retificações da mesma cabeça: gov_checkins_cadeia_uq.
    IF NEW."supersedes_id" IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM "gov_checkins"
                       WHERE "id" = NEW."supersedes_id" AND "obligation_id" = NEW."obligation_id") THEN
            RAISE EXCEPTION 'gov_checkins: retificação só sobre check-in já registrado da mesma obrigação'
                USING ERRCODE = 'check_violation';
        END IF;
        IF EXISTS (SELECT 1 FROM "gov_checkins" WHERE "supersedes_id" = NEW."supersedes_id") THEN
            RAISE EXCEPTION 'gov_checkins: retificação só sobre a cabeça da cadeia' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    NEW."recorded_at" := date_trunc('milliseconds', clock_timestamp());
    -- Sem obrigação a FK recusa o INSERT logo depois.
    NEW."late" := coalesce(NEW."recorded_at" > v_due, false);
    RETURN NEW;
END;
$$;

CREATE TRIGGER "gov_checkins_calcula_late"
    BEFORE INSERT ON "gov_checkins"
    FOR EACH ROW EXECUTE FUNCTION "gov_checkins_calcula_late"();

-- Check-in é prova: corrigir é inserir retificação.
CREATE FUNCTION "gov_checkins_somente_insercao"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'gov_checkins é só de inserção';
END;
$$;

CREATE TRIGGER "gov_checkins_no_update_delete"
    BEFORE UPDATE OR DELETE ON "gov_checkins"
    FOR EACH ROW EXECUTE FUNCTION "gov_checkins_somente_insercao"();

CREATE TRIGGER "gov_checkins_no_truncate"
    BEFORE TRUNCATE ON "gov_checkins"
    FOR EACH STATEMENT EXECUTE FUNCTION "gov_checkins_somente_insercao"();

-- FKs por último: a trava SHARE ROW EXCLUSIVE nas tabelas referenciadas entra só no fim da transação.

-- AddForeignKey
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_responsible_user_id_fkey" FOREIGN KEY ("responsible_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_checkin_obligations" ADD CONSTRAINT "gov_checkin_obligations_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "gov_assignments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_obrigacao_fkey" FOREIGN KEY ("obligation_id", "organization_id", "client_id") REFERENCES "gov_checkin_obligations"("id", "organization_id", "client_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_supersedes_fkey" FOREIGN KEY ("supersedes_id", "obligation_id") REFERENCES "gov_checkins"("id", "obligation_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_checkins" ADD CONSTRAINT "gov_checkins_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_notifications" ADD CONSTRAINT "gov_notifications_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
