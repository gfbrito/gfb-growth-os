/**
 * Guarda automática (2.5), em lotes pequenos, no mesmo ciclo diário da limpeza (dataRetention.ts).
 *
 * DECISAO PROVISÓRIA D17 (conservadora, apaga o mínimo; docs/POLITICA_GUARDA.md):
 * - Texto das conversas fica enquanto o cliente existir. A guarda apaga só as conversas cujo cliente
 *   não existe mais (client_id sem linha em clients), com as notas e as mensagens delas.
 * - Mídia recebida (INBOUND, 90 dias, 2.5-m): ramo de mídia abaixo, pela função única de
 *   media/inboundMedia.expira.ts (fonte da verdade da regra e do contador). UPLOAD nunca entra.
 * - Mídia das conversas (90 dias): nada a apagar. O sistema não grava mídia de conversa (ChatMessage
 *   não tem coluna de mídia e a entrada grava texto vazio). A mídia da biblioteca (media_assets) não é
 *   da D17 e já tem limpeza própria (media.cleanup.ts, inclusive de cliente que não existe mais).
 * - Lead sem movimento: nada é apagado até o dono responder a D17 ampliada.
 *
 * Isolamento: cada lote trata um cliente só, e todo DELETE filtra client_id e volta a conferir que o
 * cliente não existe. Ordem das FKs: notas, mensagens e, por fim, a conversa (só se ficou vazia).
 * Trava: pg_try_advisory_xact_lock por lote; ocupada, o ciclo para (outra instância está rodando).
 * Freio (DECISAO PROVISÓRIA, revisão da 2.5): no modo apagar, o ciclo aborta (erro, que vira beatFail e
 * log) se a tabela clients estiver vazia (banco restaurado pela metade, conexão no banco errado) ou se
 * houver mais de GUARDA_MAX_ORFAOS clientes sumidos com conversa. E só sai conversa sem mensagem há
 * GUARDA_DIAS_SEM_MENSAGEM dias ou mais (last_message_at, updated_at e as próprias mensagens).
 * Notas: a FK de chat_conversation_notes para clients é RESTRICT, então nota de cliente sumido não
 * deveria existir; o DELETE das notas fica como defesa (e para a FK da nota com a conversa).
 * Sem import de banco, env ou logger: o teste sem banco usa um falso; o ciclo fica em dataRetention.ts.
 */

import { apagarMidiaRecebidaVencida } from "../media/inboundMedia.expira.js";

export const GUARDA_NOME = "guarda-automatica";
/** Linhas por DELETE (conversas escolhidas por lote e mensagens apagadas por lote). */
export const GUARDA_LOTE = 500;
/** Teto de lotes por ciclo; o resto fica para o dia seguinte. */
export const GUARDA_MAX_LOTES = 20;
/** Quantos ids de cliente vão ao log, no máximo. */
export const GUARDA_LOG_IDS = 50;
/** Mais clientes sumidos que isto aborta o ciclo de apagar. */
export const GUARDA_MAX_ORFAOS = 5;
/** Conversa com mensagem mais nova que isto não sai. */
export const GUARDA_DIAS_SEM_MENSAGEM = 30;
const DIA_MS = 86400_000;
const TRAVA = "guarda-automatica";

/** O freio parou o ciclo; a mensagem leva só contagens. */
export class GuardaAbortada extends Error {
  constructor(motivo: string) {
    super(`guarda automática abortada: ${motivo}`);
    this.name = "GuardaAbortada";
  }
}

export type ModoGuarda = "desligada" | "simular" | "apagar";

/** GUARDA_AUTOMATICA_ENABLED: "1" apaga, "simular" só conta; qualquer outro valor (ou vazio) desliga. */
export function modoGuarda(valor: string | undefined): ModoGuarda {
  if (valor === "1") return "apagar";
  if (valor === "simular") return "simular";
  return "desligada";
}

type Raw = (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
export interface GuardaTx {
  $queryRaw: Raw;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}
/** O pedaço do Prisma que a guarda usa (o teste passa um falso). */
export interface GuardaDb extends GuardaTx {
  $transaction<T>(fn: (tx: GuardaTx) => Promise<T>): Promise<T>;
}

export interface GuardaOpts {
  modo: ModoGuarda;
  db: GuardaDb;
  lote?: number;
  maxLotes?: number;
  agora?: Date;
  /** Só para teste: roda dentro do lote, depois de escolher as conversas e antes dos DELETE. */
  /** 2.5-m: apaga o arquivo da mídia recebida (caminho relativo). Sem ele o ramo de mídia não roda. */
  apagarArquivo?: (storagePath: string) => Promise<void>;
  antesDoDelete?: (clientId: string) => Promise<void>;
}

/** Só ids e contagens: nada de texto, telefone ou nome. */
export interface GuardaStats {
  modo: ModoGuarda;
  lotes: number;
  conversas: number;
  mensagens: number;
  notas: number;
  /** Clientes sumidos com conversa, de qualquer idade (o freio olha este número). */
  clientesOrfaos: number;
  /** Ids dos clientes (até GUARDA_LOG_IDS). */
  clientes: string[];
  /** true quando a lista de ids foi cortada em GUARDA_LOG_IDS. */
  listaCortada: boolean;
  /** 2.5-m: mídia recebida velha: linhas (simular: só contadas), arquivos apagados e falhas de arquivo. */
  midiaLinhas: number;
  midiaArquivos: number;
  midiaFalhas: number;
  /** true quando outra instância segurava a trava e o ciclo parou. */
  travado: boolean;
  /** true quando o teto de lotes parou o ciclo com trabalho sobrando. */
  noTeto: boolean;
}

const n = (v: unknown) => Number(v ?? 0);

async function contarOrfaos(db: GuardaTx): Promise<number> {
  const r = (await db.$queryRaw`
    SELECT COUNT(DISTINCT c.client_id)::int AS n FROM chat_conversations c
     WHERE NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = c.client_id)`) as Array<{ n: unknown }>;
  return n(r[0]?.n);
}

export async function runGuardaOnce(opts: GuardaOpts): Promise<GuardaStats> {
  const stats: GuardaStats = {
    modo: opts.modo, lotes: 0, conversas: 0, mensagens: 0, notas: 0, clientesOrfaos: 0, midiaLinhas: 0, midiaArquivos: 0, midiaFalhas: 0, clientes: [], listaCortada: false, travado: false, noTeto: false,
  };
  if (opts.modo === "desligada") return stats;
  const lote = opts.lote ?? GUARDA_LOTE;
  const maxLotes = opts.maxLotes ?? GUARDA_MAX_LOTES;
  const corte = new Date((opts.agora ?? new Date()).getTime() - GUARDA_DIAS_SEM_MENSAGEM * DIA_MS);
  stats.clientesOrfaos = await contarOrfaos(opts.db);

  const midia = async () => {
    if (!opts.apagarArquivo) return;
    const m = await apagarMidiaRecebidaVencida(opts.db as never, opts.agora ?? new Date(), opts.apagarArquivo, { modo: opts.modo === "simular" ? "simular" : "apagar", ignorarChaveFila: true });
    stats.midiaLinhas = m.linhas; stats.midiaArquivos = m.arquivos; stats.midiaFalhas = m.falhas;
  };

  if (opts.modo === "simular") {
    // Totais sem LIMIT; o LIMIT fica só na lista de ids. Conta o que o modo apagar tiraria (30 dias).
    const tot = (await opts.db.$queryRaw`
      WITH alvo AS (
        SELECT c.id, c.client_id FROM chat_conversations c
         WHERE NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = c.client_id)
           AND (c.last_message_at IS NULL OR c.last_message_at < ${corte})
           AND (c.updated_at IS NULL OR c.updated_at < ${corte})
           AND NOT EXISTS (SELECT 1 FROM chat_messages m2 WHERE m2.conversation_id = c.id AND (m2.created_at >= ${corte} OR m2.message_at >= ${corte})))
      SELECT (SELECT COUNT(*)::int FROM alvo) AS conversas,
             (SELECT COUNT(*)::int FROM chat_messages m JOIN alvo a ON a.id = m.conversation_id
               WHERE m.client_id IS NULL OR m.client_id = a.client_id) AS mensagens,
             (SELECT COUNT(*)::int FROM chat_conversation_notes x JOIN alvo a ON a.id = x.conversation_id) AS notas`) as Array<Record<string, unknown>>;
    stats.conversas = n(tot[0]?.conversas);
    stats.mensagens = n(tot[0]?.mensagens);
    stats.notas = n(tot[0]?.notas);
    const lista = (await opts.db.$queryRaw`
      SELECT DISTINCT c.client_id FROM chat_conversations c
       WHERE NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = c.client_id)
       ORDER BY c.client_id
       LIMIT ${GUARDA_LOG_IDS + 1}`) as Array<{ client_id: string }>;
    stats.listaCortada = lista.length > GUARDA_LOG_IDS;
    stats.clientes = lista.slice(0, GUARDA_LOG_IDS).map((l) => l.client_id);
    await midia();
    return stats;
  }

  // Freio: banco sem clientes ou sumidos demais param tudo antes de qualquer DELETE.
  const cli = (await opts.db.$queryRaw`SELECT COUNT(*)::int AS n FROM clients`) as Array<{ n: unknown }>;
  if (n(cli[0]?.n) === 0) throw new GuardaAbortada("tabela clients vazia");
  if (stats.clientesOrfaos > GUARDA_MAX_ORFAOS) {
    throw new GuardaAbortada(`${stats.clientesOrfaos} clientes sumidos com conversa (máximo ${GUARDA_MAX_ORFAOS})`);
  }

  const vistos = new Set<string>();
  /** Cliente cujo lote não tirou nada (conversa recente ou mensagem de outro cliente): não volta no ciclo. */
  const pulados: string[] = [];
  let fim = false;
  while (stats.lotes < maxLotes) {
    const r = await opts.db.$transaction(async (tx) => {
      const trava = (await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtextextended(${TRAVA}, 0)) AS ok`) as Array<{ ok: boolean }>;
      if (!trava[0]?.ok) return null;
      const alvo = (await tx.$queryRaw`
        SELECT c.client_id FROM chat_conversations c
         WHERE NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = c.client_id)
           AND c.client_id <> ALL(${pulados}::text[])
         ORDER BY c.client_id LIMIT 1`) as Array<{ client_id: string }>;
      const clientId = alvo[0]?.client_id;
      if (!clientId) return { clientId: null, conversas: 0, mensagens: 0, notas: 0 };
      const conv = (await tx.$queryRaw`
        SELECT c.id FROM chat_conversations c
         WHERE c.client_id = ${clientId}
           AND NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = ${clientId})
           AND (c.last_message_at IS NULL OR c.last_message_at < ${corte})
           AND (c.updated_at IS NULL OR c.updated_at < ${corte})
           AND NOT EXISTS (SELECT 1 FROM chat_messages m2 WHERE m2.conversation_id = c.id AND (m2.created_at >= ${corte} OR m2.message_at >= ${corte}))
         ORDER BY c.id LIMIT ${lote}`) as Array<{ id: string }>;
      const ids = conv.map((c) => c.id);
      if (opts.antesDoDelete) await opts.antesDoDelete(clientId);
      // Cada DELETE reconfere que o cliente não existe: cliente criado entre o SELECT e aqui não perde nada.
      const notas = await tx.$executeRaw`
        DELETE FROM chat_conversation_notes
         WHERE client_id = ${clientId} AND conversation_id = ANY(${ids}::text[])
           AND NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = ${clientId})`;
      const mensagens = await tx.$executeRaw`
        DELETE FROM chat_messages WHERE id IN (
          SELECT m.id FROM chat_messages m
           WHERE m.conversation_id = ANY(${ids}::text[]) AND (m.client_id IS NULL OR m.client_id = ${clientId})
             AND m.created_at < ${corte}
             AND NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = ${clientId})
           LIMIT ${lote})`;
      const conversas = await tx.$executeRaw`
        DELETE FROM chat_conversations c
         WHERE c.id = ANY(${ids}::text[]) AND c.client_id = ${clientId}
           AND NOT EXISTS (SELECT 1 FROM clients k WHERE k.id = ${clientId})
           AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM chat_conversation_notes x WHERE x.conversation_id = c.id)`;
      return { clientId, conversas, mensagens, notas };
    });
    if (r === null) {
      stats.travado = true;
      break;
    }
    if (r.clientId === null) { fim = true; break; }
    stats.lotes++;
    stats.conversas += r.conversas;
    stats.mensagens += r.mensagens;
    stats.notas += r.notas;
    if (!vistos.has(r.clientId)) {
      vistos.add(r.clientId);
      if (stats.clientes.length < GUARDA_LOG_IDS) stats.clientes.push(r.clientId);
      else stats.listaCortada = true;
    }
    if (r.conversas + r.mensagens + r.notas === 0) pulados.push(r.clientId);
  }
  if (!stats.travado && !fim && stats.lotes >= maxLotes) stats.noTeto = true;
  if (!stats.travado) await midia();
  return stats;
}
