SET lock_timeout = '3s';

-- IG.dm: caixa de Direct do Instagram por cliente (conversas, mensagens e estado da busca pela API).
-- Aditiva (docs/MIGRACOES.md, N-1): três tabelas novas e vazias; nada muda nas tabelas existentes.
-- Todas as FKs (inclusive client_id -> clients, docs/MIGRACOES.md) e CHECKs entram NOT VALID; VALIDATE depois de 7 dias (SQL_MANUAL).
-- O texto das mensagens é dado pessoal: sai no ERASE do titular e do cliente (modules/channels/privacy.ts)
-- e na retenção de IG_DM_RETENTION_DAYS (padrão 90 dias).
-- CHECKs: docs/SQL_MANUAL.md, seção IG.dm. Volta: mesma seção.

-- CreateTable
CREATE TABLE "ig_dm_conversations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "channel_account_id" TEXT NOT NULL,
    "channel_contact_id" TEXT NOT NULL,
    "graph_conversation_id" TEXT,
    "last_message_at" TIMESTAMPTZ(3),
    "last_message_preview" TEXT,
    "last_message_kind" TEXT,
    "last_message_direction" TEXT,
    "last_inbound_at" TIMESTAMPTZ(3),
    "unread_count" INTEGER NOT NULL DEFAULT 0,
    "last_read_at" TIMESTAMPTZ(3),
    "profile_pic_url" TEXT,
    "profile_fetched_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ig_dm_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ig_dm_messages" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "channel_account_id" TEXT NOT NULL,
    "mid" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT,
    "story_id" TEXT,
    "story_url" TEXT,
    "attachment_type" TEXT,
    "attachment_url" TEXT,
    "status" TEXT NOT NULL,
    "error_reason" TEXT,
    "sent_by_user_id" TEXT,
    "client_request_id" TEXT,
    "via" TEXT NOT NULL,
    "provider_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ig_dm_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ig_dm_sync" (
    "channel_account_id" TEXT NOT NULL,
    "account_username" TEXT,
    "last_poll_at" TIMESTAMPTZ(3),
    "last_ok_at" TIMESTAMPTZ(3),
    "last_updated_time" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ig_dm_sync_pkey" PRIMARY KEY ("channel_account_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ig_dm_conversations_channel_contact_id_key" ON "ig_dm_conversations"("channel_contact_id");

-- CreateIndex
CREATE UNIQUE INDEX "ig_dm_conversations_id_client_id_key" ON "ig_dm_conversations"("id", "client_id");

-- CreateIndex
CREATE INDEX "ig_dm_conversations_client_id_last_message_at_id_idx" ON "ig_dm_conversations"("client_id", "last_message_at" DESC, "id");

-- CreateIndex
CREATE INDEX "ig_dm_conversations_channel_account_id_idx" ON "ig_dm_conversations"("channel_account_id");

-- CreateIndex
CREATE INDEX "ig_dm_conversations_organization_id_idx" ON "ig_dm_conversations"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "ig_dm_messages_channel_account_id_mid_key" ON "ig_dm_messages"("channel_account_id", "mid");

-- CreateIndex
CREATE UNIQUE INDEX "ig_dm_messages_conversation_id_client_request_id_key" ON "ig_dm_messages"("conversation_id", "client_request_id");

-- CreateIndex
CREATE INDEX "ig_dm_messages_conversation_id_provider_at_id_idx" ON "ig_dm_messages"("conversation_id", "provider_at", "id");

-- CreateIndex
CREATE INDEX "ig_dm_messages_conversation_id_updated_at_id_idx" ON "ig_dm_messages"("conversation_id", "updated_at", "id");

-- CreateIndex
CREATE INDEX "ig_dm_messages_client_id_provider_at_idx" ON "ig_dm_messages"("client_id", "provider_at");

-- AddForeignKey
ALTER TABLE "ig_dm_conversations" ADD CONSTRAINT "ig_dm_conversations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "ig_dm_conversations" ADD CONSTRAINT "ig_dm_conversations_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "ig_dm_conversations" ADD CONSTRAINT "ig_dm_conversations_channel_account_id_client_id_fkey" FOREIGN KEY ("channel_account_id", "client_id") REFERENCES "channel_accounts"("id", "client_id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "ig_dm_conversations" ADD CONSTRAINT "ig_dm_conversations_channel_contact_id_channel_account_id_fkey" FOREIGN KEY ("channel_contact_id", "channel_account_id") REFERENCES "channel_contacts"("id", "channel_account_id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_conversation_id_client_id_fkey" FOREIGN KEY ("conversation_id", "client_id") REFERENCES "ig_dm_conversations"("id", "client_id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "ig_dm_sync" ADD CONSTRAINT "ig_dm_sync_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- CHECKs (só SQL; docs/SQL_MANUAL.md)
ALTER TABLE "ig_dm_conversations" ADD CONSTRAINT "ig_dm_conversations_unread_chk" CHECK ("unread_count" >= 0) NOT VALID;
ALTER TABLE "ig_dm_conversations" ADD CONSTRAINT "ig_dm_conversations_preview_chk" CHECK ("last_message_preview" IS NULL OR char_length("last_message_preview") <= 140) NOT VALID;
ALTER TABLE "ig_dm_conversations" ADD CONSTRAINT "ig_dm_conversations_direction_chk" CHECK ("last_message_direction" IS NULL OR "last_message_direction" IN ('in', 'out')) NOT VALID;
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_direction_chk" CHECK ("direction" IN ('in', 'out')) NOT VALID;
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_origin_chk" CHECK ("origin" IN ('contato', 'equipe', 'automacao', 'instagram')) NOT VALID;
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_kind_chk" CHECK ("kind" IN ('texto', 'resposta_story', 'mencao_story', 'anexo', 'nao_suportada')) NOT VALID;
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_status_chk" CHECK ("status" IN ('recebida', 'enviada', 'falhou', 'nao_confirmada')) NOT VALID;
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_via_chk" CHECK ("via" IN ('webhook', 'poll', 'envio')) NOT VALID;
ALTER TABLE "ig_dm_messages" ADD CONSTRAINT "ig_dm_messages_text_chk" CHECK ("text" IS NULL OR char_length("text") <= 2000) NOT VALID;
