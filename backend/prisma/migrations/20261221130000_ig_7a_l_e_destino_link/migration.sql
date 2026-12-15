SET lock_timeout = '3s';

-- IG.7a-l-e: destino do link rastreado /r/:token (plano, IG.7, rodada redonda 4: "destino do link /r/:token gravado
-- no servidor, em tabela própria, nunca como parâmetro da URL (sem redirecionamento aberto); só https").
-- Tabela nova e vazia: CHECKs entram validados. client_id com FK RESTRICT; fluxo e versão presos ao cliente
-- pelas FKs compostas, como em automation_runs. Um destino por (versão, nó): a versão é imutável, então mudar o
-- destino é versão nova, e a versão entra no hash da IG.8 (a).
-- Volta:
--   DROP TABLE "automation_links";

-- CreateTable
CREATE TABLE "automation_links" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "flow_id" TEXT NOT NULL,
    "flow_version_id" TEXT NOT NULL,
    "node_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "destination_url" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "automation_links_token_key" ON "automation_links"("token");

-- CreateIndex
CREATE INDEX "automation_links_client_id_idx" ON "automation_links"("client_id");

-- CreateIndex
CREATE INDEX "automation_links_organization_id_idx" ON "automation_links"("organization_id");

-- CreateIndex
CREATE INDEX "automation_links_flow_id_idx" ON "automation_links"("flow_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_links_flow_version_id_node_id_key" ON "automation_links"("flow_version_id", "node_id");

-- AddForeignKey
ALTER TABLE "automation_links" ADD CONSTRAINT "automation_links_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_links" ADD CONSTRAINT "automation_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_links" ADD CONSTRAINT "automation_links_flow_id_client_id_fkey" FOREIGN KEY ("flow_id", "client_id") REFERENCES "automation_flows"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_links" ADD CONSTRAINT "automation_links_flow_version_id_flow_id_fkey" FOREIGN KEY ("flow_version_id", "flow_id") REFERENCES "automation_flow_versions"("id", "flow_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "automation_links" ADD CONSTRAINT "automation_links_https_chk"
    CHECK ("destination_url" LIKE 'https://%');
ALTER TABLE "automation_links" ADD CONSTRAINT "automation_links_token_chk"
    CHECK ("token" ~ '^[A-Za-z0-9_-]{16,64}$');
