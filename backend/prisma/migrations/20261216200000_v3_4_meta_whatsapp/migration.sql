SET lock_timeout = '3s';

-- Cadastro da conta oficial; credenciais ficam no ambiente, nunca nesta tabela.
CREATE TABLE "whatsapp_cloud_accounts" (
  "id" TEXT NOT NULL,
  "channel_account_id" TEXT NOT NULL,
  "waba_id" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "whatsapp_cloud_accounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "whatsapp_cloud_accounts_channel_account_id_key" ON "whatsapp_cloud_accounts"("channel_account_id");
ALTER TABLE "whatsapp_cloud_accounts" ADD CONSTRAINT "whatsapp_cloud_accounts_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- Volta, somente após parar a porta e preservar os dados:
-- DROP TABLE "whatsapp_cloud_accounts";
