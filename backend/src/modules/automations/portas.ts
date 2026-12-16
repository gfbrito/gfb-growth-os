/**
 * Registro das portas do motor (4.4), sem import nenhum além de tipo: o boot registra sem puxar
 * banco nem config/env.ts (registry.test carrega boot/modules.ts sem variáveis de ambiente).
 */
import type { Sql } from "./executor.js";

/**
 * Portas dos passos que gravam fora do motor (4.4). O motor não importa whatsapp, traffic nem
 * tasks (imports.test): quem implementa registra no boot (boot/automationPorts.ts). Cada porta
 * recebe a transação do passo e só grava; sem rede. Porta não registrada: o passo lança e a
 * execução tenta de novo e depois para (nada sai pela metade).
 */
export interface PortasEfeito {
  /** Linha na whatsapp_outbox com source_type AUTOMATION e source_id = stepKey. true = a linha existe. */
  enfileirarWhatsApp(tx: Sql, p: { clientId: string; organizationId: string; channelAccountId: string; channelContactId: string; sourceId: string; texto: string; agora: Date; expiresAt: Date }): Promise<boolean>;
  /** Caminho do funil (traffic.pipeline). Devolve o resultado (ATUALIZADO, SEM_MUDANCA...). */
  moverEtapa(tx: Sql, p: { clientId: string; leadId: string; etapa: string; agora: Date }): Promise<string>;
  /** Tarefa de sistema com a organização da execução. */
  criarTarefa(tx: Sql, p: { clientId: string; organizationId: string; sourceRef: string; titulo: string }): Promise<void>;
}
let portas: Partial<PortasEfeito> = {};

export function registrarPortasEfeito(p: Partial<PortasEfeito>): void {
  portas = { ...portas, ...p };
}

/** Só teste: volta ao estado sem portas. */
export function limparPortasEfeito(): void {
  portas = {};
}

export function porta<K extends keyof PortasEfeito>(k: K): PortasEfeito[K] {
  const f = portas[k];
  if (!f) throw new Error(`porta do efeito não registrada: ${k}`);
  return f;
}

