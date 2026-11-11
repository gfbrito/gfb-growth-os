-- AlterTable
ALTER TABLE "organic_stores" ADD COLUMN     "last_error" TEXT,
ADD COLUMN     "last_synced_at" TIMESTAMP(3),
ADD COLUMN     "sync_checks" JSONB,
ADD COLUMN     "sync_progress" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sync_stage" TEXT,
ADD COLUMN     "sync_started_at" TIMESTAMP(3),
ADD COLUMN     "sync_status" TEXT NOT NULL DEFAULT 'IDLE',
ADD COLUMN     "sync_total" INTEGER NOT NULL DEFAULT 0;
