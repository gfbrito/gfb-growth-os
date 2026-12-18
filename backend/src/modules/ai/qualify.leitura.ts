/**
 * 6.5/2: a qualificação do lead lida da sugestão APROVADA (sem campo novo, sem migração).
 * Só sugestão aprovada (ou aprovada com edição) vira dado do lead; a pendente aparece só como "aguardando aprovação",
 * sem nota. A rejeitada nunca aparece. Lê o texto que valeu na aprovação (edição, senão o da IA) e o valida de novo:
 * o que não estiver no formato é ignorado, nunca mostrado cru.
 */
import type { PrismaClient } from "@prisma/client";
import { TIPO_SUGESTAO, parseQualificacao, qualifyUiEnabled } from "./qualify.js";

export type QualificacaoDoLead = {
  nota: 1 | 2 | 3 | 4 | 5;
  motivo: string;
  proximaAcao: string;
  /** Data da aprovação (ISO). */
  aprovadaEm: string;
  /** Uma pessoa da agência editou o texto da IA antes de aprovar. */
  editada: boolean;
};
export type QualificacaoLead = { aprovada: QualificacaoDoLead | null; aguardandoAprovacao: boolean };

/** Quem vê a qualificação: os mesmos papéis que aprovam. Cliente e colaborador não recebem o campo. */
export function podeVerQualificacao(role: string | null | undefined): boolean {
  return role === "SUPER_ADMIN" || role === "OWNER" || role === "ADMIN" || role === "GESTOR";
}

export { qualifyUiEnabled };

type Linha = { leadId: string | null; status: string; output: string; editedOutput: string | null; reviewedAt: Date | null; createdAt: Date };

/** Pura: escolhe, por lead, a aprovada mais recente (válida) e se existe pendente. */
export function montarQualificacoes(linhas: readonly Linha[], leadIds: readonly string[]): Map<string, QualificacaoLead> {
  const out = new Map<string, QualificacaoLead>();
  for (const id of leadIds) out.set(id, { aprovada: null, aguardandoAprovacao: false });
  const aprovadasEm = new Map<string, number>();
  for (const l of linhas) {
    if (!l.leadId) continue;
    const r = out.get(l.leadId);
    if (!r) continue;
    if (l.status === "PENDING") { r.aguardandoAprovacao = true; continue; }
    if (l.status !== "APPROVED" && l.status !== "EDITED") continue;
    const quando = (l.reviewedAt ?? l.createdAt).getTime();
    if ((aprovadasEm.get(l.leadId) ?? -1) >= quando) continue;
    const q = parseQualificacao(l.editedOutput ?? l.output);
    if (!q) continue;
    aprovadasEm.set(l.leadId, quando);
    r.aprovada = { nota: q.nota, motivo: q.motivo, proximaAcao: q.proxima_acao, aprovadaEm: new Date(quando).toISOString(), editada: l.status === "EDITED" };
  }
  return out;
}

/**
 * Duas consultas agrupadas, sem limite global e sem N+1: por lead, a aprovação mais recente pela data de revisão
 * (DISTINCT ON) e a existência de pendência.
 */
export async function qualificacoesDosLeads(
  db: Pick<PrismaClient, "$queryRaw">, clientIds: readonly string[], leadIds: readonly string[],
): Promise<Map<string, QualificacaoLead>> {
  if (!leadIds.length || !clientIds.length) return new Map();
  const clientes = [...clientIds];
  const leads = [...leadIds];
  const [aprovadas, pendentes] = await Promise.all([
    db.$queryRaw<Array<{ lead_id: string; status: string; output: string; edited_output: string | null; reviewed_at: Date | null; created_at: Date }>>`
      SELECT DISTINCT ON (lead_id) lead_id, status, output, edited_output, reviewed_at, created_at
      FROM ai_suggestions
      WHERE type = ${TIPO_SUGESTAO} AND client_id = ANY(${clientes}::text[]) AND lead_id = ANY(${leads}::text[]) AND status IN ('APPROVED', 'EDITED')
      ORDER BY lead_id, COALESCE(reviewed_at, created_at) DESC, created_at DESC, id DESC`,
    db.$queryRaw<Array<{ lead_id: string }>>`
      SELECT DISTINCT lead_id FROM ai_suggestions
      WHERE type = ${TIPO_SUGESTAO} AND client_id = ANY(${clientes}::text[]) AND lead_id = ANY(${leads}::text[]) AND status = 'PENDING'`,
  ]);
  const linhas: Linha[] = [
    ...aprovadas.map((r) => ({ leadId: r.lead_id, status: r.status, output: r.output, editedOutput: r.edited_output, reviewedAt: r.reviewed_at, createdAt: r.created_at })),
    ...pendentes.map((r) => ({ leadId: r.lead_id, status: "PENDING", output: "", editedOutput: null, reviewedAt: null, createdAt: new Date(0) })),
  ];
  return montarQualificacoes(linhas, leads);
}
