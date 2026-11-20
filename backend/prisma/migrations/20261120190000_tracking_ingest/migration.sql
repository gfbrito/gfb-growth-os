-- Rastreamento do site (D-6): dedupe de events_raw, UTMs e índices de retenção.

-- UTMs, gclid e fbclid (TRK-11)
ALTER TABLE "events_raw" ADD COLUMN "utms" JSONB;
ALTER TABLE "checkout_intents" ADD COLUMN "utms" JSONB;

-- Dedupe (TRK-12): remove repetidos antigos (fica a linha mais antiga) e troca o índice por um único
DELETE FROM "events_raw" e
USING "events_raw" d
WHERE e."pixel_key" = d."pixel_key" AND e."event_id" = d."event_id" AND e."event_name" = d."event_name"
  AND (e."created_at", e."id") > (d."created_at", d."id");
DROP INDEX IF EXISTS "events_raw_event_id_event_name_pixel_key_idx";
CREATE UNIQUE INDEX "events_raw_pixel_key_event_id_event_name_key" ON "events_raw"("pixel_key", "event_id", "event_name");

-- Retenção por idade (DB-4)
CREATE INDEX "events_raw_created_at_idx" ON "events_raw"("created_at");
CREATE INDEX "checkout_intents_created_at_idx" ON "checkout_intents"("created_at");

-- PII já gravada (LGPD-3): IP de events_raw vira hash e user_data perde e-mail/telefone em claro
UPDATE "events_raw" SET "ip_address" = encode(sha256(convert_to("ip_address", 'UTF8')), 'hex')
WHERE "ip_address" IS NOT NULL AND "ip_address" !~ '^[0-9a-f]{64}$';
UPDATE "events_raw" SET "user_data" = '{}'::jsonb
WHERE "user_data" IS NOT NULL AND ("user_data" ? 'email' OR "user_data" ? 'phone');
