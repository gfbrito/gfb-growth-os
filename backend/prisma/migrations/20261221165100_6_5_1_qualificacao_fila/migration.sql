SET lock_timeout = '3s';
-- 6.5/1: fila da qualificação de lead em lote (ai_qualification_jobs) e R5 da revisão da 6.10 em ai_suggestions.
-- Só acrescenta: tabela nova vazia, índices sobre ela e um CHECK NOT VALID em ai_suggestions. Nenhum dado é alterado.
--
-- R5 (6.10): toda sugestão aponta para um titular (lead_id ou channel_contact_id). NOT VALID (política N-1, docs/MIGRACOES.md):
-- não varre a tabela e vale para toda escrita nova. VALIDATE CONSTRAINT em migração posterior, 7 dias depois do escritor da
-- 6.5/1 em produção e com scripts/precheck/6_5_1_validar.sql sem linha (docs/SQL_MANUAL.md).
--
-- Volta (executar manualmente, em ordem):
--   SET lock_timeout = '3s';
--   DROP TABLE "ai_qualification_jobs";
--   ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_alvo_chk";

ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_alvo_chk"
  CHECK (num_nonnulls("lead_id", "channel_contact_id") >= 1) NOT VALID;

-- Fila: só ids, estado e contadores, nenhum dado do lead. Sai junto com o lead (FK ON DELETE CASCADE).
CREATE TABLE "ai_qualification_jobs" (
    "id" BIGSERIAL NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ(3) NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'na_fila',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "calling" BOOLEAN NOT NULL DEFAULT false,
    "last_call_at" TIMESTAMPTZ(3),
    "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(3),
    "lock_owner" TEXT,
    "last_error" TEXT,
    "suggestion_id" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_qualification_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_qualification_jobs_state_chk" CHECK ("state" IN ('na_fila', 'processando', 'feito', 'falhou', 'pulado')),
    CONSTRAINT "ai_qualification_jobs_contadores_chk" CHECK ("attempts" >= 0 AND "calls" >= 0)
);

CREATE INDEX "ai_qualification_jobs_lead_calls_idx" ON "ai_qualification_jobs"("client_id", "lead_id", "last_call_at");
CREATE INDEX "ai_qualification_jobs_batch_idx" ON "ai_qualification_jobs"("batch_id");
CREATE INDEX "ai_qualification_jobs_suggestion_idx" ON "ai_qualification_jobs"("suggestion_id");
-- Idempotência: um job por lead, versão do prompt e janela; `pulado` (nada foi chamado) não segura a janela.
CREATE UNIQUE INDEX "ai_qualification_jobs_janela_uq" ON "ai_qualification_jobs"("client_id", "lead_id", "prompt_version", "window_start") WHERE "state" <> 'pulado';
-- Aluguel e lock vencido.
CREATE INDEX "ai_qualification_jobs_fila_idx" ON "ai_qualification_jobs"("next_at", "id") WHERE "state" = 'na_fila';
CREATE INDEX "ai_qualification_jobs_lock_idx" ON "ai_qualification_jobs"("locked_until") WHERE "state" = 'processando';

ALTER TABLE "ai_qualification_jobs" ADD CONSTRAINT "ai_qualification_jobs_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_qualification_jobs" ADD CONSTRAINT "ai_qualification_jobs_client_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_qualification_jobs" ADD CONSTRAINT "ai_qualification_jobs_lead_fkey" FOREIGN KEY ("lead_id", "client_id") REFERENCES "leads"("id", "client_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_qualification_jobs" ADD CONSTRAINT "ai_qualification_jobs_suggestion_fkey" FOREIGN KEY ("suggestion_id") REFERENCES "ai_suggestions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
