SET lock_timeout = '3s';

-- HUB.7: chamadas à Graph API da Meta somadas por minuto (META_CALL_STAT_ENABLED).
-- Tabela nova e vazia; compatível com N-1 (docs/MIGRACOES.md).
-- Volta manual: docs/SQL_MANUAL.md, seção HUB.7.

-- CreateTable
CREATE TABLE "meta_call_stat" (
    "minute" TIMESTAMPTZ(0) NOT NULL,
    "process" TEXT NOT NULL,
    "lane" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "calls" INTEGER NOT NULL,
    "errors" INTEGER NOT NULL,
    "throttled" INTEGER NOT NULL,
    "p50_ms" INTEGER NOT NULL,
    "p95_ms" INTEGER NOT NULL,
    "max_ms" INTEGER NOT NULL,
    "usage_pct" JSONB,
    "window_s" INTEGER NOT NULL DEFAULT 60,

    CONSTRAINT "meta_call_stat_pkey" PRIMARY KEY ("minute","process","lane","endpoint")
);
