-- CONCURRENTLY deve ser o único comando; conferir pg_index.indisvalid após aplicar.
-- Volta: DROP INDEX CONCURRENTLY IF EXISTS "task_routines_organization_id_idx";
CREATE INDEX CONCURRENTLY "task_routines_organization_id_idx" ON "task_routines"("organization_id");
