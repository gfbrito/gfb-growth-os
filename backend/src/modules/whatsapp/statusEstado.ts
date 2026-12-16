/** Partes puras do status de entrega (1.8a-status): sem banco, testáveis sem env. */

export type EstadoEntrega = "SENT" | "DELIVERED" | "READ" | "FAILED";
export type MotivoStatus = "sem_mensagem" | "estado_nao_tratado" | "mensagem_de_entrada";

/** Quanto o status espera a mensagem ser gravada pelo executor (plano 1.8a: 5 min antes de virar órfão). */
export const ESPERA_MENSAGEM_MS = 5 * 60_000;

export const ORDEM: Record<Exclude<EstadoEntrega, "FAILED">, number> = { SENT: 1, DELIVERED: 2, READ: 3 };

/** Status sem mensagem com envio da fila em andamento: o ciclo tenta de novo. Sem dado pessoal na mensagem. */
export class StatusAguardandoMensagem extends Error {
  constructor() {
    super("status aguardando a mensagem");
    this.name = "StatusAguardandoMensagem";
  }
}

const CHAVE_RE = /^status:([\x21-\x7e]{1,512}):([A-Za-z_-]{1,32})$/;

/** `status:<id>:<estado>` vira { id, estado bruto }. O id pode ter ':' (o estado não tem). */
export function lerChaveStatus(dedupeKey: string): { providerMessageId: string; estado: string } | null {
  const m = CHAVE_RE.exec(dedupeKey);
  return m ? { providerMessageId: m[1], estado: m[2] } : null;
}

/**
 * Estado do provedor para o estado de entrega. EvoGo/whatsmeow: Delivered (Type vazio), Read, Played;
 * Evolution: SERVER_ACK, DELIVERY_ACK, READ, PLAYED, ERROR; Meta: sent, delivered, read, failed.
 * read-self, played-self, sender, retry, inactive, pending, deleted... = null (não é da mensagem enviada).
 */
export function estadoDeEntrega(bruto: string): EstadoEntrega | null {
  switch (bruto.toLowerCase().replace(/[-_ ]/g, "")) {
    case "sent":
    case "serverack":
      return "SENT";
    case "delivered":
    case "deliveryack":
      return "DELIVERED";
    case "read":
    case "played":
      return "READ";
    case "failed":
    case "error":
      return "FAILED";
    default:
      return null;
  }
}

