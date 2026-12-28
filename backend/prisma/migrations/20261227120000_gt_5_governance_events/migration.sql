SET lock_timeout = '3s';

-- GT.5 (05 §4.2.4, GOV-04): governance_events ganha request_id, result e actor_role (anuláveis, sem default, sem
-- backfill); motivo passa a ser condicional por kind; o CHECK de kind só ALARGA, com os kinds da governança
-- (atribuicao, permissao, meta, campanha_status, exportacao, politica, calendario) e o hub_cadastro da HUB.16
-- (emenda 11: uma troca de CHECK só).
-- Compatível com N-1: os escritores atuais gravam os 5 kinds antigos, sempre com motivo não vazio, e não citam as
-- colunas novas; tudo o que o CHECK antigo aceitava o novo também aceita.
-- Troca de CHECK sem varrer a tabela (padrão "Acrescentar e depois limpar", docs/MIGRACOES.md): o novo entra
-- NOT VALID e só depois o antigo sai. ADD/DROP pegam trava curta, limitada pelo lock_timeout.
-- O VALIDATE dos três CHECKs novos fica para a GT.33 (7 dias com o escritor da GT.6 no ar).
-- O gatilho só-inserção (governance_events_no_update_delete e _no_truncate) não muda.
-- segunda-versao: 20261213130000_e_gov_governance_events
-- Volta: docs/SQL_MANUAL.md, seção GT.5. Só enquanto nenhuma linha usar kind novo, motivo nulo ou coluna nova:
-- a tabela é só-inserção, então depois do primeiro evento novo a volta é desligar a chave (GOV_AUDIT_PERSIST_ENABLED).

-- AlterTable
ALTER TABLE "governance_events" ADD COLUMN     "actor_role" TEXT,
ADD COLUMN     "request_id" TEXT,
ADD COLUMN     "result" TEXT,
ALTER COLUMN "motivo" DROP NOT NULL;

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_kind_v2_chk"
    CHECK ("kind" IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao',
                      'atribuicao', 'permissao', 'meta', 'campanha_status', 'exportacao', 'politica', 'calendario',
                      'hub_cadastro')) NOT VALID;

ALTER TABLE "governance_events" DROP CONSTRAINT "governance_events_kind_chk";

-- motivo: obrigatório e não vazio nos 5 kinds antigos (nenhum escritor muda), em atribuicao e em politica;
-- nos demais, nulo ou não vazio (para campanha_status a obrigação é da API, D-08 c).
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_motivo_v2_chk"
    CHECK (
        ("kind" IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao', 'atribuicao', 'politica')
            AND "motivo" IS NOT NULL AND length(btrim("motivo")) > 0)
        OR ("kind" NOT IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao', 'atribuicao', 'politica')
            AND ("motivo" IS NULL OR length(btrim("motivo")) > 0))
    ) NOT VALID;

ALTER TABLE "governance_events" DROP CONSTRAINT "governance_events_motivo_chk";

ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_result_chk"
    CHECK ("result" IS NULL OR "result" IN ('ok', 'falhou', 'negado', 'solicitado')) NOT VALID;
