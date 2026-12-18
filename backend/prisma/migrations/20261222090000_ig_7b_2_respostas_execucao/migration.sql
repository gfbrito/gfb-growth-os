SET lock_timeout = '3s';

-- IG.7b/2: resposta do Direct entregue à execução (dedupe durável por conta e evento).
-- Volta: DROP TABLE "automation_run_replies";
-- FKs NOT VALID (docs/MIGRACOES.md, N-1): validar em migração posterior, depois de pelo menos sete dias de escrita em produção.

-- CreateTable
CREATE TABLE "automation_run_replies" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel_account_id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "node_id" TEXT NOT NULL,
    "passagem" INTEGER NOT NULL,
    "texto" TEXT,
    "responded_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "outcome" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_run_replies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automation_run_replies_run_id_idx" ON "automation_run_replies"("run_id");

-- CreateIndex
CREATE INDEX "automation_run_replies_client_id_idx" ON "automation_run_replies"("client_id");

-- CreateIndex
CREATE INDEX "automation_run_replies_organization_id_idx" ON "automation_run_replies"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_run_replies_channel_account_id_event_key_key" ON "automation_run_replies"("channel_account_id", "event_key");

-- AddForeignKey
ALTER TABLE "automation_run_replies" ADD CONSTRAINT "automation_run_replies_run_id_client_id_fkey" FOREIGN KEY ("run_id", "client_id") REFERENCES "automation_runs"("id", "client_id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "automation_run_replies" ADD CONSTRAINT "automation_run_replies_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "automation_run_replies" ADD CONSTRAINT "automation_run_replies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
