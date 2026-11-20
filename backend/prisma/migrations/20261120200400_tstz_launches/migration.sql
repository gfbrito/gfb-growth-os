-- DB-10 (lançamentos e WhatsApp: launches, launch_*, whatsapp_instances.last_active): instantes guardados como texto ISO (UTC) viram TIMESTAMPTZ(3).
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
    ('whatsapp_instances', 'last_active', NULL),
    ('launches', 'created_at', 'now()::text'),
    ('launches', 'updated_at', NULL),
    ('launch_groups', 'created_at', 'now()::text'),
    ('launch_participants', 'joined_at', 'now()::text'),
    ('launch_participants', 'left_at', NULL),
    ('launch_clicks', 'created_at', 'now()::text'),
    ('launch_creation_queue', 'created_at', 'now()::text'),
    ('launch_creation_queue', 'processed_at', NULL),
    ('launch_messages', 'scheduled_at', NULL),
    ('launch_messages', 'created_at', 'now()::text'),
    ('launch_messages', 'updated_at', NULL),
    ('launch_scheduled_actions', 'scheduled_at', 'CASE WHEN created_at ~ ''^\d{4}-\d{2}-\d{2}'' AND pg_input_is_valid(created_at, ''timestamptz'') THEN created_at ELSE now()::text END'),
    ('launch_scheduled_actions', 'executed_at', NULL),
    ('launch_scheduled_actions', 'created_at', 'now()::text'),
    ('launch_inbox_messages', 'received_at', 'now()::text'),
    ('launch_inbox_messages', 'replied_at', NULL),
    ('launch_webhooks', 'created_at', 'now()::text'),
    ('launch_webhook_deliveries', 'occurred_at', 'now()::text')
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

ALTER TABLE "whatsapp_instances"
  ALTER COLUMN "last_active" TYPE TIMESTAMPTZ(3) USING NULLIF("last_active", '')::timestamptz;

ALTER TABLE "launches"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz,
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING NULLIF("updated_at", '')::timestamptz;

ALTER TABLE "launch_groups"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "launch_participants"
  ALTER COLUMN "joined_at" TYPE TIMESTAMPTZ(3) USING NULLIF("joined_at", '')::timestamptz,
  ALTER COLUMN "left_at" TYPE TIMESTAMPTZ(3) USING NULLIF("left_at", '')::timestamptz;

ALTER TABLE "launch_clicks"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "launch_creation_queue"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz,
  ALTER COLUMN "processed_at" TYPE TIMESTAMPTZ(3) USING NULLIF("processed_at", '')::timestamptz;

ALTER TABLE "launch_messages"
  ALTER COLUMN "scheduled_at" TYPE TIMESTAMPTZ(3) USING NULLIF("scheduled_at", '')::timestamptz,
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz,
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING NULLIF("updated_at", '')::timestamptz;

ALTER TABLE "launch_scheduled_actions"
  ALTER COLUMN "scheduled_at" TYPE TIMESTAMPTZ(3) USING NULLIF("scheduled_at", '')::timestamptz,
  ALTER COLUMN "executed_at" TYPE TIMESTAMPTZ(3) USING NULLIF("executed_at", '')::timestamptz,
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "launch_inbox_messages"
  ALTER COLUMN "received_at" TYPE TIMESTAMPTZ(3) USING NULLIF("received_at", '')::timestamptz,
  ALTER COLUMN "replied_at" TYPE TIMESTAMPTZ(3) USING NULLIF("replied_at", '')::timestamptz;

ALTER TABLE "launch_webhooks"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "launch_webhook_deliveries"
  ALTER COLUMN "occurred_at" TYPE TIMESTAMPTZ(3) USING NULLIF("occurred_at", '')::timestamptz;

RESET statement_timeout;
RESET lock_timeout;
RESET TimeZone;
