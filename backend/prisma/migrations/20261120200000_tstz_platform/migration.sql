-- DB-10 (plataforma: clients, media_jobs): instantes guardados como texto ISO (UTC) viram TIMESTAMPTZ(3).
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
    ('clients', 'created_at', 'now()::text'),
    ('clients', 'updated_at', 'CASE WHEN created_at ~ ''^\d{4}-\d{2}-\d{2}'' AND pg_input_is_valid(created_at, ''timestamptz'') THEN created_at ELSE now()::text END'),
    ('media_jobs', 'created_at', 'now()::text')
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

ALTER TABLE "clients"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz,
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING NULLIF("updated_at", '')::timestamptz;

ALTER TABLE "media_jobs"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING NULLIF("created_at", '')::timestamptz;

RESET statement_timeout;
RESET lock_timeout;
RESET TimeZone;
