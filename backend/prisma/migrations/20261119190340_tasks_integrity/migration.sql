-- Integridade do módulo de tarefas (revisão 2026-11-19).
-- Limpeza prévia para as constraints abaixo não falharem com dados antigos.
UPDATE "tasks" SET "client_id" = NULL WHERE "client_id" = '';
UPDATE "tasks" SET "assigned_user_id" = NULL
  WHERE "assigned_user_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "tasks"."assigned_user_id");
DELETE FROM "task_comments" c WHERE NOT EXISTS (SELECT 1 FROM "tasks" t WHERE t."id" = c."task_id");
DELETE FROM "task_history" h WHERE NOT EXISTS (SELECT 1 FROM "tasks" t WHERE t."id" = h."task_id");
UPDATE "client_routine_subscriptions" SET "series_ids" = '{}' WHERE "series_ids" IS NULL;
-- (Sem FK em client_routine_subscriptions.client_id: a inscrição da agência usa "__agency__".)

-- Duplicatas abertas (mesma série / mesma tarefa de sistema): mantém a mais antiga
WITH r AS (
  SELECT "id", row_number() OVER (PARTITION BY "series_id" ORDER BY "due_date" NULLS LAST, "created_at", "id") rn
  FROM "tasks" WHERE "series_id" IS NOT NULL AND "deleted_at" IS NULL AND "status" <> 'DONE'
)
UPDATE "tasks" t SET "deleted_at" = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM r WHERE t."id" = r."id" AND r.rn > 1;
WITH r AS (
  SELECT "id", row_number() OVER (PARTITION BY "source_ref" ORDER BY "created_at", "id") rn
  FROM "tasks" WHERE "source" = 'SYSTEM' AND "source_ref" IS NOT NULL AND "deleted_at" IS NULL AND "status" <> 'DONE'
)
UPDATE "tasks" t SET "deleted_at" = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM r WHERE t."id" = r."id" AND r.rn > 1;

-- CreateIndex
CREATE INDEX "tasks_deleted_at_due_date_idx" ON "tasks"("deleted_at", "due_date");

-- CreateIndex
CREATE INDEX "tasks_deleted_at_status_idx" ON "tasks"("deleted_at", "status");

-- CreateIndex
CREATE INDEX "tasks_deleted_at_created_at_idx" ON "tasks"("deleted_at", "created_at");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assigned_user_id_fkey" FOREIGN KEY ("assigned_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_history" ADD CONSTRAINT "task_history_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Regra 3: no máximo uma ocorrência aberta por série; uma tarefa de sistema aberta por sourceRef.
-- (Índices parciais não são representáveis no schema.prisma: se `prisma migrate dev` propuser
--  DROP destes índices numa migração futura, REMOVA o DROP do SQL gerado.)
CREATE UNIQUE INDEX IF NOT EXISTS "tasks_one_open_per_series_uq"
  ON "tasks" ("series_id") WHERE "series_id" IS NOT NULL AND "deleted_at" IS NULL AND "status" <> 'DONE';
CREATE UNIQUE INDEX IF NOT EXISTS "tasks_one_open_system_per_ref_uq"
  ON "tasks" ("source_ref") WHERE "source" = 'SYSTEM' AND "source_ref" IS NOT NULL AND "deleted_at" IS NULL AND "status" <> 'DONE';

-- Valores fechados (o app valida; o banco é a última barreira)
UPDATE "tasks" SET "due_date" = NULL
  WHERE "due_date" IS NOT NULL AND "due_date" !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$';
UPDATE "tasks" SET "status" = 'TODO' WHERE "status" NOT IN ('TODO','IN_PROGRESS','WAITING','AWAITING_APPROVAL','DONE');
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_status_chk"
  CHECK ("status" IN ('TODO','IN_PROGRESS','WAITING','AWAITING_APPROVAL','DONE'));
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_due_date_fmt_chk"
  CHECK ("due_date" IS NULL OR "due_date" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$');
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_checklists_array_chk" CHECK (jsonb_typeof("checklists") = 'array');
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_attachments_array_chk" CHECK (jsonb_typeof("attachments") = 'array');
