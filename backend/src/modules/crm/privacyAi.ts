/**
 * 6.10: sugestões de IA na exclusão e na exportação do titular.
 * Regra do plano (L1238): apagar o contato apaga as sugestões dele. A linha inteira sai (inputSummary, output e
 * editedOutput guardam texto do titular), nunca só um campo. ai_usage não tem lead nem contato, só o custo
 * mensal do cliente, e fica (sem dado de pessoa). Exclusão e exportação valem sempre: não dependem de chave,
 * porque linha gravada antes de a chave ser desligada continua sendo dado do titular.
 * SQL cru para as tabelas de canal: o cliente Prisma gerado pode não ter a tabela (mesmo padrão de channels/privacy.ts).
 */
import type { Prisma } from "@prisma/client";
import { contactFilters, tableExists, type ContactRefLike, type PrivacyTx } from "../automations/privacy.js";

type Tx = Prisma.TransactionClient;

/** Ids dos contatos de canal do titular: ligados ao lead (lead_ref) ou pela chave do canal. */
async function contactIds(tx: Tx, clientId: string, refs: ContactRefLike[]): Promise<string[]> {
  if (!(await tableExists(tx as unknown as PrivacyTx, "channel_contacts"))) return [];
  const ids = new Set<string>();
  for (const ref of refs) {
    const f = contactFilters(ref);
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM channel_contacts
      WHERE client_id = ${clientId}
        AND ((${f.leadId}::text IS NOT NULL AND lead_ref = ${f.leadId}::text)
          OR (channel = ${f.channel}::text
            AND (external_id = ${f.externalId}::text OR lower(ltrim(username, '@')) = ${f.username}::text)))`;
    for (const r of rows) ids.add(r.id);
  }
  return [...ids];
}

function filtro(clientId: string, leadIds: string[], contatos: string[]) {
  const or: Prisma.AiSuggestionWhereInput[] = [];
  if (leadIds.length) or.push({ leadId: { in: leadIds } });
  if (contatos.length) or.push({ channelContactId: { in: contatos } });
  return or.length ? ({ clientId, OR: or } satisfies Prisma.AiSuggestionWhereInput) : null;
}

/**
 * Apaga as sugestões do titular, do lead e dos contatos de canal dele. Roda ANTES de apagar o lead e o contato
 * (as duas chaves estrangeiras são RESTRICT). Só toca o cliente informado.
 */
export async function eraseAiSuggestions(tx: Tx, clientId: string, leadIds: string[], refs: ContactRefLike[]): Promise<number> {
  const where = filtro(clientId, leadIds, await contactIds(tx, clientId, refs));
  return where ? (await tx.aiSuggestion.deleteMany({ where })).count : 0;
}

/** Offboarding: todas as sugestões do cliente. ai_usage fica (só custo agregado, sem pessoa). */
export async function eraseAiSuggestionsClient(tx: Tx, clientId: string): Promise<number> {
  return (await tx.aiSuggestion.deleteMany({ where: { clientId } })).count;
}

export interface SugestaoExportada {
  id: string;
  tipo: string;
  estado: string;
  criadaEm: Date;
  revisadaEm: Date | null;
  modelo: string;
  entrada: string;
  textoSugerido: string;
  textoEditado: string | null;
}

/** Exportação do titular: texto, data e estado de cada sugestão. Sem id de quem revisou e sem custo. */
export async function exportAiSuggestions(db: Tx, clientId: string, leadId: string, refs: ContactRefLike[]): Promise<SugestaoExportada[]> {
  const where = filtro(clientId, [leadId], await contactIds(db, clientId, refs));
  if (!where) return [];
  const rows = await db.aiSuggestion.findMany({ where, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return rows.map((r) => ({
    id: r.id,
    tipo: r.type,
    estado: r.status,
    criadaEm: r.createdAt,
    revisadaEm: r.reviewedAt,
    modelo: r.model,
    entrada: r.inputSummary,
    textoSugerido: r.output,
    textoEditado: r.editedOutput,
  }));
}
