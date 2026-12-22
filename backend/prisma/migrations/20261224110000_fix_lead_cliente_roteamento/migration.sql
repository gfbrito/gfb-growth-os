SET lock_timeout = '3s';

-- FIX-lead-cliente: propriedade persistente do lead de formulário por linha, pendência de quarentena sem dado pessoal
-- e a foto do vínculo de cada cliente para a reavaliação. Aditiva (docs/MIGRACOES.md, N-1): colunas nulas sem
-- default em ads_leads (só catálogo, sem reescrever a tabela), duas tabelas novas vazias. Nenhuma linha antiga é
-- preenchida aqui: o estado das linhas existentes é o backfill separado (backend/scripts/backfill-fix-lead-cliente.mjs),
-- que só roda com o ok do dono. Até lá a linha antiga fica sem estado e o código novo a retém (nunca libera sem prova).
-- O código anterior (N-1) não lê nem grava nada daqui.
--
-- Índices: cada CREATE INDEX CONCURRENTLY em pasta própria (20261224110100 a 20261224111200).
-- Volta: docs/SQL_MANUAL.md, seção "FIX-lead-cliente: roteamento do lead e volta".

ALTER TABLE "ads_leads" ADD COLUMN "routing_state" TEXT,
ADD COLUMN "routing_owner_client_id" TEXT,
ADD COLUMN "routing_reason" TEXT,
ADD COLUMN "routing_checked_at" TIMESTAMPTZ(3),
ADD COLUMN "routing_dirty_at" TIMESTAMPTZ(3),
ADD COLUMN "routing_released_at" TIMESTAMPTZ(3),
-- Versão da prova (rodada 4): sobe a cada escrita de estado e a cada retirada da prova; a reavaliação só grava se a
-- versão ainda for a que leu (compare-and-set). Default constante: só catálogo (PG 11+), sem reescrever a tabela.
ADD COLUMN "routing_version" BIGINT NOT NULL DEFAULT 0,
-- Época global com que a decisão gravada foi calculada (busca, webhook, replay); ver lead_routing_epoch.
ADD COLUMN "routing_epoch" BIGINT;

-- Só os três estados (nulo = ainda sem prova). NOT VALID até o código que grava estar no ar há 7 dias.
ALTER TABLE "ads_leads" ADD CONSTRAINT "ads_leads_routing_state_chk"
  CHECK ("routing_state" IS NULL OR "routing_state" IN ('OWNED', 'BLOCKED_OTHER_OWNER', 'QUARANTINED')) NOT VALID;

CREATE TABLE "ads_lead_quarantine" (
    "leadgen_id" TEXT NOT NULL,
    "form_id" TEXT,
    "page_id" TEXT,
    "ad_id" TEXT,
    "adset_id" TEXT,
    "campaign_id" TEXT,
    "reason" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'aberta',
    "origin" TEXT NOT NULL,
    "candidate_client_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "seen_by_client_id" TEXT,
    "owner_client_id" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),

    CONSTRAINT "ads_lead_quarantine_pkey" PRIMARY KEY ("leadgen_id")
);

-- Tabela nova e vazia: os CHECKs entram validados.
ALTER TABLE "ads_lead_quarantine" ADD CONSTRAINT "ads_lead_quarantine_state_chk"
  CHECK ("state" IN ('aberta', 'resolvida', 'entregue', 'descartada'));
ALTER TABLE "ads_lead_quarantine" ADD CONSTRAINT "ads_lead_quarantine_origin_chk"
  CHECK ("origin" IN ('busca', 'webhook', 'reavaliacao'));
-- Dono só em resolvida/entregue (aberta não tem dono provado).
ALTER TABLE "ads_lead_quarantine" ADD CONSTRAINT "ads_lead_quarantine_dono_chk"
  CHECK (("state" IN ('resolvida', 'entregue')) = ("owner_client_id" IS NOT NULL) OR "state" = 'descartada');

CREATE TABLE "lead_routing_links" (
    "client_id" TEXT NOT NULL,
    "accounts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "live" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_routing_links_pkey" PRIMARY KEY ("client_id")
);

-- Época global do roteamento (rodada 4): toda mudança que pode alterar o dono de algum lead sobe o valor, na mesma
-- transação em que retira a prova das linhas afetadas. Quem grava uma decisão nova trava a linha (FOR SHARE) e confere
-- que a época ainda é a lida antes de calcular; se mudou, grava sem prova (retida) ou não grava (replay).
CREATE TABLE "lead_routing_epoch" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "value" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "lead_routing_epoch_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "lead_routing_epoch" ADD CONSTRAINT "lead_routing_epoch_um_chk" CHECK ("id" = 1);
INSERT INTO "lead_routing_epoch" ("id", "value") VALUES (1, 0);

-- Tabelas novas e vazias: índice comum, sem CONCURRENTLY.
CREATE INDEX "ads_lead_quarantine_state_next_at_idx" ON "ads_lead_quarantine"("state", "next_at");
CREATE INDEX "ads_lead_quarantine_form_id_idx" ON "ads_lead_quarantine"("form_id");
