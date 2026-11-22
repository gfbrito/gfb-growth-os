-- Rotinas por serviço: vários dias da semana por modelo (task_routines.templates[].weekdays,
-- só JSON — sem mudança de schema) e ajuste de dias por cliente.
-- Escrito à mão: NÃO deixar o prisma gerar DROP dos índices parciais de
-- 20261119190340_tasks_integrity (tasks_one_open_per_series_uq / tasks_one_open_system_per_ref_uq).
ALTER TABLE "client_routine_subscriptions" ADD COLUMN IF NOT EXISTS "schedule_overrides" JSONB;
ALTER TABLE "client_routine_subscriptions" DROP CONSTRAINT IF EXISTS "client_routine_subscriptions_schedule_overrides_obj_chk";
ALTER TABLE "client_routine_subscriptions" ADD CONSTRAINT "client_routine_subscriptions_schedule_overrides_obj_chk"
  CHECK ("schedule_overrides" IS NULL OR jsonb_typeof("schedule_overrides") = 'object');
