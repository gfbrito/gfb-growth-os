/**
 * Porta única do módulo de automações (L901 rodada 4 (c)). Quem está fora do módulo importa daqui.
 * Pendência: a webhook do Instagram ainda importa automations/match.js direto.
 */
import { genId } from "../../services/db.js";
import type { Evento } from "./engine.js";
import { modoValido, type ModoExecucao } from "./efeito.js";
import { gravarEvento, type EstadoGravado, type Sql } from "./executor.js";

export { registrarAntesDoCiclo, runAutomationsOnce, type Contagens, type ResultadoCiclo } from "./executor.js";
export { alvosCobertura, hashGrafo, normalizarGrafo, type AlvosCobertura } from "./hash.js";
export {
  AVISO_DESCADASTRO_NAO_CONFERIDO,
  AVISO_SIMULACAO,
  ativarFluxo,
  publicarVersaoFluxo,
  simularFluxo,
  type CoberturaSimulacao,
  type ErroOperacao,
  type EscopoFluxo,
  type ParamsAtivarFluxo,
  type ParamsPublicarVersao,
  type ParamsSimularFluxo,
  type PassoSimulado,
  type RelatoSimulacao,
  type ResultadoAtivacao,
  type ResultadoPublicacao,
  type ResultadoSimulacaoFluxo,
  type SimulacaoContatoInput,
  type SimulacaoEventoInput,
  type SqlSimulacao,
} from "./fluxoSimulacao.js";

export interface EntradaGatilho {
  clientId: string;
  organizationId: string;
  flowId: string;
  channelAccountId: string;
  channelContactId: string;
  evento: Evento;
  /** Única por fluxo: o mesmo item reprocessado não cria outra execução. */
  triggerKey: string;
  agora: Date;
  /** Só rebaixa o modo do fluxo (`real` em fluxo em_teste continua `sem_envio`). */
  modo?: ModoExecucao;
  /** 4.4: lead do CRM que abriu a execução (gatilho lead criado ou etapa); vai para lead_ref. */
  leadRef?: string | null;
  /** IG.5/b: tipo do gatilho do canal que já casou; vai para o estado e dispensa a palavra do grafo. */
  gatilhoCasado?: "mensagem" | "resposta_story" | "mencao_story" | "link_ref";
}

/**
 * Cria a execução na versão atual do fluxo `no_ar` (modo `real`) ou `em_teste` (modo `sem_envio`),
 * lido no mesmo INSERT. Rascunho, pausado, fluxo de outro cliente, `trigger_key`
 * repetida ou execução já aberta para o contato: não cria. Quem chama marca o item como feito
 * na mesma transação `tx` (L901 rodada 4 (a)).
 */
export async function emitTrigger(tx: Sql, g: EntradaGatilho): Promise<{ criada: boolean; runId?: string }> {
  const pedido = g.modo ?? "real";
  if (!modoValido(pedido)) throw new Error("modo de execução desconhecido");
  const estado: EstadoGravado = {
    evento: gravarEvento(g.evento),
    // IG.6/c: o comentário de origem fica fixo no estado, mesmo que outro evento chegue depois.
    ...(g.evento.tipo === "comentario" ? { comentarioOrigem: g.evento.id } : {}),
    ...(g.gatilhoCasado ? { gatilhoCasado: g.gatilhoCasado } : {}),
  };
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id,
      channel_contact_id, trigger_key, status, state, mode, next_run_at, created_at, updated_at, lead_ref)
    SELECT ${genId("arun")}, f.client_id, f.organization_id, f.id, f.current_version_id, ${g.channelAccountId},
      ${g.channelContactId}, ${g.triggerKey}, 'nova', ${JSON.stringify(estado)}::jsonb,
      CASE WHEN ${pedido} = 'simulacao' THEN 'simulacao'
        WHEN f.status = 'em_teste' OR ${pedido} = 'sem_envio' THEN 'sem_envio' ELSE 'real' END,
      ${g.agora}, ${g.agora}, ${g.agora}, ${g.leadRef ?? null}
    FROM automation_flows f
    WHERE f.id = ${g.flowId} AND f.client_id = ${g.clientId} AND f.organization_id = ${g.organizationId}
      AND EXISTS (SELECT 1 FROM channel_accounts a WHERE a.id = ${g.channelAccountId} AND a.scope <> 'MASTER')
      AND f.status IN ('no_ar', 'em_teste') AND f.current_version_id IS NOT NULL
      AND (f.channel_account_id IS NULL OR f.channel_account_id = ${g.channelAccountId})
    ON CONFLICT DO NOTHING
    RETURNING id`;
  return rows[0] ? { criada: true, runId: rows[0].id } : { criada: false };
}

export { reportStepOutcome } from "./resultado.js";
