SET lock_timeout = '3s';

-- 6.6-e: tabela vazia, sem rotas de escrita. Down em docs/SQL_MANUAL.md.
-- A PK clients(id) já garante que este par nunca tem duplicatas.
-- A FK composta recusa cliente de outra organização, inclusive no UPDATE.
CREATE UNIQUE INDEX "clients_id_organization_id_key" ON "clients"("id", "organization_id");

CREATE TABLE "knowledge_items" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" TEXT,
  "updated_by" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version" INTEGER NOT NULL DEFAULT 1,

  CONSTRAINT "knowledge_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "knowledge_items_title_chk" CHECK (char_length("title") BETWEEN 1 AND 200 AND char_length(btrim("title")) > 0),
  CONSTRAINT "knowledge_items_content_chk" CHECK (char_length("content") BETWEEN 1 AND 50000),
  CONSTRAINT "knowledge_items_version_chk" CHECK ("version" >= 1),
  CONSTRAINT "knowledge_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "knowledge_items_client_id_organization_id_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "knowledge_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "knowledge_items_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "knowledge_items_organization_id_client_id_idx" ON "knowledge_items"("organization_id", "client_id");
CREATE INDEX "knowledge_items_created_by_idx" ON "knowledge_items"("created_by");
CREATE INDEX "knowledge_items_updated_by_idx" ON "knowledge_items"("updated_by");
