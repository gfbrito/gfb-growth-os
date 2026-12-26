SET lock_timeout = '3s';

-- CreateTable
CREATE TABLE "ig_comment_poll_cursors" (
    "channel_account_id" TEXT NOT NULL,
    "desde" TIMESTAMPTZ(3) NOT NULL,
    "cursor_at" TIMESTAMPTZ(3) NOT NULL,
    "contagens" JSONB NOT NULL DEFAULT '{}',
    "pendentes" JSONB NOT NULL DEFAULT '{}',
    "locked_until" TIMESTAMPTZ(3),
    "lock_owner" TEXT,
    "backoff_until" TIMESTAMPTZ(3),
    "falhas" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "atendida_em" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ig_comment_poll_cursors_pkey" PRIMARY KEY ("channel_account_id")
);

-- AddForeignKey
ALTER TABLE "ig_comment_poll_cursors" ADD CONSTRAINT "ig_comment_poll_cursors_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
