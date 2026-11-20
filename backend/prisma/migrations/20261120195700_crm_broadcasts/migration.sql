-- Mensagens em massa do CRM (aditiva: tabela nova, nada existente muda)
CREATE TABLE "crm_broadcasts" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "instance_key" TEXT,
    "total_recipients" INTEGER NOT NULL,
    "matched_count" INTEGER NOT NULL,
    "excluded_opt_out" INTEGER NOT NULL DEFAULT 0,
    "excluded_invalid" INTEGER NOT NULL DEFAULT 0,
    "excluded_duplicate" INTEGER NOT NULL DEFAULT 0,
    "not_sent_reason" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_broadcasts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "crm_broadcasts_client_id_created_at_idx" ON "crm_broadcasts"("client_id", "created_at" DESC);
