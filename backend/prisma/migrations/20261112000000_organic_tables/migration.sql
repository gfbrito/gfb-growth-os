-- AlterTable
ALTER TABLE "organic_stores" ADD COLUMN     "last_stories_sync_at" TIMESTAMPTZ(3),
ADD COLUMN     "token_checked_at" TIMESTAMPTZ(3),
ADD COLUMN     "token_data_access_expires_at" TIMESTAMPTZ(3),
ADD COLUMN     "token_error" TEXT,
ADD COLUMN     "token_expires_at" TIMESTAMPTZ(3),
ADD COLUMN     "token_is_valid" BOOLEAN,
ADD COLUMN     "token_never_expires" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "token_scopes" JSONB,
ADD COLUMN     "token_type" TEXT;

-- CreateTable
CREATE TABLE "organic_daily_metrics" (
    "client_id" TEXT NOT NULL,
    "ig_user_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "reach" INTEGER,
    "reach_non_follower" INTEGER,
    "views" INTEGER,
    "interactions" INTEGER,
    "engaged_accounts" INTEGER,
    "profile_links_taps" INTEGER,
    "new_followers" INTEGER,
    "lost_followers" INTEGER,
    "followers_count" INTEGER,
    "followers_count_at" TIMESTAMPTZ(3),
    "is_provisional" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organic_daily_metrics_pkey" PRIMARY KEY ("client_id","ig_user_id","date")
);

-- CreateTable
CREATE TABLE "organic_stories" (
    "client_id" TEXT NOT NULL,
    "ig_user_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "media_type" TEXT NOT NULL,
    "posted_at" TIMESTAMPTZ(3) NOT NULL,
    "permalink" TEXT,
    "media_url" TEXT,
    "thumbnail_url" TEXT,
    "views" INTEGER,
    "reach" INTEGER,
    "replies" INTEGER,
    "shares" INTEGER,
    "follows" INTEGER,
    "profile_visits" INTEGER,
    "total_interactions" INTEGER,
    "navigation_total" INTEGER,
    "tap_forward" INTEGER,
    "tap_back" INTEGER,
    "swipe_forward" INTEGER,
    "tap_exit" INTEGER,
    "less_than_5" BOOLEAN NOT NULL DEFAULT false,
    "metrics_final" BOOLEAN NOT NULL DEFAULT false,
    "last_fetched_at" TIMESTAMPTZ(3),
    "extra" JSONB,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organic_stories_pkey" PRIMARY KEY ("client_id","ig_user_id","id")
);

-- CreateTable
CREATE TABLE "organic_comments" (
    "client_id" TEXT NOT NULL,
    "ig_user_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "media_id" TEXT NOT NULL,
    "parent_id" TEXT,
    "text" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "user_id" TEXT,
    "posted_at" TIMESTAMPTZ(3) NOT NULL,
    "like_count" INTEGER NOT NULL DEFAULT 0,
    "from_profile" BOOLEAN NOT NULL DEFAULT false,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "category" TEXT NOT NULL,
    "reply_status" TEXT NOT NULL DEFAULT 'PENDING',
    "answered_at" TIMESTAMPTZ(3),
    "answered_source" TEXT,
    "answered_by" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organic_comments_pkey" PRIMARY KEY ("client_id","ig_user_id","id")
);

-- CreateIndex
CREATE INDEX "organic_stories_client_id_ig_user_id_posted_at_idx" ON "organic_stories"("client_id", "ig_user_id", "posted_at" DESC);

-- CreateIndex
CREATE INDEX "organic_comments_client_id_ig_user_id_reply_status_posted_a_idx" ON "organic_comments"("client_id", "ig_user_id", "reply_status", "posted_at" DESC);

-- CreateIndex
CREATE INDEX "organic_comments_client_id_ig_user_id_media_id_idx" ON "organic_comments"("client_id", "ig_user_id", "media_id");

-- AddForeignKey
ALTER TABLE "organic_daily_metrics" ADD CONSTRAINT "organic_daily_metrics_client_id_ig_user_id_fkey" FOREIGN KEY ("client_id", "ig_user_id") REFERENCES "organic_stores"("client_id", "ig_user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organic_stories" ADD CONSTRAINT "organic_stories_client_id_ig_user_id_fkey" FOREIGN KEY ("client_id", "ig_user_id") REFERENCES "organic_stores"("client_id", "ig_user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organic_comments" ADD CONSTRAINT "organic_comments_client_id_ig_user_id_fkey" FOREIGN KEY ("client_id", "ig_user_id") REFERENCES "organic_stores"("client_id", "ig_user_id") ON DELETE CASCADE ON UPDATE CASCADE;

