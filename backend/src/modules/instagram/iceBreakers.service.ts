/**
 * IG.6/c: grava os ice breakers da conta na Meta (POST /{page-id}/messenger_profile?platform=instagram).
 * Operação de configuração, não passa pela fila: substitui a lista inteira, então repetir é seguro.
 * 1 tentativa HTTP, sem sleep. Log só com ids e contagens (nunca pergunta, @, IGSID ou token).
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { graphWrite } from "../organic/organic.graph.js";
import { getPageToken } from "../traffic/traffic.graph.js";
import { classifyIgSendError, extractIgErrorFields, SEND_TIMEOUT_MS, type Db } from "./instagram.send.js";
import { caminhoIceBreakers, corpoIceBreakers, FALHA_ICE_BREAKERS, type ResultadoIceBreakers } from "./iceBreakers.js";

export interface ConfigurarIceBreakers {
  clientId: string;
  channelAccountId: string;
  perguntas: string[];
  db?: Db;
  fetchFn?: typeof fetch;
  getPageTokenFn?: (clientId: string, pageId: string) => Promise<string>;
  timeoutMs?: number;
}

const falha = (f: (typeof FALHA_ICE_BREAKERS)[keyof typeof FALHA_ICE_BREAKERS]): ResultadoIceBreakers => ({ ok: false, ...f });

export async function configurarIceBreakers(p: ConfigurarIceBreakers): Promise<ResultadoIceBreakers> {
  const db = p.db ?? prisma;
  const [conta] = await db.$queryRaw<Array<{ status: string; page_id: string | null; scope: string }>>`
    SELECT status, page_id, scope FROM channel_accounts
    WHERE id = ${p.channelAccountId} AND client_id = ${p.clientId} AND channel = 'instagram'`;
  if (!conta) return falha(FALHA_ICE_BREAKERS.conta);
  if (conta.status !== "active" || !conta.page_id) return falha(FALHA_ICE_BREAKERS.desconectada);

  const base = { clientId: p.clientId, channelAccountId: p.channelAccountId };
  try {
    const token = await (p.getPageTokenFn ?? ((c: string, pg: string) => getPageToken(c, pg)))(p.clientId, conta.page_id);
    const res = await graphWrite<{ result?: unknown }>("setup", caminhoIceBreakers(conta.page_id), token, corpoIceBreakers(p.perguntas), {
      singleAttempt: true,
      skipGlobalThrottle: true,
      jsonBody: true,
      timeoutMs: p.timeoutMs ?? SEND_TIMEOUT_MS,
      fetchFn: p.fetchFn,
    });
    if (res?.result !== "success") {
      logger.warn({ ...base }, "Instagram: ice breakers sem confirmação da Meta");
      return falha(FALHA_ICE_BREAKERS.ambiguo);
    }
    logger.info({ ...base, perguntas: p.perguntas.length }, "Instagram: ice breakers gravados");
    return { ok: true, perguntas: p.perguntas.length };
  } catch (err) {
    const f = extractIgErrorFields(err);
    const cls = classifyIgSendError(f.code, f.subcode, f.message, f.httpStatus);
    logger.warn({ ...base, acao: cls.acao, code: f.code, httpStatus: f.httpStatus }, "Instagram: falha ao gravar ice breakers");
    switch (cls.acao) {
      case "TOKEN": return falha(FALHA_ICE_BREAKERS.token);
      case "PERMISSAO": return falha(FALHA_ICE_BREAKERS.permissao);
      case "ESPERA": return falha(FALHA_ICE_BREAKERS.espera);
      case "AMBIGUO": return falha(FALHA_ICE_BREAKERS.ambiguo);
      default: return falha(FALHA_ICE_BREAKERS.outro);
    }
  }
}
