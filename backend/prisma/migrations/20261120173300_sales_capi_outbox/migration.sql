-- Fila única de envio à API de Conversões da Meta (SA-1, PAY-5, PAY-6, WF-10, BUG-2, ARQ-2).
CREATE TABLE "capi_outbox" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_name" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "dataset_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),
    "error" TEXT,
    "trace_id" TEXT,
    "event_time" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "capi_outbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "capi_outbox_client_id_event_id_key" ON "capi_outbox"("client_id", "event_id");
CREATE INDEX "capi_outbox_status_next_at_idx" ON "capi_outbox"("status", "next_at");
CREATE INDEX "capi_outbox_source_source_id_idx" ON "capi_outbox"("source", "source_id");

-- Pedidos que o código antigo marcava "SENT" sem enviar nada à Meta (identityService simulado,
-- CSV, venda manual): o status honesto é NOT_SENT. Os da rota pixel_key têm fb_trace_id e ficam.
UPDATE "orders" SET "capi_status" = 'NOT_SENT' WHERE "capi_status" = 'SENT' AND "capi_fb_trace_id" IS NULL;
