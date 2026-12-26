/**
 * IG.poll-ui: posts recentes do Instagram do cliente, para o seletor de posts do gatilho de comentário. Só leitura.
 * Contas: as mesmas que a consulta de comentários olha (commentPoll.job.ts): instagram, active, CLIENT, app "instagram",
 * do cliente e da organização. A resposta não leva token nem o endereço do arquivo de vídeo.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { GraphError, graphGetOnce } from "../organic/organic.graph.js";
import { thumbSegura } from "../organic/organic.dto.js";

export const MIDIAS_RECENTES_MAX = 30;
export const LEGENDA_CURTA_MAX = 100;
/** Contas do mesmo cliente lidas numa chamada. */
const CONTAS_MAX = 5;

export interface MidiaRecente {
  id: string;
  miniatura: string | null;
  legenda: string;
  data: string;
  permalink: string | null;
}

export type ResultadoMidias =
  | { ok: true; midias: MidiaRecente[]; semConta: boolean }
  | { ok: false; status: number; code: "IG_TOKEN" | "IG_LIMITE" | "IG_INDISPONIVEL"; error: string };

export interface MidiasDeps {
  contas: (clientId: string, organizationId: string) => Promise<string[]>;
  token: (clientId: string) => Promise<string | null>;
  graphGet: (path: string, token: string, params: Record<string, string | number>) => Promise<any>;
}

export function midiasDepsPadrao(): MidiasDeps {
  return {
    contas: async (clientId, organizationId) => {
      const rows = await prisma.$queryRaw<Array<{ external_id: string }>>`
        SELECT external_id FROM channel_accounts
        WHERE client_id = ${clientId} AND organization_id = ${organizationId}
          AND channel = 'instagram' AND status = 'active' AND scope = 'CLIENT' AND meta_app_key = 'instagram'
        ORDER BY created_at, id LIMIT ${CONTAS_MAX}`;
      return rows.map((r) => r.external_id);
    },
    token: async (clientId) => {
      const c = await prisma.client.findUnique({ where: { id: clientId }, select: { metaToken: true } });
      return c?.metaToken?.trim() || null;
    },
    graphGet: (path, token, params) => graphGetOnce(path, token, params),
  };
}

function legendaCurta(v: unknown): string {
  const t = Array.from(typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
  return t.length > LEGENDA_CURTA_MAX ? `${t.slice(0, LEGENDA_CURTA_MAX).join("").trimEnd()}...` : t.join("");
}

export function paraMidiaRecente(m: any): MidiaRecente | null {
  const id = typeof m?.id === "string" || typeof m?.id === "number" ? String(m.id) : "";
  const at = typeof m?.timestamp === "string" ? Date.parse(m.timestamp) : NaN;
  if (!/^\d+$/.test(id) || !Number.isFinite(at)) return null;
  return {
    id,
    miniatura: thumbSegura({ thumbnailUrl: m.thumbnail_url || undefined, mediaType: m.media_type, mediaUrl: m.media_url }),
    legenda: legendaCurta(m.caption),
    data: new Date(at).toISOString(),
    permalink: typeof m.permalink === "string" && m.permalink.startsWith("https://") ? m.permalink : null,
  };
}

export async function listarMidiasRecentes(deps: MidiasDeps, p: { clientId: string; organizationId: string }): Promise<ResultadoMidias> {
  const contas = await deps.contas(p.clientId, p.organizationId);
  // Cliente sem conta não é erro: lista vazia e o aviso para a tela.
  if (contas.length === 0) return { ok: true, midias: [], semConta: true };
  const semToken = { ok: false as const, status: 409, code: "IG_TOKEN" as const, error: "A conexão com o Instagram precisa ser refeita." };
  const token = await deps.token(p.clientId);
  if (!token) return semToken;
  const midias: MidiaRecente[] = [];
  try {
    for (const conta of contas) {
      const r = await deps.graphGet(`${conta}/media`, token, {
        fields: "id,caption,media_type,media_url,thumbnail_url,timestamp,permalink",
        limit: MIDIAS_RECENTES_MAX,
      });
      for (const m of Array.isArray(r?.data) ? r.data : []) {
        const item = paraMidiaRecente(m);
        if (item) midias.push(item);
      }
    }
  } catch (err) {
    if (!(err instanceof GraphError)) throw err;
    logger.warn({ clientId: p.clientId, codigo: err.code, kind: err.kind }, "Seletor de posts: a Meta recusou a lista de mídias");
    if (err.kind === "token") return semToken;
    if (err.kind === "rate_limit") return { ok: false, status: 429, code: "IG_LIMITE", error: "A Meta limitou as consultas agora." };
    return { ok: false, status: 502, code: "IG_INDISPONIVEL", error: "O Instagram não respondeu." };
  }
  midias.sort((a, b) => b.data.localeCompare(a.data));
  return { ok: true, midias: midias.slice(0, MIDIAS_RECENTES_MAX), semConta: false };
}
