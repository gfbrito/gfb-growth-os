SET lock_timeout = '3s';

-- 1C.3: código de uso único da conexão do WhatsApp oficial. Tabela nova e vazia; nada lê nem grava nela com
-- WHATSAPP_CONNECTION_START_ENABLED desligada. Guarda só o SHA-256 do código (code_hash), nunca o texto.
-- Aditiva (docs/MIGRACOES.md, N-1): FKs e CHECKs entram NOT VALID; os índices vêm nas pastas
-- 20261223100100_1c_3_codigo_hash_uq e 20261223100200_1c_3_codigo_cliente_idx, com CONCURRENTLY, um por arquivo.
-- A FK composta (client_id, organization_id) recusa código de cliente de outra organização.
-- Autoria (created_by_user_id, used_by_user_id) são IDs internos sem FK, como em chat_messages.approved_by_user_id.
-- Volta: docs/SQL_MANUAL.md, seção 1C.3.

CREATE TABLE "whatsapp_connection_codes" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "used_by_user_id" TEXT,

    CONSTRAINT "whatsapp_connection_codes_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "whatsapp_connection_codes" ADD CONSTRAINT "whatsapp_connection_codes_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "whatsapp_connection_codes" ADD CONSTRAINT "whatsapp_connection_codes_client_id_organization_id_fkey"
    FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- Só de SQL (docs/SQL_MANUAL.md)
-- O hash é hex minúsculo de 64 caracteres: um texto puro (base64url de 43) nunca cabe aqui.
ALTER TABLE "whatsapp_connection_codes" ADD CONSTRAINT "whatsapp_connection_codes_hash_chk"
    CHECK ("code_hash" ~ '^[0-9a-f]{64}$') NOT VALID;
-- Validade curta: vence depois de criado e em no máximo 15 min (o código usa 10).
ALTER TABLE "whatsapp_connection_codes" ADD CONSTRAINT "whatsapp_connection_codes_validade_chk"
    CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + interval '15 minutes') NOT VALID;
-- Uso: hora e autor juntos.
ALTER TABLE "whatsapp_connection_codes" ADD CONSTRAINT "whatsapp_connection_codes_uso_chk"
    CHECK (("used_at" IS NULL) = ("used_by_user_id" IS NULL)) NOT VALID;
