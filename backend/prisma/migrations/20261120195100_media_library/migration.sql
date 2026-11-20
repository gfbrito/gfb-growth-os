-- CreateTable
CREATE TABLE "media_assets" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "uploaded_by_id" TEXT,
    "original_name" TEXT NOT NULL,
    "storage_path" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "duration_seconds" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_uploads" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "total_bytes" BIGINT NOT NULL,
    "chunk_bytes" INTEGER NOT NULL,
    "total_chunks" INTEGER NOT NULL,
    "next_chunk" INTEGER NOT NULL DEFAULT 0,
    "received_bytes" BIGINT NOT NULL DEFAULT 0,
    "mime_type" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UPLOADING',
    "asset_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "media_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_storage_path_key" ON "media_assets"("storage_path");

-- CreateIndex
CREATE INDEX "media_assets_client_id_created_at_idx" ON "media_assets"("client_id", "created_at");

-- CreateIndex
CREATE INDEX "media_uploads_user_id_status_idx" ON "media_uploads"("user_id", "status");

-- CreateIndex
CREATE INDEX "media_uploads_client_id_status_idx" ON "media_uploads"("client_id", "status");

-- CreateIndex
CREATE INDEX "media_uploads_status_expires_at_idx" ON "media_uploads"("status", "expires_at");

