/**
 * 4.7: paradas por compra, por mudança de etapa e por resposta do lead (D29) no WhatsApp.
 * Chave AUTOMATION_STOPS_ENABLED ("1" liga). Ausente: nada é lido nem parado, tudo como antes.
 * - Comprou: algum lead da execução está na etapa VENDA. Para toda execução aberta do lead, em
 *   qualquer conta do cliente, salvo o fluxo cujo gatilho foi a própria mudança para VENDA (pós-venda).
 * - Mudou de etapa: o lead mudou de etapa depois que a execução nasceu, por uma pessoa (mudança
 *   do próprio motor, autor "sistema", não conta) e sem ser o evento que abriu a execução.
 * - A pessoa respondeu (D29, confirmada): mensagem recebida depois que a execução nasceu para de vez,
 *   salvo a mensagem que chegou com a execução num passo que espera resposta (botões ou pedir dado):
 *   essa fica gravada como isenta (`state.paradaIsentaAte`) e não para depois, quando o fluxo anda.
 * Parar = status `parada` com o motivo, passos abertos `cancelado` e linhas da fila do WhatsApp
 * que ainda não foram ao provedor `CANCELED`, na mesma transação. Sem import de db.js: recebe a transação.
 * Envio (serialização com a parada, ambas sob a trava da execução, relógio do banco):
 *   - o despachante, com a linha em SENDING, chama `liberarEnvioAutomacao` imediatamente antes do
 *     gateway: trava a execução, confere a parada e, numa UPDATE condicional que exige o aluguel ainda
 *     valendo pelo relógio do banco, marca a linha ("em voo") e renova o aluguel por ALUGUEL_EM_VOO_S;
 *     aluguel já vencido: não marca e nada sai (a linha volta pela fila);
 *   - a parada, com a execução travada, não faz commit enquanto houver linha em voo (marcada e com
 *     aluguel valendo pelo relógio do banco): fica adiada e para depois que o resultado do envio voltar.
 *   Janela que resta (não dá para fechar sem segurar a trava durante o HTTP): o processo do despachante
 *   ficar congelado mais que ALUGUEL_EM_VOO_S (2 min) entre o commit da marca e o início da chamada ao
 *   gateway (código sem espera de banco entre um e outro). Aí a marca vence, a parada pode sair e o envio
 *   atrasado ainda começar. Não há espera de rede ou banco nesse trecho, só o montar do texto.
 * Log: só ids e contagens.
 */
import { normalizePhoneDigits, phoneVariants } from "../../utils/phone.js";
import { AUTOR_SISTEMA } from "./chave.js";
import { devolverVagasFluxo } from "./tetoDiario.js";
import type { Db } from "./executor.js";
import { guardaDesligada } from "./leadDono.js";

export const paradasOn = () => process.env.AUTOMATION_STOPS_ENABLED === "1";

export const MOTIVO_PARADA_47 = {
  comprou: "comprou",
  etapa: "mudou de etapa",
  respondeu: "a pessoa respondeu",
} as const;
export type MotivoParada47 = (typeof MOTIVO_PARADA_47)[keyof typeof MOTIVO_PARADA_47];

export const ETAPA_COMPRA = "VENDA";
/** Nós em que a mensagem da pessoa é a entrada do passo, não motivo de parada (adendo, "Paradas"). */
export const NOS_QUE_ESPERAM_RESPOSTA = ["botoes", "pedir_dado"] as const;

export interface FatosParada {
  /** Algum lead da execução está em VENDA. */
  comprou: boolean;
  /** A execução nasceu da mudança para VENDA (fluxo de pós-venda). */
  gatilhoVenda: boolean;
  /** Mudança de etapa feita por pessoa depois do nascimento da execução. */
  mudouEtapa: boolean;
  /** Mensagem da pessoa depois do nascimento da execução. */
  respondeu: boolean;
  /** Tipo do nó em que a execução está. */
  noAtualTipo: string | null;
}

/** Lógica pura. Ordem: compra, etapa, resposta. null = segue. */
export function decidirParada(f: FatosParada): MotivoParada47 | null {
  if (f.comprou && !f.gatilhoVenda) return MOTIVO_PARADA_47.comprou;
  if (f.mudouEtapa) return MOTIVO_PARADA_47.etapa;
  if (f.respondeu && !(NOS_QUE_ESPERAM_RESPOSTA as readonly string[]).includes(f.noAtualTipo ?? "")) return MOTIVO_PARADA_47.respondeu;
  return null;
}

/** Mínimo de dígitos (DDD + número) para achar lead pelo telefone; menos que isso é ambíguo. */
export const MIN_DIGITOS_FONE = 10;

/**
 * Só dígitos, sem zero na frente: as formas do telefone do contato que casam com `ads_leads.phone`.
 * Telefone com menos de 10 dígitos não casa com nada.
 */
export function digitosDoContato(externalId: string): string[] {
  if (externalId.replace(/\D/g, "").replace(/^0+/, "").length < MIN_DIGITOS_FONE) return [];
  const out = new Set<string>();
  for (const v of phoneVariants(externalId)) {
    const d = v.replace(/\D/g, "").replace(/^0+/, "");
    if (d.length >= MIN_DIGITOS_FONE) out.add(d);
  }
  return [...out];
}

/**
 * Formas internacionais (com o DDI) do telefone do contato. Lead gravado com DDI explícito ("+" ou "00")
 * só casa com uma destas: "+62 8765-4321" (Indonésia) não casa com o brasileiro 55 62 8765-4321.
 */
export function digitosInternacionaisDoContato(externalId: string): string[] {
  const todos = digitosDoContato(externalId);
  if (todos.length === 0) return [];
  const full = (normalizePhoneDigits(externalId) ?? externalId.replace(/\D/g, "")).replace(/^0+/, "");
  if (!full.startsWith("55")) return todos.filter((d) => d === full);
  return todos.filter((d) => d.startsWith("55") && d.length >= 12);
}

export interface SqlParada {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

type RunParada = {
  id: string;
  client_id: string;
  created_at: Date;
  lead_ref: string | null;
  contato_lead: string | null;
  trigger_key: string | null;
  external_id: string;
  canal: string;
  no_tipo: string | null;
  ultima_entrada: Date | null;
  isenta_ate: Date | null;
};

/** Fatos mais o que a parada precisa gravar. */
export interface FatosLidos extends FatosParada {
  /** Última mensagem recebida da pessoa (a que fica isenta num nó que espera resposta). */
  ultimaEntrada: Date | null;
}

/**
 * Leads do cliente ligados à execução: `lead_ref` da execução e o do contato; sem nenhum, o lead com o mesmo
 * telefone, só se houver exatamente um. Sempre filtrado por `client_id`. Usado pela 4.7 e pela 4.9 (etapa e origem).
 */
export async function acharLeadsDoContato(
  tx: SqlParada,
  q: { clientId: string; leadRef: string | null; contatoLead: string | null; externalId: string },
): Promise<Array<{ id: string; stage: string; origin: string | null }>> {
  const r = { client_id: q.clientId, lead_ref: q.leadRef, contato_lead: q.contatoLead, external_id: q.externalId };
  const ids = [...new Set([r.lead_ref, r.contato_lead].filter((x): x is string => !!x))];
  let leads: Array<{ id: string; stage: string; origin: string | null }>;
  if (ids.length > 0) {
    leads = await tx.$queryRaw<Array<{ id: string; stage: string; origin: string | null }>>`
      SELECT l.id, l.stage, CASE WHEN l.is_organic THEN 'ORGANIC' ELSE 'ADS' END AS origin FROM ads_leads l
      WHERE l.client_id = ${r.client_id} AND l.erased_at IS NULL AND l.id = ANY(${ids}::text[])
        AND (${guardaDesligada()} OR l.routing_state = 'OWNED')`;
  } else {
    const digitos = digitosDoContato(r.external_id);
    const internacionais = digitosInternacionaisDoContato(r.external_id);
    // Expressão igual à do índice proposto na 4.7-e (ads_leads_client_phone_digits_idx).
    // Lead com DDI explícito ("+" ou "00") só casa com a forma internacional do contato.
    const achados = digitos.length === 0 ? [] : await tx.$queryRaw<Array<{ id: string; stage: string; origin: string | null }>>`
      SELECT l.id, l.stage, CASE WHEN l.is_organic THEN 'ORGANIC' ELSE 'ADS' END AS origin FROM ads_leads l
      WHERE l.client_id = ${r.client_id} AND l.erased_at IS NULL AND l.phone IS NOT NULL
        AND ltrim(regexp_replace(l.phone, '[^0-9]', '', 'g'), '0') = ANY(${digitos}::text[])
        AND (NOT (btrim(l.phone) LIKE '+%' OR btrim(l.phone) LIKE '00%')
          OR ltrim(regexp_replace(l.phone, '[^0-9]', '', 'g'), '0') = ANY(${internacionais}::text[]))
        AND (${guardaDesligada()} OR l.routing_state = 'OWNED')
      LIMIT 2`;
    leads = achados.length === 1 ? achados : [];
  }
  return leads;
}

/**
 * Lê os fatos da execução aberta `runId` do cliente `clientId`. null = não é do WhatsApp ou não está aberta.
 * O lead da execução: `lead_ref` da execução e o do contato; sem nenhum, o lead do cliente com o mesmo
 * telefone, só se houver exatamente um (telefone compartilhado ou incompleto não acha ninguém).
 */
export async function lerFatosParada(tx: SqlParada, runId: string, clientId: string): Promise<FatosLidos | null> {
  const [r] = await tx.$queryRaw<RunParada[]>`
    SELECT r.id, r.client_id, r.created_at, r.lead_ref, ct.lead_ref AS contato_lead, r.trigger_key, ct.external_id,
      a.channel AS canal,
      (SELECT n->>'tipo' FROM automation_flow_versions v, jsonb_array_elements(v.graph->'nos') n
        WHERE v.id = r.flow_version_id AND v.client_id = r.client_id
          AND n->>'id' = coalesce(r.current_node_id, r.state->'exec'->>'noAtual') LIMIT 1) AS no_tipo,
      GREATEST(ct.last_inbound_at, (SELECT max(cc.last_inbound_at) FROM chat_conversations cc
        WHERE cc.client_id = r.client_id AND cc.number_id = a.id AND cc.contact_key = ct.external_id)) AS ultima_entrada,
      CASE WHEN jsonb_typeof(r.state->'paradaIsentaAte') = 'string' THEN (r.state->>'paradaIsentaAte')::timestamptz END AS isenta_ate
    FROM automation_runs r
    JOIN channel_contacts ct ON ct.id = r.channel_contact_id AND ct.client_id = r.client_id AND ct.channel_account_id = r.channel_account_id
    JOIN channel_accounts a ON a.id = r.channel_account_id AND a.client_id = r.client_id AND a.organization_id = r.organization_id
    WHERE r.id = ${runId} AND r.client_id = ${clientId} AND r.status IN ('nova', 'esperando', 'aguardando')`;
  if (!r || r.canal !== "whatsapp") return null;

  const leads = await acharLeadsDoContato(tx, { clientId: r.client_id, leadRef: r.lead_ref, contatoLead: r.contato_lead, externalId: r.external_id });
  const leadIds = leads.map((l) => l.id);

  let gatilhoVenda = false;
  let mudouEtapa = false;
  if (leadIds.length > 0) {
    // Gatilho de etapa grava `etapa:<id do evento>`: compara pela chave primária.
    const eventoGatilho = r.trigger_key?.startsWith("etapa:") ? r.trigger_key.slice("etapa:".length) : null;
    const [e] = await tx.$queryRaw<Array<{ venda: boolean; mudou: boolean }>>`
      SELECT
        EXISTS (SELECT 1 FROM ads_lead_stage_events e WHERE e.id = ${eventoGatilho} AND e.client_id = ${r.client_id}
          AND e.to_stage = ${ETAPA_COMPRA}) AS venda,
        EXISTS (SELECT 1 FROM ads_lead_stage_events e WHERE e.client_id = ${r.client_id}
          AND e.lead_id = ANY(${leadIds}::text[]) AND e.created_at > ${r.created_at}
          AND e.user_id IS DISTINCT FROM ${AUTOR_SISTEMA} AND e.id IS DISTINCT FROM ${eventoGatilho}) AS mudou`;
    gatilhoVenda = !!e?.venda;
    mudouEtapa = !!e?.mudou;
  }
  // Só conta mensagem posterior ao início e à última já isenta (resposta de botões ou pedir dado).
  const corte = Math.max(r.created_at.getTime(), r.isenta_ate?.getTime() ?? 0);
  return {
    comprou: leads.some((l) => l.stage === ETAPA_COMPRA),
    gatilhoVenda,
    mudouEtapa,
    respondeu: !!r.ultima_entrada && r.ultima_entrada.getTime() > corte,
    noAtualTipo: r.no_tipo,
    ultimaEntrada: r.ultima_entrada,
  };
}

export interface ContagemParada {
  execucoes: number;
  passos: number;
  fila: number;
}

/** Marca da linha em SENDING liberada para o gateway ("em voo" enquanto o aluguel vale); o claim e o resultado apagam. */
export const MARCA_ENVIO_47 = "enviando ao provedor";

/** Aluguel dado à linha liberada para o gateway (relógio do banco); maior que o tempo máximo do gateway (30 s). */
export const ALUGUEL_EM_VOO_S = 120;

/** Linha da execução em voo: marcada para o gateway e com o aluguel valendo (relógio do banco). Chamar com a execução travada. */
export async function envioEmVoo(tx: SqlParada, runId: string, clientId: string): Promise<boolean> {
  const [v] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT o.id FROM automation_run_steps s
    JOIN whatsapp_outbox o ON o.source_type = 'AUTOMATION' AND o.source_id = s.idempotency_key AND o.client_id = s.client_id
    WHERE s.run_id = ${runId} AND s.client_id = ${clientId}
      AND o.status = 'SENDING' AND o.status_reason = ${MARCA_ENVIO_47} AND o.next_attempt_at > clock_timestamp()
    LIMIT 1`;
  return !!v;
}

/**
 * Para a execução aberta: status `parada` com o motivo, passos abertos cancelados e linhas da fila do
 * WhatsApp que não saíram canceladas (PENDING, RETRY e SENDING fora de voo). Quem chama confere antes
 * (`conferirParada`) que não há envio em voo; a linha em voo, por garantia, não é mexida aqui.
 */
export async function pararExecucao(tx: SqlParada, runId: string, clientId: string, motivo: string, agora: Date): Promise<ContagemParada> {
  const [c] = await tx.$queryRaw<Array<ContagemParada & { canceladas: string[] }>>`
    WITH run AS (
      UPDATE automation_runs SET status = 'parada', reason = ${motivo}, next_run_at = NULL,
        finished_at = COALESCE(finished_at, ${agora}), locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
      WHERE id = ${runId} AND client_id = ${clientId} AND status IN ('nova', 'esperando', 'aguardando')
      RETURNING id
    ), passos AS (
      UPDATE automation_run_steps s SET state = 'cancelado', updated_at = ${agora}
      FROM run WHERE s.run_id = run.id AND s.client_id = ${clientId} AND s.state IN ('pendente', 'aguardando')
      RETURNING s.idempotency_key
    ), fila AS (
      UPDATE whatsapp_outbox o SET status = 'CANCELED', status_reason = ${motivo}
      FROM passos WHERE o.source_type = 'AUTOMATION' AND o.source_id = passos.idempotency_key
        AND o.client_id = ${clientId}
        AND o.status IN ('PENDING', 'RETRY', 'SENDING')
        AND NOT (o.status = 'SENDING' AND o.status_reason IS NOT DISTINCT FROM ${MARCA_ENVIO_47} AND o.next_attempt_at > clock_timestamp())
      RETURNING o.id, o.source_id
    )
    SELECT (SELECT count(*) FROM run)::int AS execucoes, (SELECT count(*) FROM passos)::int AS passos,
      (SELECT count(*) FROM fila)::int AS fila, (SELECT coalesce(array_agg(source_id), '{}') FROM fila) AS canceladas`;
  // 4.8 (chave ligada): linha cancelada antes de sair devolve a vaga do dia do fluxo.
  await devolverVagasFluxo(tx, c?.canceladas ?? [], agora);
  return { execucoes: c?.execucoes ?? 0, passos: c?.passos ?? 0, fila: c?.fila ?? 0 };
}

export interface ConferenciaParada {
  /** null = segue. */
  motivo: MotivoParada47 | null;
  /** ISO da mensagem que ficou isenta agora (já gravada em `state.paradaIsentaAte`); quem regrava o state soma. */
  isentaAte: string | null;
  /** Havia motivo, mas um envio está em voo: a parada fica para a próxima conferência. */
  adiada?: MotivoParada47;
}

/**
 * Confere e para numa chamada só. A execução tem de estar travada por quem chama.
 * Mensagem nova num nó que espera resposta não para e fica gravada como isenta: vale para aquela
 * mensagem, não para o tipo do nó em que a execução estiver depois.
 */
export async function conferirParada(tx: SqlParada, runId: string, clientId: string, agora: Date): Promise<ConferenciaParada> {
  const fatos = await lerFatosParada(tx, runId, clientId);
  if (!fatos) return { motivo: null, isentaAte: null };
  const motivo = decidirParada(fatos);
  if (motivo) {
    // Envio em voo: parar agora deixaria a chamada ao gateway acontecer depois do commit da parada.
    if (await envioEmVoo(tx, runId, clientId)) return { motivo: null, isentaAte: null, adiada: motivo };
    await pararExecucao(tx, runId, clientId, motivo, agora);
    return { motivo, isentaAte: null };
  }
  if (fatos.respondeu && fatos.ultimaEntrada) {
    const isentaAte = fatos.ultimaEntrada.toISOString();
    await tx.$queryRaw`
      UPDATE automation_runs SET state = jsonb_set(COALESCE(state, '{}'::jsonb), '{paradaIsentaAte}', to_jsonb(${isentaAte}::text))
      WHERE id = ${runId} AND client_id = ${clientId} RETURNING id`;
    return { motivo: null, isentaAte };
  }
  return { motivo: null, isentaAte: null };
}

export interface LinhaAutomacao {
  id: string;
  clientId: string;
  sourceId: string;
  /** Tentativa do claim (attempts já somado). */
  attempts: number;
}

export interface DbTransacao {
  $transaction<T>(fn: (tx: SqlParada) => Promise<T>): Promise<T>;
}

export type Liberacao =
  | { ok: true; /** Aluguel renovado (gravado na linha): o resultado do envio grava com ele. */ aluguel: Date }
  | { ok: false; motivo: "parada" | "aluguel" };

/**
 * Despachante, linha AUTOMATION já em SENDING, imediatamente antes do gateway (só com a chave). Trava a
 * execução (a mesma trava da parada), confere a parada e marca a linha numa UPDATE condicional que exige
 * status, tentativa e aluguel ainda valendo (relógio do banco), renovando o aluguel.
 * Parada antes: a linha já está CANCELED (ou é cancelada aqui, execução já parada) e nada sai.
 * Aluguel vencido (despachante atrasado): não marca; nada sai e a linha volta pela fila.
 * Parada depois: vê a linha em voo e fica adiada até o resultado do envio; não faz commit antes dele.
 */
export async function liberarEnvioAutomacao(db: DbTransacao, linha: LinhaAutomacao, agora: Date): Promise<Liberacao> {
  return db.$transaction(async (tx) => {
    const [r] = await tx.$queryRaw<Array<{ id: string; client_id: string; status: string; reason: string | null }>>`
      SELECT r.id, r.client_id, r.status, r.reason FROM automation_run_steps s
      JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
      WHERE s.idempotency_key = ${linha.sourceId} AND s.client_id = ${linha.clientId}
      LIMIT 1 FOR UPDATE OF r`;
    // 1.10b-2: execução 'cancelada' (descadastro, descadastroFila.ts) também não envia.
    if (r?.status === "parada" || r?.status === "cancelada") {
      const canceladas = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE whatsapp_outbox SET status = 'CANCELED', status_reason = ${r.reason ?? (r.status === "cancelada" ? "execução cancelada" : "execução parada")}
        WHERE id = ${linha.id} AND client_id = ${linha.clientId} AND status = 'SENDING' AND attempts = ${linha.attempts} RETURNING id`;
      // 4.8 (chave ligada): a linha só é cancelada aqui quando a parada a deixou de fora; a vaga volta agora.
      if (canceladas.length) await devolverVagasFluxo(tx, [linha.sourceId], agora);
      return { ok: false, motivo: "parada" } as const;
    }
    if (r && (await conferirParada(tx, r.id, r.client_id, agora)).motivo) return { ok: false, motivo: "parada" } as const;
    const [m] = await tx.$queryRaw<Array<{ aluguel: Date }>>`
      UPDATE whatsapp_outbox SET status_reason = ${MARCA_ENVIO_47},
        next_attempt_at = clock_timestamp() + make_interval(secs => ${ALUGUEL_EM_VOO_S})
      WHERE id = ${linha.id} AND client_id = ${linha.clientId} AND status = 'SENDING' AND attempts = ${linha.attempts}
        AND next_attempt_at > clock_timestamp()
      RETURNING next_attempt_at AS aluguel`;
    if (m) return { ok: true, aluguel: m.aluguel } as const;
    const [l] = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM whatsapp_outbox WHERE id = ${linha.id} AND client_id = ${linha.clientId}`;
    return { ok: false, motivo: l?.status === "CANCELED" ? "parada" : "aluguel" } as const;
  });
}

export const LOTE_PARADAS = 200;

/** Cursor da varredura (por processo): (updated_at, id) da última execução examinada; null = do começo. */
let cursorParadas: { em: Date; id: string } | null = null;
/** Só teste. */
export const reiniciarCursorParadas = () => {
  cursorParadas = null;
};

/**
 * Varredura das execuções abertas do WhatsApp que não estão para rodar um passo agora: `aguardando`
 * (mensagem na fila; o motor não as aluga) e `esperando` (resposta da pessoa, sem data, ou espera com
 * data futura): a compra, a etapa ou a resposta que chega nesse intervalo é vista aqui.
 * Cada execução na sua transação curta, travada com SKIP LOCKED; sem rede. O lote anda por cursor
 * (updated_at, id) e volta ao começo quando acaba: toda execução é examinada a cada volta.
 */
export async function varrerParadas(db: Db, agora: Date, lote = LOTE_PARADAS): Promise<Record<MotivoParada47, number>> {
  const n: Record<MotivoParada47, number> = { comprou: 0, "mudou de etapa": 0, "a pessoa respondeu": 0 };
  if (!paradasOn()) return n;
  const c = cursorParadas;
  const runs = c
    ? await db.$queryRaw<Array<{ id: string; client_id: string; updated_at: Date }>>`
      SELECT r.id, r.client_id, r.updated_at FROM automation_runs r
      JOIN channel_accounts a ON a.id = r.channel_account_id AND a.client_id = r.client_id
      WHERE r.status IN ('aguardando', 'esperando') AND a.channel = 'whatsapp' AND (r.updated_at, r.id) > (${c.em}, ${c.id})
      ORDER BY r.updated_at, r.id
      LIMIT ${lote}`
    : await db.$queryRaw<Array<{ id: string; client_id: string; updated_at: Date }>>`
      SELECT r.id, r.client_id, r.updated_at FROM automation_runs r
      JOIN channel_accounts a ON a.id = r.channel_account_id AND a.client_id = r.client_id
      WHERE r.status IN ('aguardando', 'esperando') AND a.channel = 'whatsapp'
      ORDER BY r.updated_at, r.id
      LIMIT ${lote}`;
  const ultima = runs[runs.length - 1];
  cursorParadas = runs.length < lote || !ultima ? null : { em: ultima.updated_at, id: ultima.id };
  for (const run of runs) {
    const motivo = await db.$transaction(async (tx) => {
      const [t] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM automation_runs WHERE id = ${run.id} AND client_id = ${run.client_id} AND status IN ('aguardando', 'esperando')
        FOR UPDATE SKIP LOCKED`;
      if (!t) return null;
      return (await conferirParada(tx, run.id, run.client_id, agora)).motivo;
    });
    if (motivo) n[motivo]++;
  }
  return n;
}
