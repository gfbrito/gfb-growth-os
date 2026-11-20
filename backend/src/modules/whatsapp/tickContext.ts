import { prisma } from "../../services/db.js";
import { loadGateway, type WhatsAppGateway } from "./gateway.js";

/** Cache por ciclo: cliente (org, pausa) e gateway por organização. */
export class TickContext {
  private clients = new Map<string, { organizationId: string; paused: boolean } | null>();
  private gateways = new Map<string, WhatsAppGateway | null>();
  async client(clientId: string) {
    if (!this.clients.has(clientId)) {
      const c = await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true, whatsappSendsPausedAt: true } });
      this.clients.set(clientId, c ? { organizationId: c.organizationId, paused: !!c.whatsappSendsPausedAt } : null);
    }
    return this.clients.get(clientId)!;
  }
  async gateway(organizationId: string) {
    if (!this.gateways.has(organizationId)) this.gateways.set(organizationId, await loadGateway(organizationId).catch(() => null));
    return this.gateways.get(organizationId)!;
  }
}

