SET lock_timeout = '3s';

-- P4c/e: colisões achadas antes de um índice único. Tabela nova e vazia.
-- Volta: DROP TABLE "migration_conflicts";

-- CreateTable
CREATE TABLE "migration_conflicts" (
    "id" BIGSERIAL NOT NULL,
    "migracao" TEXT NOT NULL,
    "tabela" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "ids" TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "migration_conflicts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "migration_conflicts_migracao_tabela_idx" ON "migration_conflicts"("migracao", "tabela");
