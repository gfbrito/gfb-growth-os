-- Auditoria das mudanças de configuração das conversões do WhatsApp (AUTO-7).
CREATE TABLE "conversion_config_audits" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "user_id" TEXT,
    "user_name" TEXT,
    "field" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "conversion_config_audits_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "conversion_config_audits_client_id_created_at_idx" ON "conversion_config_audits"("client_id", "created_at");

-- Log de conversão "DELIVERED" gravado em modo simulação nunca foi entregue: vira SIMULATED (TRK-9).
UPDATE "conversion_audit_logs" SET "status" = 'SIMULATED' WHERE "simulated" = true AND "status" = 'DELIVERED';
