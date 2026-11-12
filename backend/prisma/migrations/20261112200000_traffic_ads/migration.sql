-- Tráfego pago (Meta Ads): tabelas ads_* + módulo 'traffic' no default de client_members.modules.
-- Aditivo: vínculos existentes não mudam (só o DEFAULT da coluna).

-- AlterTable
ALTER TABLE "client_members" ALTER COLUMN "modules" SET DEFAULT ARRAY['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'whatsapp', 'media']::TEXT[];

-- CreateTable
CREATE TABLE "ads_accounts" (
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "name" TEXT,
    "currency" TEXT,
    "timezone_name" TEXT,
    "account_status" INTEGER,
    "disable_reason" INTEGER,
    "spend_cap" DECIMAL(14,2),
    "amount_spent" DECIMAL(14,2),
    "business_id" TEXT,
    "sync_state" JSONB NOT NULL DEFAULT '{}',
    "last_full_sync_at" TIMESTAMPTZ(3),
    "last_structure_sync_at" TIMESTAMPTZ(3),
    "last_insights_sync_at" TIMESTAMPTZ(3),
    "last_leads_sync_at" TIMESTAMPTZ(3),
    "backfilled_from" DATE,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_accounts_pkey" PRIMARY KEY ("client_id","ad_account_id")
);

-- CreateTable
CREATE TABLE "ads_campaigns" (
    "client_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT,
    "effective_status" TEXT,
    "configured_status" TEXT,
    "objective" TEXT,
    "daily_budget" DECIMAL(14,2),
    "lifetime_budget" DECIMAL(14,2),
    "bid_strategy" TEXT,
    "issues_info" JSONB,
    "start_time" TIMESTAMPTZ(3),
    "stop_time" TIMESTAMPTZ(3),
    "created_time" TIMESTAMPTZ(3),
    "updated_time" TIMESTAMPTZ(3),
    "raw" JSONB,
    "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_campaigns_pkey" PRIMARY KEY ("client_id","id")
);

-- CreateTable
CREATE TABLE "ads_adsets" (
    "client_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT,
    "effective_status" TEXT,
    "configured_status" TEXT,
    "optimization_goal" TEXT,
    "billing_event" TEXT,
    "promoted_object" JSONB,
    "daily_budget" DECIMAL(14,2),
    "lifetime_budget" DECIMAL(14,2),
    "bid_strategy" TEXT,
    "learning_stage" TEXT,
    "issues_info" JSONB,
    "start_time" TIMESTAMPTZ(3),
    "end_time" TIMESTAMPTZ(3),
    "created_time" TIMESTAMPTZ(3),
    "updated_time" TIMESTAMPTZ(3),
    "raw" JSONB,
    "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_adsets_pkey" PRIMARY KEY ("client_id","id")
);

-- CreateTable
CREATE TABLE "ads_ads" (
    "client_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "adset_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT,
    "effective_status" TEXT,
    "configured_status" TEXT,
    "creative_id" TEXT,
    "creative_key" TEXT,
    "review_feedback" JSONB,
    "issues_info" JSONB,
    "created_time" TIMESTAMPTZ(3),
    "updated_time" TIMESTAMPTZ(3),
    "raw" JSONB,
    "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_ads_pkey" PRIMARY KEY ("client_id","id")
);

-- CreateTable
CREATE TABLE "ads_creatives" (
    "client_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "title" TEXT,
    "body" TEXT,
    "cta_type" TEXT,
    "link_url" TEXT,
    "object_type" TEXT,
    "video_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "image_hashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_dynamic" BOOLEAN NOT NULL DEFAULT false,
    "asset_count" INTEGER NOT NULL DEFAULT 1,
    "thumbnail_url" TEXT,
    "page_id" TEXT,
    "unique_key" TEXT,
    "raw" JSONB,
    "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_creatives_pkey" PRIMARY KEY ("client_id","id")
);

-- CreateTable
CREATE TABLE "ads_creative_unique" (
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "media_id" TEXT,
    "duration_s" DOUBLE PRECISION,
    "thumb_path" TEXT,
    "thumb_source_url" TEXT,
    "title" TEXT,
    "body" TEXT,
    "cta" TEXT,
    "is_dynamic" BOOLEAN NOT NULL DEFAULT false,
    "asset_count" INTEGER NOT NULL DEFAULT 1,
    "first_seen" TIMESTAMPTZ(3),
    "last_seen" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_creative_unique_pkey" PRIMARY KEY ("client_id","ad_account_id","key")
);

-- CreateTable
CREATE TABLE "ads_insights_daily" (
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "adset_id" TEXT NOT NULL,
    "ad_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "spend" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "reach" INTEGER NOT NULL DEFAULT 0,
    "frequency" DOUBLE PRECISION,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "inline_link_clicks" INTEGER NOT NULL DEFAULT 0,
    "leads" INTEGER NOT NULL DEFAULT 0,
    "leads_form" INTEGER NOT NULL DEFAULT 0,
    "leads_site" INTEGER NOT NULL DEFAULT 0,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "purchases" INTEGER NOT NULL DEFAULT 0,
    "purchase_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "registrations" INTEGER NOT NULL DEFAULT 0,
    "landing_page_views" INTEGER NOT NULL DEFAULT 0,
    "video_3s" INTEGER NOT NULL DEFAULT 0,
    "thruplays" INTEGER NOT NULL DEFAULT 0,
    "video_p25" INTEGER NOT NULL DEFAULT 0,
    "video_p50" INTEGER NOT NULL DEFAULT 0,
    "video_p75" INTEGER NOT NULL DEFAULT 0,
    "video_p100" INTEGER NOT NULL DEFAULT 0,
    "video_plays" INTEGER NOT NULL DEFAULT 0,
    "actions" JSONB,
    "action_values" JSONB,
    "synced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_insights_daily_pkey" PRIMARY KEY ("client_id","ad_id","date")
);

-- CreateTable
CREATE TABLE "ads_insight_cache" (
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "cache_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ads_insight_cache_pkey" PRIMARY KEY ("client_id","ad_account_id","cache_key")
);

-- CreateTable
CREATE TABLE "ads_lead_forms" (
    "client_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "page_id" TEXT NOT NULL,
    "page_name" TEXT,
    "name" TEXT,
    "status" TEXT,
    "leads_count" INTEGER,
    "last_fetched_at" TIMESTAMPTZ(3),

    CONSTRAINT "ads_lead_forms_pkey" PRIMARY KEY ("client_id","id")
);

-- CreateTable
CREATE TABLE "ads_leads" (
    "client_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "ad_account_id" TEXT,
    "form_id" TEXT NOT NULL,
    "page_id" TEXT,
    "created_time" TIMESTAMPTZ(3) NOT NULL,
    "ad_id" TEXT,
    "adset_id" TEXT,
    "campaign_id" TEXT,
    "ad_name" TEXT,
    "adset_name" TEXT,
    "campaign_name" TEXT,
    "is_organic" BOOLEAN NOT NULL DEFAULT false,
    "platform" TEXT,
    "field_data" JSONB NOT NULL DEFAULT '[]',
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "synced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_leads_pkey" PRIMARY KEY ("client_id","id")
);

-- CreateTable
CREATE TABLE "ads_markers" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "text" TEXT NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_markers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ads_sync_log" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL,
    "rows" INTEGER,
    "message" TEXT,
    "api_usage" JSONB,

    CONSTRAINT "ads_sync_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ads_campaigns_client_id_ad_account_id_idx" ON "ads_campaigns"("client_id", "ad_account_id");

-- CreateIndex
CREATE INDEX "ads_adsets_client_id_ad_account_id_idx" ON "ads_adsets"("client_id", "ad_account_id");

-- CreateIndex
CREATE INDEX "ads_adsets_client_id_campaign_id_idx" ON "ads_adsets"("client_id", "campaign_id");

-- CreateIndex
CREATE INDEX "ads_ads_client_id_ad_account_id_idx" ON "ads_ads"("client_id", "ad_account_id");

-- CreateIndex
CREATE INDEX "ads_ads_client_id_adset_id_idx" ON "ads_ads"("client_id", "adset_id");

-- CreateIndex
CREATE INDEX "ads_ads_client_id_ad_account_id_creative_key_idx" ON "ads_ads"("client_id", "ad_account_id", "creative_key");

-- CreateIndex
CREATE INDEX "ads_creatives_client_id_ad_account_id_idx" ON "ads_creatives"("client_id", "ad_account_id");

-- CreateIndex
CREATE INDEX "ads_insights_daily_client_id_ad_account_id_date_idx" ON "ads_insights_daily"("client_id", "ad_account_id", "date");

-- CreateIndex
CREATE INDEX "ads_insights_daily_client_id_campaign_id_date_idx" ON "ads_insights_daily"("client_id", "campaign_id", "date");

-- CreateIndex
CREATE INDEX "ads_insights_daily_client_id_adset_id_date_idx" ON "ads_insights_daily"("client_id", "adset_id", "date");

-- CreateIndex
CREATE INDEX "ads_lead_forms_client_id_page_id_idx" ON "ads_lead_forms"("client_id", "page_id");

-- CreateIndex
CREATE INDEX "ads_leads_client_id_created_time_idx" ON "ads_leads"("client_id", "created_time" DESC);

-- CreateIndex
CREATE INDEX "ads_leads_client_id_ad_account_id_created_time_idx" ON "ads_leads"("client_id", "ad_account_id", "created_time" DESC);

-- CreateIndex
CREATE INDEX "ads_leads_client_id_form_id_idx" ON "ads_leads"("client_id", "form_id");

-- CreateIndex
CREATE INDEX "ads_markers_client_id_ad_account_id_date_idx" ON "ads_markers"("client_id", "ad_account_id", "date");

-- CreateIndex
CREATE INDEX "ads_sync_log_client_id_ad_account_id_job_started_at_idx" ON "ads_sync_log"("client_id", "ad_account_id", "job", "started_at" DESC);

