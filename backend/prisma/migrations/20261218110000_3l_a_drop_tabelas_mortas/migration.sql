SET lock_timeout = '3s';

-- 3L-a: tabelas sem uso no código desde 0b80254 e com 0 linhas em produção (contado em 15/12/2026).
-- segunda-versao: 20261111175626_init
-- Volta (tabelas vazias; recria a estrutura):
--   CREATE TABLE "service_catalog" ("id" TEXT NOT NULL, "organization_id" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT,
--     "default_price_cents" BIGINT NOT NULL DEFAULT 0, "is_active" BOOLEAN NOT NULL DEFAULT true,
--     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "service_catalog_pkey" PRIMARY KEY ("id"));
--   CREATE UNIQUE INDEX "service_catalog_organization_id_name_key" ON "service_catalog"("organization_id", "name");
--   ALTER TABLE "service_catalog" ADD CONSTRAINT "service_catalog_organization_id_fkey" FOREIGN KEY ("organization_id")
--     REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--   CREATE TABLE "media_jobs" ("id" TEXT NOT NULL, "client_id" TEXT, "type" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'QUEUED',
--     "title" TEXT NOT NULL, "progress" INTEGER NOT NULL DEFAULT 0, "duration_seconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
--     "output_video_url" TEXT, "transcript_sample" JSONB, "created_at" TIMESTAMPTZ(3) NOT NULL,
--     CONSTRAINT "media_jobs_pkey" PRIMARY KEY ("id"));
--   CREATE TABLE "speakers" ("id" TEXT NOT NULL, "client_id" TEXT NOT NULL, "name" TEXT NOT NULL, "avatar_url" TEXT,
--     "voice_embedding" DOUBLE PRECISION[], "sample_count" INTEGER NOT NULL DEFAULT 0,
--     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "speakers_pkey" PRIMARY KEY ("id"));
--   CREATE TABLE "speaker_samples" ("id" TEXT NOT NULL, "speaker_id" TEXT NOT NULL, "file_path" TEXT NOT NULL,
--     "duration_seconds" DOUBLE PRECISION NOT NULL, "sample_embedding" DOUBLE PRECISION[],
--     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "speaker_samples_pkey" PRIMARY KEY ("id"));
--   ALTER TABLE "speaker_samples" ADD CONSTRAINT "speaker_samples_speaker_id_fkey" FOREIGN KEY ("speaker_id")
--     REFERENCES "speakers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP TABLE IF EXISTS "speaker_samples";
DROP TABLE IF EXISTS "speakers";
DROP TABLE IF EXISTS "media_jobs";
DROP TABLE IF EXISTS "service_catalog";
