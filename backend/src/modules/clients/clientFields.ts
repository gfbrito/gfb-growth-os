/**
 * Campos do cadastro de cliente que um usuário restrito (GESTOR, CLIENT,
 * COLLABORATOR) pode ler. Lista branca: campo novo no model Client fica de
 * fora até ser incluído aqui de propósito. Notas internas, cobrança, contrato,
 * documento, contatos e configuração de avisos só saem para usuário irrestrito.
 */
export const SCOPED_CLIENT_FIELDS = [
  "id",
  "name",
  "tradeName",
  "slug",
  "status",
  "segment",
  "website",
  "instagramHandle",
  "businessType",
  "isActive",
  "createdAt",
  // Contas Meta/IG selecionadas (painéis de Tráfego e Orgânico)
  "metaTokenValid",
  "metaPageId",
  "metaPageName",
  "metaIgAccountId",
  "selectedAdAccountIds",
  "selectedAdAccounts",
  "selectedInstagramIds",
  "selectedInstagramAccounts",
  // Metas exibidas no painel
  "mainObjective",
  "monthlyLeadsGoal",
  "monthlyFollowersGoal",
  "targetCplCents",
  "mainResultType",
  "goalProducts",
  "targetRoas",
  "monthlyRevenueGoalCents",
] as const;

/** Campos da listagem GET /api/clients para usuário restrito (inclui as contagens calculadas). */
export const SCOPED_CLIENT_LIST_FIELDS = [
  "id",
  "name",
  "tradeName",
  "slug",
  "status",
  "segment",
  "metaTokenValid",
  "selectedAdAccountsCount",
  "selectedInstagramCount",
  "isActive",
  "createdAt",
] as const;

/** Copia só os campos permitidos, omitindo null (mesmo formato de serializeClient). */
export function pickFields(source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of fields) {
    const v = source[k];
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}
