SET lock_timeout = '3s';

-- GT.7 (05 §4.2.1, GOV-01): gov_assignments, atribuição de TITULAR, SUBSTITUTO e APOIO por cliente, com vigência.
-- Aditiva (docs/MIGRACOES.md, N-1): tabela nova e vazia, sem backfill (é a GT.10) e sem escritor (é a GT.8).
-- Tabela nova: CHECKs e FKs entram validados (nada a varrer); as FKs só pegam trava curta em clients e users.
-- Objetos só de SQL (CHECKs, modules NOT NULL, índice único parcial, gatilhos): docs/SQL_MANUAL.md, seção GT.7.
-- Volta (só antes do backfill da GT.10; depois, a volta é desligar as chaves): script transacional em
-- docs/SQL_MANUAL.md, seção GT.7 (DROP TABLE, DROP FUNCTION IF EXISTS e a linha de _prisma_migrations, num BEGIN/COMMIT).

-- CreateTable
CREATE TABLE "gov_assignments" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "valid_from" TIMESTAMPTZ(3) NOT NULL,
    "valid_until" TIMESTAMPTZ(3),
    "modules" TEXT[] NOT NULL,
    "motivo" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_by" TEXT,
    "ended_at" TIMESTAMPTZ(3),
    "end_motivo" TEXT,

    CONSTRAINT "gov_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gov_assignments_cliente_idx" ON "gov_assignments"("client_id", "role", "valid_from");

-- CreateIndex
CREATE INDEX "gov_assignments_usuario_idx" ON "gov_assignments"("user_id", "valid_from");

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_role_chk"
    CHECK ("role" IN ('TITULAR', 'SUBSTITUTO', 'APOIO'));
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_intervalo_chk"
    CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from");
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_motivo_chk"
    CHECK (length(btrim("motivo")) > 0);
-- Aberta: os três campos de encerramento nulos. Encerrada: os três preenchidos, end_motivo não vazio.
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_fim_chk"
    CHECK (("ended_at" IS NULL AND "ended_by" IS NULL AND "end_motivo" IS NULL)
           OR ("ended_at" IS NOT NULL AND "ended_by" IS NOT NULL
               AND length(btrim(coalesce("end_motivo", ''))) > 0));
-- Decisões restritivas da GT.7 (a confirmar): encerrada tem fim; ad_account_id fica NULL até a D-02/GOV-26.
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_encerrada_com_fim_chk"
    CHECK ("ended_at" IS NULL OR "valid_until" IS NOT NULL);
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_ad_account_mvp_chk"
    CHECK ("ad_account_id" IS NULL);

-- No máximo um TITULAR aberto (sem fim) por cliente (o cliente fixa a organização pela FK composta).
CREATE UNIQUE INDEX "gov_assignments_um_titular_aberto_uq" ON "gov_assignments" ("client_id")
    WHERE "role" = 'TITULAR' AND "valid_until" IS NULL AND "ad_account_id" IS NULL;

-- UPDATE: só encurta a vigência e encerra. Colunas de origem não mudam; fim não alonga, não volta a NULL
-- e não vai para antes de now() no ms (nada é reescrito no passado); linha encerrada não muda mais.
CREATE FUNCTION "gov_assignments_so_encurta"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.client_id IS DISTINCT FROM OLD.client_id
       OR NEW.ad_account_id IS DISTINCT FROM OLD.ad_account_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.role IS DISTINCT FROM OLD.role
       OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
       OR NEW.modules IS DISTINCT FROM OLD.modules
       OR NEW.motivo IS DISTINCT FROM OLD.motivo
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'gov_assignments: só valid_until (encurtar) e o encerramento mudam (id %)', OLD.id;
    END IF;
    IF OLD.ended_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'gov_assignments: atribuição encerrada não muda nem reabre (id %)', OLD.id;
    END IF;
    -- Linha aberta: ended_at, ended_by e end_motivo só mudam no ato de encerrar (de NULL para os três preenchidos).
    IF (NEW.ended_at IS DISTINCT FROM OLD.ended_at
        OR NEW.ended_by IS DISTINCT FROM OLD.ended_by
        OR NEW.end_motivo IS DISTINCT FROM OLD.end_motivo)
       AND NOT (NEW.ended_at IS NOT NULL AND NEW.ended_by IS NOT NULL AND NEW.end_motivo IS NOT NULL) THEN
        RAISE EXCEPTION 'gov_assignments: ended_at, ended_by e end_motivo só mudam juntos, no ato de encerrar (id %)', OLD.id;
    END IF;
    IF NEW.valid_until IS DISTINCT FROM OLD.valid_until THEN
        IF NEW.valid_until IS NULL THEN
            RAISE EXCEPTION 'gov_assignments: vigência não reabre (valid_until não volta a NULL) (id %)', OLD.id;
        END IF;
        IF OLD.valid_until IS NOT NULL AND NEW.valid_until > OLD.valid_until THEN
            RAISE EXCEPTION 'gov_assignments: vigência só encurta (valid_until não alonga) (id %)', OLD.id;
        END IF;
        -- now() truncado no ms: a coluna é timestamptz(3) e arredonda now() para baixo em até 0,5 ms.
        IF NEW.valid_until < date_trunc('milliseconds', now()) THEN
            RAISE EXCEPTION 'gov_assignments: vigência não encurta para o passado (valid_until < now()) (id %)', OLD.id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "gov_assignments_vigencia_so_encurta"
    BEFORE UPDATE ON "gov_assignments"
    FOR EACH ROW EXECUTE FUNCTION "gov_assignments_so_encurta"();

-- DELETE e TRUNCATE recusados: o histórico de atribuição é prova. A volta é DROP TABLE.
CREATE FUNCTION "gov_assignments_sem_apagar"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'gov_assignments: % recusado (histórico de atribuição não se apaga)', TG_OP;
END;
$$;

CREATE TRIGGER "gov_assignments_no_delete"
    BEFORE DELETE ON "gov_assignments"
    FOR EACH ROW EXECUTE FUNCTION "gov_assignments_sem_apagar"();

CREATE TRIGGER "gov_assignments_no_truncate"
    BEFORE TRUNCATE ON "gov_assignments"
    FOR EACH STATEMENT EXECUTE FUNCTION "gov_assignments_sem_apagar"();

-- INSERT de TITULAR: nenhum par de TITULARES com intervalos sobrepostos no mesmo cliente (05 §4.1).
-- Trava do cliente (mesma chave do serviço, 05 §4.2.1) antes de ler: o segundo insert concorrente espera o primeiro
-- e, em READ COMMITTED, enxerga a linha dele. O índice parcial continua sendo a garantia dura do titular aberto.
CREATE FUNCTION "gov_assignments_titular_sem_sobreposicao"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    -- NULL em client_id/valid_from fica para o NOT NULL; intervalo inválido, para o CHECK.
    IF NEW.role = 'TITULAR' AND NEW.ad_account_id IS NULL
       AND NEW.client_id IS NOT NULL AND NEW.valid_from IS NOT NULL
       AND (NEW.valid_until IS NULL OR NEW.valid_until > NEW.valid_from) THEN
        -- Falha fechada: em REPEATABLE READ/SERIALIZABLE o EXISTS lê o snapshot antigo e não veria a linha da
        -- transação concorrente que acabou de soltar a trava (sobreposição fechada+fechada passaria).
        IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'gov_assignments: INSERT de TITULAR só em READ COMMITTED (isolamento atual: %)',
                current_setting('transaction_isolation')
                USING ERRCODE = 'feature_not_supported';
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('gov:assign:' || NEW.client_id));
        IF EXISTS (
            SELECT 1 FROM "gov_assignments" a
            WHERE a.client_id = NEW.client_id
              AND a.role = 'TITULAR'
              AND a.ad_account_id IS NULL
              AND tstzrange(a.valid_from, a.valid_until, '[)') && tstzrange(NEW.valid_from, NEW.valid_until, '[)')
        ) THEN
            RAISE EXCEPTION 'gov_assignments: TITULAR com vigência sobreposta no cliente %', NEW.client_id
                USING ERRCODE = 'exclusion_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "gov_assignments_titular_sem_sobreposicao"
    BEFORE INSERT ON "gov_assignments"
    FOR EACH ROW EXECUTE FUNCTION "gov_assignments_titular_sem_sobreposicao"();

-- FKs por último: a trava SHARE ROW EXCLUSIVE em clients e users entra só no fim da transação.
-- AddForeignKey (a composta recusa cliente de outra organização)
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "gov_assignments" ADD CONSTRAINT "gov_assignments_ended_by_fkey" FOREIGN KEY ("ended_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
