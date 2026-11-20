-- CreateTable
CREATE TABLE "client_report_notes" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "mes" TEXT NOT NULL,
    "texto" TEXT NOT NULL,
    "autor" TEXT NOT NULL,
    "autor_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "client_report_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "client_report_notes_client_id_mes_key" ON "client_report_notes"("client_id", "mes");
