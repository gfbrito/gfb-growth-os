/**
 * 3.5: push "mensagem recebida" ao responsável da conversa (2.1a, chat_conversations.assigned_user_id).
 *
 * Chamado por whatsapp/entradaMensagem.ts (1.9/1) depois do commit da mensagem nova, sem await: a gravação
 * nunca espera o push nem cai por ele. Tudo atrás de PUSH_MENSAGEM_RECEBIDA_ENABLED=1 (desligada por padrão).
 *
 * - Destinatário: só o responsável da conversa. Sem responsável: ninguém (DECISAO PROVISÓRIA conservadora
 *   enquanto a D38 não é respondida: toda a equipe do cliente ou um grupo de plantão).
 * - Isolamento e preferências: notifyEvent("mensagem_recebida", onlyUserIds [responsável]) confere usuário
 *   ativo, membro da organização do cliente, papel, módulo whatsapp no cliente (restritos) e as preferências
 *   (evento desligado ou lista de clientes sem este cliente = não recebe). Conversa relida pelo id e pelo
 *   cliente: conversa de outro cliente não gera push.
 * - Conteúdo: sem texto da mensagem, sem telefone e sem nome do contato (D17: nada do contato no push, que
 *   aparece na tela bloqueada). Só o nome do cliente. Sem emoji nem travessão.
 * - Limite: no máximo 1 push por conversa e usuário a cada JANELA_MS (push_dedupe); tag por conversa, então
 *   o aparelho troca a notificação anterior em vez de empilhar. Validade curta (TTL_S).
 * - Pendente da 3.5: suprimir quando o usuário está com o SSE ativo e a aba visível (o servidor não sabe se
 *   a aba está visível; fica para o service worker ou para a presença da Fase 3).
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { notifyEvent, pushDisabled, type NotifyEventInput, type NotifyEventResult } from "./push.service.js";
import { pushUrls, type PushPayload } from "./push.validation.js";

export const pushMensagemLigada = () => process.env.PUSH_MENSAGEM_RECEBIDA_ENABLED === "1";

/** Janela do agrupamento por conversa (DECISAO PROVISÓRIA). */
export const JANELA_MS = 10 * 60_000;
/** Validade no serviço de push: 1 h (plano: 1 a 4 h, INFERÊNCIA). */
export const TTL_S = 3600;

export const TEXTO_PUSH = {
  titulo: "Nova mensagem no WhatsApp",
  corpo: (cliente: string) => `Cliente: ${cliente}. Toque para abrir a conversa.`,
  corpoSemCliente: "Toque para abrir a conversa.",
} as const;

export interface ConversaPush {
  conversationId: string;
  clientId: string;
  organizationId: string;
}

export interface InfoConversa {
  assignedUserId: string | null;
  clientName: string | null;
}

export function mensagemPushPayload(c: ConversaPush, clientName: string | null): PushPayload {
  const nome = clientName?.trim();
  return {
    title: TEXTO_PUSH.titulo,
    body: nome ? TEXTO_PUSH.corpo(nome) : TEXTO_PUSH.corpoSemCliente,
    url: pushUrls.conversation(c.clientId, c.conversationId),
    tag: `conversa-${c.conversationId}`,
  };
}

/** Quem recebe: o responsável; sem ele, ninguém (D38 provisória). */
export function destinatarios(info: InfoConversa): string[] {
  return info.assignedUserId ? [info.assignedUserId] : [];
}

export interface MensagemPushDeps {
  /** Responsável e nome do cliente, só se a conversa for deste cliente. null = conversa sumiu ou de outro cliente. */
  conversa(conversationId: string, clientId: string): Promise<InfoConversa | null>;
  notify(inp: NotifyEventInput): Promise<NotifyEventResult>;
}

export async function lerConversa(conversationId: string, clientId: string): Promise<InfoConversa | null> {
  const [r] = await prisma.$queryRaw<Array<{ assigned_user_id: string | null; nome: string | null }>>`
    SELECT cv.assigned_user_id, COALESCE(NULLIF(cl.trade_name, ''), cl.name) AS nome
    FROM chat_conversations cv JOIN clients cl ON cl.id = cv.client_id
    WHERE cv.id = ${conversationId} AND cv.client_id = ${clientId}`;
  return r ? { assignedUserId: r.assigned_user_id, clientName: r.nome } : null;
}

const depsPadrao: MensagemPushDeps = {
  conversa: lerConversa,
  notify: (inp) => notifyEvent("mensagem_recebida", inp),
};

export type ResultadoPushMensagem = "desligado" | "sem_conversa" | "sem_responsavel" | NotifyEventResult;

/** Manda (ou não) o push da mensagem recebida. Nunca lança. */
export async function pushMensagemRecebida(c: ConversaPush, d: MensagemPushDeps = depsPadrao): Promise<ResultadoPushMensagem> {
  try {
    if (!pushMensagemLigada() || pushDisabled()) return "desligado";
    const info = await d.conversa(c.conversationId, c.clientId);
    if (!info) return "sem_conversa";
    const para = destinatarios(info);
    if (!para.length) {
      logger.info({ conversationId: c.conversationId, clientId: c.clientId, motivo: "sem_responsavel" }, "Web Push: mensagem sem destinatário");
      return "sem_responsavel";
    }
    return await d.notify({
      organizationId: c.organizationId,
      clientId: c.clientId,
      onlyUserIds: para,
      payload: mensagemPushPayload(c, info.clientName),
      opts: { ttl: TTL_S, urgency: "high" },
      dedupe: { key: `mensagem_recebida:${c.conversationId}:${para[0]}`, windowMs: JANELA_MS },
    });
  } catch (err) {
    logger.error({ conversationId: c.conversationId, err: (err as Error)?.message }, "Web Push: falha no push da mensagem");
    return "desligado";
  }
}

const pendentes = new Set<Promise<unknown>>();

/** Só para testes: espera os pushes disparados sem await (em vez de dormir um tempo fixo). */
export async function aguardarPushesPendentes(): Promise<void> {
  while (pendentes.size) await Promise.allSettled([...pendentes]);
}

/** Dispara sem esperar (depois do commit). Nunca lança nem rejeita. */
export function dispararPushMensagem(c: ConversaPush, d?: MensagemPushDeps): void {
  if (!pushMensagemLigada()) return;
  const p = pushMensagemRecebida(c, d).catch(() => undefined);
  pendentes.add(p);
  void p.finally(() => pendentes.delete(p));
}
