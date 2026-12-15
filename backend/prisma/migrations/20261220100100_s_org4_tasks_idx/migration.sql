-- CONCURRENTLY deve ser o único comando; conferir pg_index.indisvalid após aplicar.
-- Volta: DROP INDEX CONCURRENTLY IF EXISTS "tasks_organization_id_idx";
CREATE INDEX CONCURRENTLY "tasks_organization_id_idx" ON "tasks"("organization_id");
