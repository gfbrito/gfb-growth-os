SET lock_timeout = '3s';

-- V0-e: last_login_at no usuário e contagem diária de aberturas por aba (só schema; nada grava até a V0-c).
-- Só contagem: sem id de usuário e sem conteúdo de tela (L996). Tabela nova e vazia: CHECKs entram validados.
-- Volta:
--   DROP TABLE "usage_tab_daily";
--   ALTER TABLE "users" DROP COLUMN "last_login_at";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "last_login_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "usage_tab_daily" (
    "id" BIGSERIAL NOT NULL,
    "day" DATE NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT,
    "role" TEXT NOT NULL,
    "tab" TEXT NOT NULL,
    "opens" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "usage_tab_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "usage_tab_daily_organization_id_day_idx" ON "usage_tab_daily"("organization_id", "day");

-- AddForeignKey
ALTER TABLE "usage_tab_daily" ADD CONSTRAINT "usage_tab_daily_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_tab_daily" ADD CONSTRAINT "usage_tab_daily_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só SQL: um contador por dia, organização, cliente, papel e aba. Dois únicos parciais porque
-- o único comum deixa passar dois client_id nulos.
CREATE UNIQUE INDEX "usage_tab_daily_cliente_uniq" ON "usage_tab_daily"("day", "organization_id", "client_id", "role", "tab") WHERE "client_id" IS NOT NULL;
CREATE UNIQUE INDEX "usage_tab_daily_agencia_uniq" ON "usage_tab_daily"("day", "organization_id", "role", "tab") WHERE "client_id" IS NULL;

ALTER TABLE "usage_tab_daily" ADD CONSTRAINT "usage_tab_daily_role_chk" CHECK ("role" IN ('SUPER_ADMIN', 'OWNER', 'ADMIN', 'GESTOR', 'COLLABORATOR', 'CLIENT'));
ALTER TABLE "usage_tab_daily" ADD CONSTRAINT "usage_tab_daily_tab_chk" CHECK ("tab" ~ '^[a-z0-9_-]{1,40}$');
ALTER TABLE "usage_tab_daily" ADD CONSTRAINT "usage_tab_daily_opens_chk" CHECK ("opens" >= 0);
