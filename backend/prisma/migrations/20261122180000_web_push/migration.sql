-- Web Push do PWA (aditiva): aparelhos inscritos, preferências por usuário e trava de deduplicação.
-- Escrita à mão: não toca em nenhum índice existente (os únicos parciais de tasks_integrity ficam como estão).

-- CreateTable
CREATE TABLE "push_subscriptions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "user_agent" TEXT,
    "device_label" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_success_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_preferences" (
    "user_id" TEXT NOT NULL,
    "events" JSONB NOT NULL DEFAULT '{}',
    "client_ids" JSONB,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "push_dedupe" (
    "key" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "push_dedupe_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");
CREATE INDEX "push_subscriptions_user_id_idx" ON "push_subscriptions"("user_id");
CREATE INDEX "push_subscriptions_organization_id_idx" ON "push_subscriptions"("organization_id");
CREATE INDEX "push_dedupe_sent_at_idx" ON "push_dedupe"("sent_at");

-- AddForeignKey
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "push_preferences" ADD CONSTRAINT "push_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Mensagens manuais/agendadas da agência (push_campaigns)
CREATE TABLE "push_campaigns" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "created_by" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "url" TEXT NOT NULL DEFAULT '/',
    "audience" JSONB NOT NULL,
    "send_at" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL DEFAULT 'agendada',
    "sent_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "recipients_count" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "push_campaigns_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "push_campaigns_status_send_at_idx" ON "push_campaigns"("status", "send_at");
CREATE INDEX "push_campaigns_organization_id_created_at_idx" ON "push_campaigns"("organization_id", "created_at" DESC);

-- Regras de alerta personalizadas (push_rules)
CREATE TABLE "push_rules" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "created_by" TEXT,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "window" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "recipients" JSONB,
    "cooldown_hours" INTEGER NOT NULL DEFAULT 24,
    "last_fired_at" TIMESTAMPTZ(3),
    "last_value" DOUBLE PRECISION,
    "last_checked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_rules_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "push_rules_organization_id_idx" ON "push_rules"("organization_id");
CREATE INDEX "push_rules_client_id_idx" ON "push_rules"("client_id");
CREATE INDEX "push_rules_enabled_idx" ON "push_rules"("enabled");
ALTER TABLE "push_rules" ADD CONSTRAINT "push_rules_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
