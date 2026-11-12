-- AlterTable
ALTER TABLE "organic_daily_metrics" ADD COLUMN     "metrics_source" TEXT;

-- AlterTable
ALTER TABLE "organic_comments" ADD COLUMN     "deleted_at" TIMESTAMPTZ(3);

