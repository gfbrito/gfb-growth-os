SET lock_timeout = '3s';

-- Volta: DROP TABLE "automation_link_clicks"; DROP TABLE "automation_allowed_domains";

-- CreateTable
CREATE TABLE "automation_link_clicks" (
    "id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "channel_contact_id" TEXT,
    "client_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "clicked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_link_clicks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_allowed_domains" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_allowed_domains_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automation_link_clicks_link_id_idx" ON "automation_link_clicks"("link_id");

-- CreateIndex
CREATE INDEX "automation_link_clicks_run_id_idx" ON "automation_link_clicks"("run_id");

-- CreateIndex
CREATE INDEX "automation_link_clicks_channel_contact_id_idx" ON "automation_link_clicks"("channel_contact_id");

-- CreateIndex
CREATE INDEX "automation_link_clicks_client_id_idx" ON "automation_link_clicks"("client_id");

-- CreateIndex
CREATE INDEX "automation_link_clicks_organization_id_idx" ON "automation_link_clicks"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_allowed_domains_organization_id_domain_key" ON "automation_allowed_domains"("organization_id", "domain");

-- AddForeignKey
ALTER TABLE "automation_link_clicks" ADD CONSTRAINT "automation_link_clicks_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "automation_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_link_clicks" ADD CONSTRAINT "automation_link_clicks_run_id_client_id_fkey" FOREIGN KEY ("run_id", "client_id") REFERENCES "automation_runs"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_link_clicks" ADD CONSTRAINT "automation_link_clicks_channel_contact_id_client_id_fkey" FOREIGN KEY ("channel_contact_id", "client_id") REFERENCES "channel_contacts"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_link_clicks" ADD CONSTRAINT "automation_link_clicks_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_link_clicks" ADD CONSTRAINT "automation_link_clicks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_allowed_domains" ADD CONSTRAINT "automation_allowed_domains_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

