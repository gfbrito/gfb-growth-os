SET lock_timeout = '3s';

-- Prova do aceite: cliente, versão, data, IP em hash e papel do usuário no momento do aceite.
-- user_id anulável com ON DELETE SET NULL (padrão de tasks.assigned_user_id): a prova sobrevive
-- à exclusão do usuário sem travá-la; client_id segue NOT NULL RESTRICT (docs/MIGRACOES.md). Nunca CASCADE.
CREATE TABLE "terms_acceptances" (
  "id" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "user_id" TEXT,
  "user_role" "UserRole" NOT NULL,
  "terms_version" TEXT NOT NULL DEFAULT '2026-12-13',
  "accepted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ip_hash" TEXT NOT NULL,
  CONSTRAINT "terms_acceptances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "terms_acceptances_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "terms_acceptances_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- Só de SQL (docs/SQL_MANUAL.md): ip_hash é HMAC-SHA256 em hex minúsculo, nunca o IP em claro.
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_ip_hash_chk" CHECK ("ip_hash" ~ '^[0-9a-f]{64}$');

CREATE INDEX "terms_acceptances_client_id_terms_version_idx" ON "terms_acceptances"("client_id", "terms_version");
CREATE INDEX "terms_acceptances_user_id_idx" ON "terms_acceptances"("user_id");

-- Volta:
-- DROP TABLE "terms_acceptances";
