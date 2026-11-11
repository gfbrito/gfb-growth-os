-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('SUPER_ADMIN', 'OWNER', 'ADMIN', 'GESTOR', 'COLLABORATOR', 'CLIENT');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "avatar_url" TEXT,
    "phone" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "logo_url" TEXT,
    "plan" TEXT NOT NULL DEFAULT 'ENTERPRISE',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "time_tracking_enabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_members" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'GESTOR',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_members" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "is_primary_gestor" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_catalog" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "default_price_cents" BIGINT NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_catalog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clients" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "trade_name" TEXT,
    "slug" TEXT NOT NULL,
    "document_type" TEXT NOT NULL DEFAULT 'CPF',
    "document" TEXT,
    "contact_name" TEXT,
    "contact_role" TEXT,
    "whatsapp" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "address_street" TEXT,
    "address_number" TEXT,
    "address_complement" TEXT,
    "address_neighborhood" TEXT,
    "address_city" TEXT,
    "address_state" TEXT,
    "address_zip" TEXT,
    "segment" TEXT,
    "website" TEXT,
    "instagram_handle" TEXT,
    "business_type" TEXT NOT NULL DEFAULT 'INFOPRODUTOR',
    "status" TEXT NOT NULL DEFAULT 'ONBOARDING',
    "manager_id" TEXT,
    "origin" TEXT,
    "relationship_start_date" TEXT,
    "contract_total_cents" BIGINT NOT NULL DEFAULT 0,
    "billing_type" TEXT NOT NULL DEFAULT 'MENSAL',
    "billing_due_day" INTEGER NOT NULL DEFAULT 10,
    "payment_method" TEXT NOT NULL DEFAULT 'PIX',
    "billing_email" TEXT,
    "billing_notes" TEXT,
    "contract_start_date" TEXT,
    "contract_end_date" TEXT,
    "contract_duration_months" INTEGER,
    "auto_renew" BOOLEAN NOT NULL DEFAULT true,
    "adjustment_index" TEXT,
    "adjustment_date" TEXT,
    "contract_file_url" TEXT,
    "contract_signature_status" TEXT NOT NULL DEFAULT 'RASCUNHO',
    "cancellation_reason" TEXT,
    "ad_budget_cents" BIGINT NOT NULL DEFAULT 0,
    "ad_budget_payer" TEXT NOT NULL DEFAULT 'CLIENTE',
    "meta_token" TEXT,
    "meta_token_valid" BOOLEAN NOT NULL DEFAULT false,
    "meta_business_id" TEXT,
    "meta_page_id" TEXT,
    "meta_page_name" TEXT,
    "meta_ig_account_id" TEXT,
    "selected_ad_account_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "selected_ad_accounts" JSONB NOT NULL DEFAULT '[]',
    "selected_instagram_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "selected_instagram_accounts" JSONB NOT NULL DEFAULT '[]',
    "main_objective" TEXT,
    "monthly_leads_goal" INTEGER,
    "target_cpl_cents" BIGINT,
    "target_roas" DOUBLE PRECISION,
    "monthly_revenue_goal_cents" BIGINT NOT NULL DEFAULT 0,
    "ltv_cents" BIGINT,
    "report_frequency" TEXT NOT NULL DEFAULT 'MENSAL',
    "report_channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "internal_notes" TEXT,
    "services" JSONB NOT NULL DEFAULT '[]',
    "revenue_goal_cents" BIGINT NOT NULL DEFAULT 0,
    "current_revenue_cents" BIGINT NOT NULL DEFAULT 0,
    "today_revenue_cents" BIGINT NOT NULL DEFAULT 0,
    "assigned_gestor_id" TEXT,
    "pixel_key" TEXT,
    "pixel_id" TEXT,
    "conversion_tracking_enabled" BOOLEAN NOT NULL DEFAULT false,
    "simulation_mode" BOOLEAN NOT NULL DEFAULT true,
    "waba_account_id" TEXT,
    "waba_dataset_id" TEXT,
    "stages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" TEXT NOT NULL,
    "client_id" TEXT,
    "title" TEXT NOT NULL,
    "description_markdown" TEXT,
    "status" TEXT NOT NULL DEFAULT 'TODO',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "kind" TEXT,
    "area" TEXT,
    "visibility" TEXT,
    "source" TEXT,
    "source_ref" TEXT,
    "assigned_user_id" TEXT,
    "due_date" TEXT,
    "waiting_reason" TEXT,
    "link" TEXT,
    "checklists" JSONB NOT NULL DEFAULT '[]',
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "time_estimate_minutes" INTEGER,
    "time_spent_minutes" INTEGER,
    "series_id" TEXT,
    "recurrence" JSONB,
    "series_ended_at" TEXT,
    "approved_by_user_id" TEXT,
    "approved_at" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TEXT,
    "updated_at" TEXT,
    "completed_at" TEXT,
    "deleted_at" TEXT,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_comments" (
    "id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "author_name" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "internal" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "task_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_history" (
    "id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "from" JSONB,
    "to" JSONB,
    "author_name" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "task_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_routines" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "templates" JSONB NOT NULL DEFAULT '[]',
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "task_routines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_routine_subscriptions" (
    "client_id" TEXT NOT NULL,
    "routine_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "assigned_user_id" TEXT,
    "series_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "client_routine_subscriptions_pkey" PRIMARY KEY ("client_id","routine_id")
);

-- CreateTable
CREATE TABLE "leads" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "secondary_emails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "phone" TEXT NOT NULL,
    "cpf" TEXT,
    "birth_date" TEXT,
    "address" JSONB,
    "temperature" TEXT NOT NULL DEFAULT 'HOT',
    "stage" TEXT NOT NULL DEFAULT 'LEAD',
    "rfm_points" INTEGER NOT NULL DEFAULT 0,
    "total_spent_cents" BIGINT NOT NULL DEFAULT 0,
    "purchase_count" INTEGER NOT NULL DEFAULT 0,
    "last_seen" TEXT NOT NULL,
    "first_seen" TEXT,
    "attribution_source" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "origin" TEXT,
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "utm_campaign" TEXT,
    "utm_content" TEXT,
    "utm_term" TEXT,
    "whatsapp_opt_out" BOOLEAN,
    "whatsapp_opt_out_at" TEXT,
    "custom_fields" JSONB,
    "origin_type" TEXT,
    "ctwa_clid" TEXT,
    "ad_id" TEXT,
    "ad_title" TEXT,
    "ad_body" TEXT,
    "click_tracking_code" TEXT,
    "fbp" TEXT,
    "fbc" TEXT,
    "current_cycle" INTEGER,
    "created_at" TEXT,
    "updated_at" TEXT,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_identities" (
    "id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "capi_uid" TEXT,
    "fbp" TEXT,
    "fbc" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "source" TEXT NOT NULL DEFAULT 'WEBSITE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "trigger_type" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "delay_minutes" INTEGER NOT NULL DEFAULT 0,
    "template_message" TEXT NOT NULL,
    "sent_count" INTEGER NOT NULL DEFAULT 0,
    "converted_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TEXT,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "lead_id" TEXT,
    "customer_name" TEXT NOT NULL,
    "customer_phone" TEXT NOT NULL,
    "customer_email" TEXT NOT NULL,
    "plan_name" TEXT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "current_period_end" TEXT NOT NULL,
    "auto_renew" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operational_notifications" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "action_url" TEXT,
    "lead_id" TEXT,

    CONSTRAINT "operational_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_settings" (
    "client_id" TEXT NOT NULL,
    "rfm_weights" JSONB NOT NULL,
    "temperature_days" JSONB NOT NULL,
    "webhook_endpoints" JSONB NOT NULL,
    "custom_field_keys" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "crm_settings_pkey" PRIMARY KEY ("client_id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "lead_name" TEXT NOT NULL,
    "lead_email" TEXT NOT NULL,
    "product_name" TEXT NOT NULL,
    "gross_amount_cents" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "is_attributed_to_ads" BOOLEAN NOT NULL DEFAULT false,
    "ad_campaign_name" TEXT,
    "created_at" TEXT NOT NULL,
    "capi_status" TEXT NOT NULL DEFAULT 'PENDING',
    "lead_id" TEXT,
    "platform_order_id" TEXT,
    "net_amount_cents" BIGINT,
    "payment_method" TEXT,
    "capi_idx_matched" TEXT,
    "capi_fb_trace_id" TEXT,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "price_cents" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "sales_count" INTEGER NOT NULL DEFAULT 0,
    "is_subscription" BOOLEAN,
    "renewal_days" INTEGER,
    "renewal_link" TEXT,
    "external_platform" TEXT,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_items" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "customer_phone" TEXT NOT NULL,
    "customer_email" TEXT NOT NULL,
    "product_name" TEXT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "platform" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "recovery_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_instances" (
    "id" TEXT NOT NULL,
    "client_id" TEXT,
    "name" TEXT NOT NULL,
    "instance_key" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
    "warming_score" INTEGER NOT NULL DEFAULT 0,
    "ban_risk_score" INTEGER NOT NULL DEFAULT 0,
    "daily_send_cap" INTEGER NOT NULL DEFAULT 50,
    "sent_today_count" INTEGER NOT NULL DEFAULT 0,
    "proxy" TEXT,
    "last_active" TEXT,

    CONSTRAINT "whatsapp_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warming_logs" (
    "id" TEXT NOT NULL,
    "instance_id" TEXT NOT NULL,
    "target_phone" TEXT NOT NULL,
    "messageType" TEXT NOT NULL DEFAULT 'TEXT',
    "content" TEXT NOT NULL,
    "is_cross_tenant" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warming_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_conversations" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "lead_id" TEXT,
    "phone" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL,
    "chip_key" TEXT NOT NULL,
    "temperature" TEXT NOT NULL DEFAULT 'WARM',
    "stage" TEXT NOT NULL,
    "potential_cents" BIGINT NOT NULL DEFAULT 0,
    "unread_count" INTEGER NOT NULL DEFAULT 0,
    "last_message" TEXT NOT NULL DEFAULT '',
    "last_message_time" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT NOT NULL DEFAULT '',
    "messages" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "chat_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launches" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "logo_url" TEXT,
    "description" TEXT,
    "instance_key" TEXT,
    "member_limit_per_group" INTEGER NOT NULL DEFAULT 1000,
    "auto_create_enabled" BOOLEAN NOT NULL DEFAULT false,
    "auto_create_threshold_percent" INTEGER NOT NULL DEFAULT 90,
    "fill_order" TEXT NOT NULL DEFAULT 'SEQUENTIAL',
    "group_name_pattern" TEXT NOT NULL,
    "group_description" TEXT NOT NULL DEFAULT '',
    "meta_pixel_id" TEXT,
    "gtm_container_id" TEXT,
    "ai_enabled" BOOLEAN NOT NULL DEFAULT false,
    "ai_system_prompt" TEXT,
    "ai_auto_reply" BOOLEAN NOT NULL DEFAULT false,
    "current_members" INTEGER NOT NULL DEFAULT 0,
    "max_members" INTEGER NOT NULL DEFAULT 0,
    "group_count" INTEGER NOT NULL DEFAULT 0,
    "total_leads" INTEGER NOT NULL DEFAULT 0,
    "conversion_rate_pct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT,

    CONSTRAINT "launches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_groups" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "member_count" INTEGER NOT NULL DEFAULT 0,
    "max_members" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVING',
    "invite_url" TEXT NOT NULL,
    "whatsapp_group_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "launch_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_participants" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "crm_lead_id" TEXT,
    "group_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "engagement_score" INTEGER NOT NULL DEFAULT 0,
    "classification" TEXT NOT NULL DEFAULT 'COLD',
    "joined_at" TEXT NOT NULL,
    "left_at" TEXT,

    CONSTRAINT "launch_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_clicks" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "visitor_id" TEXT NOT NULL,
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "utm_campaign" TEXT,
    "assigned_group_id" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "launch_clicks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_creation_queue" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "group_number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "created_at" TEXT NOT NULL,
    "processed_at" TEXT,

    CONSTRAINT "launch_creation_queue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_messages" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "media_url" TEXT,
    "poll_options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "poll_max_answers" INTEGER,
    "scheduled_at" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "target_type" TEXT NOT NULL,
    "selected_group_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mention_all" BOOLEAN,
    "link_preview" BOOLEAN,
    "delay_min_seconds" INTEGER NOT NULL DEFAULT 3,
    "delay_max_seconds" INTEGER NOT NULL DEFAULT 8,
    "deliveries" JSONB NOT NULL DEFAULT '[]',
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT,

    CONSTRAINT "launch_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_scheduled_actions" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "scheduled_at" TEXT NOT NULL,
    "apply_to_future" BOOLEAN NOT NULL DEFAULT false,
    "apply_to_all_groups" BOOLEAN NOT NULL DEFAULT true,
    "selected_group_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "executed_at" TEXT,
    "results" JSONB,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "launch_scheduled_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_inbox_messages" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "participant_phone" TEXT NOT NULL,
    "participant_name" TEXT,
    "origin" TEXT NOT NULL,
    "group_id" TEXT,
    "message_text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "suggested_reply" TEXT,
    "confidence_percent" INTEGER,
    "is_auto_replied" BOOLEAN,
    "reply_text" TEXT,
    "received_at" TEXT NOT NULL,
    "replied_at" TEXT,

    CONSTRAINT "launch_inbox_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_webhooks" (
    "id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "target_url" TEXT NOT NULL,
    "events" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "secret" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "launch_webhooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_webhook_deliveries" (
    "id" TEXT NOT NULL,
    "webhook_id" TEXT NOT NULL,
    "launch_id" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "status" INTEGER NOT NULL,
    "occurred_at" TEXT NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "launch_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversion_rules" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "stage" TEXT NOT NULL,
    "meta_event" TEXT NOT NULL,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowed_sender" TEXT NOT NULL,
    "default_value_cents" BIGINT NOT NULL DEFAULT 0,
    "extract_value_from_message" BOOLEAN NOT NULL DEFAULT false,
    "dashboard_metric" TEXT NOT NULL DEFAULT 'NONE',
    "closes_cycle" BOOLEAN NOT NULL DEFAULT false,
    "requires_confirmation" BOOLEAN NOT NULL DEFAULT false,
    "is_primary_for_stage" BOOLEAN,

    CONSTRAINT "conversion_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversion_audit_logs" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "lead_name" TEXT,
    "rule_id" TEXT,
    "rule_name" TEXT,
    "timestamp" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "amount_cents" BIGINT NOT NULL DEFAULT 0,
    "rail" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "meta_response" JSONB,
    "event_id" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "conversion_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversion_review_queue" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "lead_name" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "rule_name" TEXT NOT NULL,
    "detected_text" TEXT NOT NULL,
    "proposed_event" TEXT NOT NULL,
    "proposed_value_cents" BIGINT NOT NULL DEFAULT 0,
    "confidence_score" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "created_at" TEXT NOT NULL,
    "reviewed_at" TEXT,
    "reviewed_by" TEXT,

    CONSTRAINT "conversion_review_queue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatched_rules" (
    "lead_id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "cycle" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dispatched_rules_pkey" PRIMARY KEY ("lead_id","rule_id","cycle")
);

-- CreateTable
CREATE TABLE "website_click_intents" (
    "key" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_click_intents_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "organic_stores" (
    "client_id" TEXT NOT NULL,
    "ig_user_id" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organic_stores_pkey" PRIMARY KEY ("client_id","ig_user_id")
);

-- CreateTable
CREATE TABLE "media_jobs" (
    "id" TEXT NOT NULL,
    "client_id" TEXT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "title" TEXT NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "duration_seconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "output_video_url" TEXT,
    "transcript_sample" JSONB,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "media_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_pixels" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "pixel_id" TEXT NOT NULL,
    "pixel_key" TEXT NOT NULL,
    "capi_token" TEXT NOT NULL,
    "test_code" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_pixels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events_raw" (
    "id" TEXT NOT NULL,
    "pixel_key" TEXT NOT NULL,
    "event_name" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_source" TEXT NOT NULL DEFAULT 'website',
    "url" TEXT,
    "referrer" TEXT,
    "fbp" TEXT,
    "fbc" TEXT,
    "capi_uid" TEXT,
    "external_id" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "custom_data" JSONB,
    "user_data" JSONB,
    "capi_status" TEXT NOT NULL DEFAULT 'PENDING',
    "capi_response" JSONB,
    "fb_trace_id" TEXT,
    "match_score" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "events_raw_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_intents" (
    "id" TEXT NOT NULL,
    "capi_idx" TEXT NOT NULL,
    "pixel_key" TEXT NOT NULL,
    "fbp" TEXT,
    "fbc" TEXT,
    "external_id" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "landing_url" TEXT,
    "checkout_url" TEXT,
    "lead_phone" TEXT,
    "lead_email" TEXT,
    "is_converted" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "checkout_intents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "speakers" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatar_url" TEXT,
    "voice_embedding" DOUBLE PRECISION[],
    "sample_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "speakers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "speaker_samples" (
    "id" TEXT NOT NULL,
    "speaker_id" TEXT NOT NULL,
    "file_path" TEXT NOT NULL,
    "duration_seconds" DOUBLE PRECISION NOT NULL,
    "sample_embedding" DOUBLE PRECISION[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "speaker_samples_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "organization_members_organization_id_user_id_key" ON "organization_members"("organization_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_members_client_id_user_id_key" ON "client_members"("client_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_catalog_organization_id_name_key" ON "service_catalog"("organization_id", "name");

-- CreateIndex
CREATE INDEX "clients_organization_id_status_idx" ON "clients"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "clients_organization_id_slug_key" ON "clients"("organization_id", "slug");

-- CreateIndex
CREATE INDEX "tasks_client_id_status_idx" ON "tasks"("client_id", "status");

-- CreateIndex
CREATE INDEX "tasks_series_id_idx" ON "tasks"("series_id");

-- CreateIndex
CREATE INDEX "tasks_assigned_user_id_idx" ON "tasks"("assigned_user_id");

-- CreateIndex
CREATE INDEX "task_comments_task_id_idx" ON "task_comments"("task_id");

-- CreateIndex
CREATE INDEX "task_history_task_id_idx" ON "task_history"("task_id");

-- CreateIndex
CREATE INDEX "leads_client_id_email_idx" ON "leads"("client_id", "email");

-- CreateIndex
CREATE INDEX "leads_client_id_phone_idx" ON "leads"("client_id", "phone");

-- CreateIndex
CREATE INDEX "leads_client_id_temperature_idx" ON "leads"("client_id", "temperature");

-- CreateIndex
CREATE INDEX "lead_identities_lead_id_idx" ON "lead_identities"("lead_id");

-- CreateIndex
CREATE INDEX "lead_identities_fbc_idx" ON "lead_identities"("fbc");

-- CreateIndex
CREATE INDEX "automation_rules_client_id_idx" ON "automation_rules"("client_id");

-- CreateIndex
CREATE INDEX "subscriptions_client_id_idx" ON "subscriptions"("client_id");

-- CreateIndex
CREATE INDEX "operational_notifications_client_id_idx" ON "operational_notifications"("client_id");

-- CreateIndex
CREATE INDEX "orders_client_id_created_at_idx" ON "orders"("client_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_client_id_platform_platform_order_id_key" ON "orders"("client_id", "platform", "platform_order_id");

-- CreateIndex
CREATE INDEX "products_client_id_idx" ON "products"("client_id");

-- CreateIndex
CREATE INDEX "recovery_items_client_id_idx" ON "recovery_items"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_instances_instance_key_key" ON "whatsapp_instances"("instance_key");

-- CreateIndex
CREATE INDEX "warming_logs_instance_id_sent_at_idx" ON "warming_logs"("instance_id", "sent_at");

-- CreateIndex
CREATE INDEX "chat_conversations_client_id_idx" ON "chat_conversations"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "launches_slug_key" ON "launches"("slug");

-- CreateIndex
CREATE INDEX "launches_client_id_idx" ON "launches"("client_id");

-- CreateIndex
CREATE INDEX "launch_groups_launch_id_idx" ON "launch_groups"("launch_id");

-- CreateIndex
CREATE INDEX "launch_participants_launch_id_idx" ON "launch_participants"("launch_id");

-- CreateIndex
CREATE INDEX "launch_participants_launch_id_phone_idx" ON "launch_participants"("launch_id", "phone");

-- CreateIndex
CREATE INDEX "launch_clicks_launch_id_idx" ON "launch_clicks"("launch_id");

-- CreateIndex
CREATE INDEX "launch_creation_queue_launch_id_idx" ON "launch_creation_queue"("launch_id");

-- CreateIndex
CREATE INDEX "launch_messages_launch_id_idx" ON "launch_messages"("launch_id");

-- CreateIndex
CREATE INDEX "launch_scheduled_actions_launch_id_idx" ON "launch_scheduled_actions"("launch_id");

-- CreateIndex
CREATE INDEX "launch_inbox_messages_launch_id_idx" ON "launch_inbox_messages"("launch_id");

-- CreateIndex
CREATE INDEX "launch_webhooks_launch_id_idx" ON "launch_webhooks"("launch_id");

-- CreateIndex
CREATE INDEX "launch_webhook_deliveries_webhook_id_idx" ON "launch_webhook_deliveries"("webhook_id");

-- CreateIndex
CREATE INDEX "conversion_rules_client_id_idx" ON "conversion_rules"("client_id");

-- CreateIndex
CREATE INDEX "conversion_audit_logs_client_id_timestamp_idx" ON "conversion_audit_logs"("client_id", "timestamp");

-- CreateIndex
CREATE INDEX "conversion_review_queue_client_id_status_idx" ON "conversion_review_queue"("client_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "client_pixels_pixel_key_key" ON "client_pixels"("pixel_key");

-- CreateIndex
CREATE INDEX "events_raw_event_id_event_name_pixel_key_idx" ON "events_raw"("event_id", "event_name", "pixel_key");

-- CreateIndex
CREATE INDEX "events_raw_capi_status_created_at_idx" ON "events_raw"("capi_status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_intents_capi_idx_key" ON "checkout_intents"("capi_idx");

-- CreateIndex
CREATE INDEX "checkout_intents_fbc_idx" ON "checkout_intents"("fbc");

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_members" ADD CONSTRAINT "client_members_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_members" ADD CONSTRAINT "client_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_catalog" ADD CONSTRAINT "service_catalog_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_identities" ADD CONSTRAINT "lead_identities_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warming_logs" ADD CONSTRAINT "warming_logs_instance_id_fkey" FOREIGN KEY ("instance_id") REFERENCES "whatsapp_instances"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_pixels" ADD CONSTRAINT "client_pixels_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events_raw" ADD CONSTRAINT "events_raw_pixel_key_fkey" FOREIGN KEY ("pixel_key") REFERENCES "client_pixels"("pixel_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "speaker_samples" ADD CONSTRAINT "speaker_samples_speaker_id_fkey" FOREIGN KEY ("speaker_id") REFERENCES "speakers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
