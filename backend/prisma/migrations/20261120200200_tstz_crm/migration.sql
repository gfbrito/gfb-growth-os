-- DB-10 (CRM e vendas: leads, orders, recovery_items, automation_rules, operational_notifications): instantes guardados como texto ISO (UTC) viram TIMESTAMPTZ(3).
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
    ('leads', 'created_at', NULL),
    ('leads', 'updated_at', NULL),
    ('leads', 'first_seen', NULL),
    ('leads', 'last_seen', 'CASE WHEN created_at ~ ''^\d{4}-\d{2}-\d{2}'' AND pg_input_is_valid(created_at, ''timestamptz'') THEN created_at ELSE now()::text END'),
    ('leads', 'whatsapp_opt_out_at', NULL),
    ('leads', 'consent_at', NULL),
    ('orders', 'created_at', 'now()::text'),
    ('recovery_items', 'created_at', 'now()::text'),
    ('automation_rules', 'created_at', NULL),
    ('operational_notifications', 'created_at', 'now()::text')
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

ALTER TABLE "leads"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz,
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING NULLIF("updated_at", '')::timestamptz,
  ALTER COLUMN "first_seen" TYPE TIMESTAMPTZ(3) USING NULLIF("first_seen", '')::timestamptz,
  ALTER COLUMN "last_seen" TYPE TIMESTAMPTZ(3) USING NULLIF("last_seen", '')::timestamptz,
  ALTER COLUMN "whatsapp_opt_out_at" TYPE TIMESTAMPTZ(3) USING NULLIF("whatsapp_opt_out_at", '')::timestamptz,
  ALTER COLUMN "consent_at" TYPE TIMESTAMPTZ(3) USING NULLIF("consent_at", '')::timestamptz;

ALTER TABLE "orders"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "recovery_items"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "automation_rules"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

ALTER TABLE "operational_notifications"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

RESET statement_timeout;
RESET lock_timeout;
RESET TimeZone;
