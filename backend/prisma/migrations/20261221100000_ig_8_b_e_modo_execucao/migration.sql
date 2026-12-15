SET lock_timeout = '3s';

-- IG.8/b-e: modo da execução (simulacao, sem_envio, real) e passo simulado (plano, "IG.8/b, modo sem envio cobre todo efeito").
-- Só acrescenta: coluna com default constante (sem reescrever a tabela). O código atual não lê nem grava `mode`;
-- toda execução que ele cria é real, por isso o default é 'real'.
-- CHECK novo em tabela existente entra NOT VALID (docs/MIGRACOES.md, N-1).
-- Volta, nesta ordem:
--   ALTER TABLE "automation_runs" DROP CONSTRAINT "automation_runs_mode_chk";
--   ALTER TABLE "automation_run_steps" DROP COLUMN "simulated";
--   ALTER TABLE "automation_runs" DROP COLUMN "mode";

-- AlterTable
ALTER TABLE "automation_runs" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'real';

-- AlterTable
ALTER TABLE "automation_run_steps" ADD COLUMN "simulated" BOOLEAN NOT NULL DEFAULT false;

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_mode_chk"
    CHECK ("mode" IN ('simulacao', 'sem_envio', 'real')) NOT VALID;
