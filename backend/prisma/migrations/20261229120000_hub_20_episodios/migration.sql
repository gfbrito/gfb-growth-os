SET lock_timeout = '3s';

-- HUB.20 (PLANO_HUB 3.3 e 14.1; nomes da emenda §4): livro de episódios e confirmação semanal.
-- Aditiva (docs/MIGRACOES.md, N-1): duas tabelas novas e vazias, sem backfill. Só escreve com HUB_BASELINE_ENABLED=1.
-- Tabela nova: CHECKs e FKs entram validados (nada a varrer); as FKs só pegam trava curta em clients e organizations.
-- Objetos só de SQL (CHECKs) e script de volta: docs/SQL_MANUAL.md, seção HUB.20.

-- CreateTable
CREATE TABLE "hub_episode_ledger" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "ad_account_id" TEXT,
    "object_ref" JSONB,
    "form_category" TEXT,
    "category" TEXT NOT NULL,
    "rule_family" TEXT,
    "severity" TEXT,
    "source" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "started_at_precision" TEXT NOT NULL,
    "discovered_at" TIMESTAMPTZ(3),
    "discovered_via" TEXT,
    "ended_at" TIMESTAMPTZ(3),
    "note" VARCHAR(80),
    "money_band_by_manager" TEXT,
    "b1_net_cents" BIGINT,
    "b2_lb_net_cents" BIGINT,
    "b2_pt_net_cents" BIGINT,
    "b2_ub_net_cents" BIGINT,
    "b3_net_cents" BIGINT,
    "idle_hours" DECIMAL(10,2),
    "idle_expected_net_cents" BIGINT,
    "match_group_id" TEXT,
    "atypical" BOOLEAN NOT NULL DEFAULT false,
    "phase" TEXT NOT NULL,
    "algo_version" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "form_ms" INTEGER,
    "reported_by" TEXT,
    "request_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_episode_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hub_episode_weekly" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "week_start" DATE NOT NULL,
    "answer" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_episode_weekly_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hub_episode_ledger_cliente_idx" ON "hub_episode_ledger"("organization_id", "client_id", "started_at");

-- CreateIndex
CREATE INDEX "hub_episode_ledger_categoria_idx" ON "hub_episode_ledger"("category", "phase");

-- CreateIndex
CREATE INDEX "hub_episode_ledger_grupo_idx" ON "hub_episode_ledger"("match_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "hub_episode_ledger_envio_key" ON "hub_episode_ledger"("organization_id", "reported_by", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "hub_episode_weekly_semana_key" ON "hub_episode_weekly"("organization_id", "user_id", "week_start");

-- AddForeignKey
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_client_org_fkey" FOREIGN KEY ("client_id", "organization_id") REFERENCES "clients"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hub_episode_weekly" ADD CONSTRAINT "hub_episode_weekly_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- CHECKs (só de SQL)
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_form_category_chk" CHECK ("form_category" IN
  ('SALDO_PAGAMENTO', 'CONTA_BLOQUEADA', 'LOCALIZACAO_ERRADA', 'WHATSAPP_TELEFONE_ERRADO', 'PAGINA_LINK_ERRADO',
   'ORCAMENTO_ERRADO', 'ANUNCIO_REPROVADO', 'GASTO_ESTRANHO', 'LOJA_NAO_ATENDE', 'OUTRO'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_category_chk" CHECK ("category" IN
  ('SALDO', 'CARTAO', 'TETO', 'GEO_CONFIG', 'GEO_UF', 'DST_WA', 'DST_PAGINA', 'ORCAMENTO', 'REPROVACAO', 'POS', 'OUTRO'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_severity_chk" CHECK ("severity" IN ('P1', 'P2', 'P3', 'P4'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_source_chk" CHECK ("source" IN
  ('RETRO', 'GESTOR', 'GESTOR_HIST', 'AUDITORIA', 'MUTIRAO', 'HUB_SOMBRA', 'HUB', 'CLIENTE'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_confidence_chk" CHECK ("confidence" IN ('ALTA', 'MEDIA', 'BAIXA'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_precision_chk" CHECK (
  "started_at_precision" IN ('HORA', 'DIA', 'SEMANA', 'DESCONHECIDO')
  AND ("started_at" IS NULL) = ("started_at_precision" = 'DESCONHECIDO'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_via_chk" CHECK ("discovered_via" IN
  ('CLIENTE', 'GERENCIADOR', 'LEAD', 'AVISO_META', 'COLEGA', 'AUDITORIA', 'HUB', 'OUTRO'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_money_band_chk" CHECK ("money_band_by_manager" IN
  ('ATE_50', 'DE_50_A_200', 'DE_200_A_1000', 'ACIMA_DE_1000', 'NAO_SEI'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_phase_chk" CHECK ("phase" IN ('H0', 'H1', 'H2', 'H3P'));
ALTER TABLE "hub_episode_ledger" ADD CONSTRAINT "hub_episode_ledger_valores_chk" CHECK (
  "b1_net_cents" >= 0 AND "b2_lb_net_cents" >= 0 AND "b2_pt_net_cents" >= 0 AND "b2_ub_net_cents" >= 0
  AND "b3_net_cents" >= 0 AND "idle_hours" >= 0 AND "idle_expected_net_cents" >= 0 AND "form_ms" >= 0);

ALTER TABLE "hub_episode_weekly" ADD CONSTRAINT "hub_episode_weekly_answer_chk" CHECK ("answer" IN ('NADA', 'REGISTREI'));
ALTER TABLE "hub_episode_weekly" ADD CONSTRAINT "hub_episode_weekly_segunda_chk" CHECK (EXTRACT(ISODOW FROM "week_start") = 1);
