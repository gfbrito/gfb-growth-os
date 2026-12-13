import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { loadGateway, type WhatsAppGateway } from "./gateway.js";

/** ok:false = erro ao carregar (passageiro); gateway null = organização sem configuração. */
export type GatewayResult = { ok: true; gateway: WhatsAppGateway | null } | { ok: false };

/** Cache por ciclo: cliente (org, pausa) e gateway por organização. */
export class TickContext {
  private clients = new Map<string, { organizationId: string; paused: boolean } | null>();
  private gateways = new Map<string, WhatsAppGateway | null>();
  constructor(private load: (organizationId: string) => Promise<WhatsAppGateway | null> = loadGateway) {}
  async client(clientId: string) {
    if (!this.clients.has(clientId)) {
      const c = await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true, whatsappSendsPausedAt: true } });
      this.clients.set(clientId, c ? { organizationId: c.organizationId, paused: !!c.whatsappSendsPausedAt } : null);
    }
    return this.clients.get(clientId)!;
  }
  /** Erro de carga não entra no cache: a próxima chamada do ciclo tenta de novo. */
  async gateway(organizationId: string): Promise<GatewayResult> {
    if (this.gateways.has(organizationId)) return { ok: true, gateway: this.gateways.get(organizationId)! };
    try {
      const gateway = await this.load(organizationId);
      this.gateways.set(organizationId, gateway);
      return { ok: true, gateway };
    } catch (err) {
      logger.warn({ organizationId, err: err instanceof Error ? err.message : String(err) }, "Gateway: erro ao carregar");
      return { ok: false };
    }
  }
}
