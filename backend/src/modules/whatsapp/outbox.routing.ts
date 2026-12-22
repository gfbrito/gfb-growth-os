/**
 * FIX-lead-cliente: conferência do dono do lead para as linhas da fila que carregam dados de lead de formulário
 * (aviso de lead e automação aberta por lead). Usada na entrada do executor e de novo na fronteira do gateway (texto
 * e modelo oficial), com a linha já reservada: retenção que confirma durante a vaga/claim não deixa o envio sair.
 */
import type { OutboxRow } from "./outbox.executor.js";

export interface RoutingCheckDeps {
  leadOwner?: (clientId: string, sourceId: string) => Promise<string | null>;
  automationLead?: (row: OutboxRow) => Promise<{ acao: "segurar" } | { acao: "cancelar"; motivo: string } | null>;
}

export type RoutingVerdict = null | { acao: "cancelar"; motivo: string } | { acao: "segurar"; motivo: string; esperaMs: number };

/** null = pode sair. Erro na conferência segura (nunca envia sem conferir). */
export async function routingVerdict(row: OutboxRow, deps: RoutingCheckDeps): Promise<RoutingVerdict> {
  if (row.sourceType === "LEAD_NOTIFY" && deps.leadOwner) {
    try {
      const why = await deps.leadOwner(row.clientId, row.sourceId);
      return why ? { acao: "cancelar", motivo: why } : null;
    } catch {
      return { acao: "segurar", motivo: "conferência do dono do lead falhou", esperaMs: 60_000 };
    }
  }
  if (row.sourceType === "AUTOMATION" && deps.automationLead) {
    let r: Awaited<ReturnType<NonNullable<RoutingCheckDeps["automationLead"]>>>;
    try {
      r = await deps.automationLead(row);
    } catch {
      r = { acao: "segurar" };
    }
    if (r?.acao === "cancelar") return { acao: "cancelar", motivo: r.motivo };
    if (r?.acao === "segurar") return { acao: "segurar", motivo: "lead da automação sem prova de dono (roteamento)", esperaMs: 10 * 60_000 };
  }
  return null;
}
