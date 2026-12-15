import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { loadGateway, type WhatsAppGateway } from "./gateway.js";
import { lerChipConta, type ChipConta } from "./chipGateway.js";

/** ok:false = erro ao carregar (passageiro); gateway null = organização sem configuração. */
export type GatewayResult = { ok: true; gateway: WhatsAppGateway | null } | { ok: false };
/** ok:false = erro ao ler o chip; chip null = instance_key sem chip. */
export type ChipResult = { ok: true; chip: ChipConta | null } | { ok: false };

/** Cache por ciclo: cliente (org, pausa), gateway por organização e chip por instance_key. */
export class TickContext {
  private clients = new Map<string, { organizationId: string; paused: boolean } | null>();
  private gateways = new Map<string, WhatsAppGateway | null>();
  private chips = new Map<string, ChipConta | null>();
  constructor(
    private load: (organizationId: string) => Promise<WhatsAppGateway | null> = loadGateway,
    private loadChip: (instanceKey: string) => Promise<ChipConta | null> = (k) => lerChipConta(prisma, k),
  ) {}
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
  /** Mesma regra do gateway: erro de leitura não entra no cache. */
  async chip(instanceKey: string): Promise<ChipResult> {
    if (this.chips.has(instanceKey)) return { ok: true, chip: this.chips.get(instanceKey)! };
    try {
      const chip = await this.loadChip(instanceKey);
      this.chips.set(instanceKey, chip);
      return { ok: true, chip };
    } catch (err) {
      logger.warn({ instanceKey, err: err instanceof Error ? err.message : String(err) }, "Chip: erro ao ler organização e provedor");
      return { ok: false };
    }
  }
}
