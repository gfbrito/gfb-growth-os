SET lock_timeout = '3s';

-- 0.29-e: registro dos pedidos do titular e marca de lead apagado (só schema; nada grava até a 0.29-c).
-- Só ids e contagens, sem dado pessoal (L441). Tabela nova e vazia: CHECKs entram validados.
-- erased_at sem default: ADD COLUMN não reescreve ads_leads.
-- Volta:
--   DROP TABLE "privacy_requests";
--   ALTER TABLE "ads_leads" DROP COLUMN "erased_at";

-- AlterTable
ALTER TABLE "ads_leads" ADD COLUMN     "erased_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "privacy_requests" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT,
    "kind" TEXT NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "requested_by_user_id" TEXT,
    "subject_ref" TEXT,
    "status" TEXT NOT NULL DEFAULT 'aberto',
    "completed_at" TIMESTAMPTZ(3),
    "result" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "privacy_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "privacy_requests_organization_id_status_due_at_idx" ON "privacy_requests"("organization_id", "status", "due_at");

-- AddForeignKey
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só SQL
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_kind_chk" CHECK ("kind" IN ('apagar_titular', 'exportar_titular', 'apagar_cliente'));
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_status_chk" CHECK ("status" IN ('aberto', 'concluido', 'recusado'));
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_completed_chk" CHECK (("status" = 'aberto') = ("completed_at" IS NULL));
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_due_chk" CHECK ("due_at" > "requested_at");
