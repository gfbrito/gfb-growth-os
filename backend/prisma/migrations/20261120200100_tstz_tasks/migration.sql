-- DB-10 (tarefas: tasks, task_comments, task_history, task_routines): instantes guardados como texto ISO (UTC) viram TIMESTAMPTZ(3).
-- Valor que não parseia: coluna nula vira NULL; coluna NOT NULL usa o created_at da linha (se válido) ou now().
-- Cada correção sai como WARNING com a contagem (log do prisma migrate deploy).
-- Tabelas pequenas; o ALTER reescreve a tabela e os índices sob ACCESS EXCLUSIVE, com lock_timeout curto.
SET lock_timeout = '10s';
SET statement_timeout = '5min';
SET TimeZone = 'UTC';

DO $$
DECLARE r record; n bigint;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('tasks', 'series_ended_at', NULL),
    ('tasks', 'approved_at', NULL),
    ('tasks', 'created_at', NULL),
    ('tasks', 'updated_at', NULL),
    ('tasks', 'completed_at', NULL),
    ('tasks', 'deleted_at', NULL),
    ('task_comments', 'created_at', 'now()::text'),
    ('task_history', 'created_at', 'now()::text'),
    ('task_routines', 'created_at', 'now()::text'),
    ('task_routines', 'updated_at', 'CASE WHEN created_at ~ ''^\d{4}-\d{2}-\d{2}'' AND pg_input_is_valid(created_at, ''timestamptz'') THEN created_at ELSE now()::text END')
  ) AS v(tbl, col, fallback) LOOP
    EXECUTE format(
      'UPDATE %I SET %I = %s WHERE %I IS NOT NULL AND NOT (%I ~ ''^\d{4}-\d{2}-\d{2}'' AND pg_input_is_valid(%I, ''timestamptz''))',
      r.tbl, r.col, coalesce(r.fallback, 'NULL'), r.col, r.col, r.col);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      RAISE WARNING 'DB-10: %.%: % valor(es) inválido(s) trocado(s) por %', r.tbl, r.col, n, coalesce(r.fallback, 'NULL');
    END IF;
  END LOOP;
END $$;

ALTER TABLE "tasks"
  ALTER COLUMN "series_ended_at" TYPE TIMESTAMPTZ(3) USING NULLIF("series_ended_at", '')::timestamptz,
  ALTER COLUMN "approved_at" TYPE TIMESTAMPTZ(3) USING NULLIF("approved_at", '')::timestamptz,
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz,
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING NULLIF("updated_at", '')::timestamptz,
  ALTER COLUMN "completed_at" TYPE TIMESTAMPTZ(3) USING NULLIF("completed_at", '')::timestamptz,
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING NULLIF("deleted_at", '')::timestamptz;

ALTER TABLE "task_comments"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "task_history"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "task_routines"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz,
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING NULLIF("updated_at", '')::timestamptz;

RESET statement_timeout;
RESET lock_timeout;
RESET TimeZone;
