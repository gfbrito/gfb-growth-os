/**
 * IG.1b: carrega o retrato da conexão Instagram de um cliente e monta o diagnóstico (só agência, D96).
 * Tudo atrás de IG_CONNECTION_DIAGNOSTIC_ENABLED. Só leitura; consulta sempre pelo cliente já checado na organização.
 * Nunca devolve nem registra token, telefone ou texto de mensagem.
 */
import { prisma } from "../../services/db.js";
import {
  montarDiagnosticoConexaoIg,
  type IgDiagnosticoConexaoDTO,
  type IgDiagnosticoSnapshot,
} from "./igDiagnostic.logic.js";

type Db = typeof prisma;

export const igDiagnosticLigado = () => process.env.IG_CONNECTION_DIAGNOSTIC_ENABLED === "1";

type ContaSelecionada = IgDiagnosticoSnapshot["selectedInstagramAccounts"][number];

function contasDoJson(v: unknown): ContaSelecionada[] {
  if (!Array.isArray(v)) return [];
  const out: ContaSelecionada[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !r.id) continue;
    const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : undefined);
    out.push({ id: r.id, username: s("username"), name: s("name"), pageId: s("pageId"), pageName: s("pageName") });
  }
  return out;
}

/** clientId já foi validado na organização do usuário (scopedClient); aqui toda consulta filtra por ele. */
export async function carregarSnapshotIg(db: Db, clientId: string): Promise<IgDiagnosticoSnapshot | null> {
  const cli = await db.client.findUnique({
    where: { id: clientId },
    select: {
      id: true,
      name: true,
      metaToken: true,
      metaTokenValid: true,
      metaPageId: true,
      metaPageName: true,
      selectedInstagramAccounts: true,
    },
  });
  if (!cli) return null;

  const [contas, lojas, ultimo, direct, outbox, primeira, fluxos] = await Promise.all([
    db.channelAccount.findMany({
      where: { clientId, channel: "instagram", status: "active" },
      select: { id: true, externalId: true, pageId: true, activeSince: true, subscribedAt: true },
    }),
    db.organicStore.findMany({
      where: { clientId },
      select: {
        igUserId: true, tokenCheckedAt: true, tokenIsValid: true, tokenNeverExpires: true, tokenExpiresAt: true,
        tokenDataAccessExpiresAt: true, tokenScopes: true, tokenError: true, lastSyncedAt: true, lastError: true,
      },
    }),
    db.inboundItem.findFirst({
      where: { clientId, channel: "instagram" },
      orderBy: { createdAt: "desc" },
      select: { kind: true, via: true, state: true, providerAt: true, createdAt: true, lastError: true },
    }),
    db.inboundItem.count({ where: { clientId, channel: "instagram", kind: { in: ["message", "messages"] } }, take: 1 }),
    db.instagramOutbox.findFirst({
      where: { clientId, status: "FAILED", lastError: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: { lastError: true },
    }),
    db.$queryRaw<Array<{ primeira: Date | null }>>`
      SELECT min(v.published_at) AS primeira
      FROM automation_flow_versions v
      JOIN automation_flows f ON f.id = v.flow_id AND f.client_id = v.client_id
      WHERE f.client_id = ${clientId} AND v.published_at IS NOT NULL
        AND f.channel_account_id IN (SELECT id FROM channel_accounts WHERE client_id = ${clientId} AND channel = 'instagram')`,
    db.$queryRaw<Array<{ ativos: number; pausados: number }>>`
      SELECT count(*) FILTER (WHERE f.status = 'no_ar')::int AS ativos,
             count(*) FILTER (WHERE f.status = 'pausada')::int AS pausados
      FROM automation_flows f
      WHERE f.client_id = ${clientId}
        AND f.channel_account_id IN (SELECT id FROM channel_accounts WHERE client_id = ${clientId} AND channel = 'instagram')`,
  ]);

  return {
    clientId: cli.id,
    clientName: cli.name,
    hasMetaToken: Boolean(cli.metaToken),
    metaTokenValid: cli.metaTokenValid,
    metaPageId: cli.metaPageId,
    metaPageName: cli.metaPageName,
    selectedInstagramAccounts: contasDoJson(cli.selectedInstagramAccounts),
    channelAccounts: contas,
    organicStores: lojas.map((l) => ({
      ...l,
      tokenScopes: Array.isArray(l.tokenScopes) ? (l.tokenScopes as unknown[]).filter((s): s is string => typeof s === "string") : [],
    })),
    ultimoInbound: ultimo,
    temMensagemDirectInbound: direct > 0,
    // A Meta não diz se outro painel responde: não dá para verificar daqui.
    conflitoOutroPainel: null,
    ultimoErroOutbox: outbox?.lastError ?? null,
    primeiraAutomacaoPublicadaEm: primeira[0]?.primeira ?? null,
    totalFluxosAtivos: fluxos[0]?.ativos ?? 0,
    totalFluxosPausadosPorConexao: fluxos[0]?.pausados ?? 0,
  };
}

export async function diagnosticoConexaoIg(db: Db, clientId: string, agora: Date = new Date()): Promise<IgDiagnosticoConexaoDTO | null> {
  const snap = await carregarSnapshotIg(db, clientId);
  if (!snap) return null;
  return montarDiagnosticoConexaoIg(
    snap,
    { email: process.env.SUPPORT_EMAIL, sla: process.env.SUPPORT_SLA },
    agora,
  );
}
