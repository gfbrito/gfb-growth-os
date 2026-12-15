SET lock_timeout = '3s';

-- IG.4b-e: etiquetas, campos e origem no contato do canal (plano, IG.4 e divisão da rodada redonda 3:
-- "IG.4b etiquetas, campos e origem no lead"; "o contato grava a origem (post, ref, anúncio) e, quando ligado
-- a Lead, a origem aparece no lead do painel").
-- Só acrescenta colunas em channel_contacts: anuláveis ou com default constante (sem reescrever a tabela).
-- Ficam na linha do contato, então a exclusão e a exportação do titular que já cobrem channel_contacts cobrem também.
-- leads não muda: o painel mostra a origem do contato ligado pela lead_ref.
-- CHECKs novos em tabela existente entram NOT VALID (docs/MIGRACOES.md, N-1).
-- Volta, nesta ordem:
--   ALTER TABLE "channel_contacts" DROP CONSTRAINT "channel_contacts_custom_fields_obj_chk";
--   ALTER TABLE "channel_contacts" DROP CONSTRAINT "channel_contacts_origin_kind_chk";
--   ALTER TABLE "channel_contacts" DROP COLUMN "tags", DROP COLUMN "origin_ref", DROP COLUMN "origin_kind",
--       DROP COLUMN "origin_at", DROP COLUMN "custom_fields";

-- AlterTable
ALTER TABLE "channel_contacts" ADD COLUMN     "custom_fields" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "origin_at" TIMESTAMPTZ(3),
ADD COLUMN     "origin_kind" TEXT,
ADD COLUMN     "origin_ref" TEXT,
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_origin_kind_chk"
    CHECK ("origin_kind" IS NULL OR "origin_kind" IN ('post', 'ref', 'anuncio')) NOT VALID;
ALTER TABLE "channel_contacts" ADD CONSTRAINT "channel_contacts_custom_fields_obj_chk"
    CHECK (jsonb_typeof("custom_fields") = 'object') NOT VALID;
