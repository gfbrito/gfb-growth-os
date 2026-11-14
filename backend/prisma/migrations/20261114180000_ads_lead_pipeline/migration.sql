-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "leads_dataset_id" TEXT;

-- AlterTable
ALTER TABLE "ads_leads" ADD COLUMN     "disqualify_note" TEXT,
ADD COLUMN     "disqualify_reason" TEXT,
ADD COLUMN     "sale_currency" TEXT,
ADD COLUMN     "sale_value" DECIMAL(14,2),
ADD COLUMN     "stage" TEXT NOT NULL DEFAULT 'NOVO',
ADD COLUMN     "stage_changed_at" TIMESTAMPTZ(3),
ADD COLUMN     "stage_changed_by" TEXT;

-- CreateTable
CREATE TABLE "ads_lead_stage_events" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "from_stage" TEXT NOT NULL,
    "to_stage" TEXT NOT NULL,
    "user_id" TEXT,
    "user_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "meta_event" TEXT,
    "meta_status" TEXT NOT NULL DEFAULT 'NAO_ENVIA',
    "meta_attempts" INTEGER NOT NULL DEFAULT 0,
    "meta_next_at" TIMESTAMPTZ(3),
    "meta_sent_at" TIMESTAMPTZ(3),
    "meta_error" TEXT,
    "meta_trace_id" TEXT,
    "dataset_id" TEXT,
    "reason" TEXT,
    "note" TEXT,
    "value" DECIMAL(14,2),
    "currency" TEXT,

    CONSTRAINT "ads_lead_stage_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ads_lead_stage_events_client_id_lead_id_created_at_idx" ON "ads_lead_stage_events"("client_id", "lead_id", "created_at");

-- CreateIndex
CREATE INDEX "ads_lead_stage_events_meta_status_meta_next_at_idx" ON "ads_lead_stage_events"("meta_status", "meta_next_at");

-- CreateIndex
CREATE INDEX "ads_leads_client_id_stage_created_time_idx" ON "ads_leads"("client_id", "stage", "created_time" DESC);

