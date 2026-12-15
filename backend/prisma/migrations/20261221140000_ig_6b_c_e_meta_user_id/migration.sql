SET lock_timeout = '3s';

-- IG.6b-c-e: channel_accounts.meta_user_id, o user_id do app da Meta que vem no signed_request do
-- POST /api/webhooks/meta/deauthorize (plano, IG.6b c: "marca a conta desconectada"). A rota acha a conta por
-- (meta_app_key, meta_user_id): o user_id é por app.
-- Só acrescenta: coluna anulável (contas de hoje ficam sem valor até reconectar ou o backfill da IG.6b) e índice.
-- channel_accounts é pequena (uma linha por conta de Instagram ou chip), então o índice vai no mesmo arquivo, sem
-- CONCURRENTLY; a trava é curta e limitada pelo lock_timeout.
-- Volta, nesta ordem:
--   DROP INDEX "channel_accounts_meta_app_key_meta_user_id_idx";
--   ALTER TABLE "channel_accounts" DROP COLUMN "meta_user_id";

-- AlterTable
ALTER TABLE "channel_accounts" ADD COLUMN "meta_user_id" TEXT;

-- CreateIndex
CREATE INDEX "channel_accounts_meta_app_key_meta_user_id_idx" ON "channel_accounts"("meta_app_key", "meta_user_id");
