/**
 * Ligar/desligar campanha, conjunto ou anúncio na Meta a partir do painel de Tráfego.
 * - o objeto precisa existir no nosso banco para este cliente + conta (ads_campaigns/ads_adsets/ads_ads);
 * - a escrita na Meta passa por adsPostStatus (traffic.graph.ts: só POST /<id> status=ACTIVE|PAUSED);
 * - depois do POST lemos status/effective_status de volta e gravamos no banco, inclusive o efeito
 *   nos filhos (CAMPAIGN_PAUSED / ADSET_PAUSED), para a tela já mostrar o estado novo;
 * - toda mudança vai para a trilha de auditoria (utils/audit.ts, evento traffic.status.changed).
 * As dependências (Meta e banco) são injetáveis: os testes nunca chamam a Meta.
 */
import { prisma } from "../../services/prisma.js";
import { logger } from "../../utils/logger.js";
import { audit } from "../../utils/audit.js";
import { AdsGraphError, adsGet, adsPostStatus, redactToken } from "./traffic.graph.js";
import { mapStatus } from "./traffic.metrics.js";
import type { AlterarStatusResponse } from "./traffic.types.js";

export type NivelStatus = "campanha" | "conjunto" | "anuncio";
export type StatusAlvo = "ACTIVE" | "PAUSED";

export interface EntidadeStatus {
  id: string;
  nome: string;
  status: string | null;
  effectiveStatus: string | null;
}

export interface FilhoStatus { id: string; status: string | null; effectiveStatus: string | null; adsetId?: string }

export interface StatusDeps {
  /** Objeto do cliente nesta conta, ou null (não existe / é de outro cliente/conta). */
  find(clientId: string, conta: string, nivel: NivelStatus, id: string): Promise<EntidadeStatus | null>;
  /** POST na Meta. */
  postStatus(clientId: string, id: string, status: StatusAlvo): Promise<unknown>;
  /** GET {id}?fields=status,effective_status na Meta. */
  getStatus(clientId: string, id: string): Promise<{ status?: string | null; effective_status?: string | null }>;
  /** Grava o novo status no banco (objeto + efeito nos filhos). */
  save(clientId: string, conta: string, nivel: NivelStatus, id: string, status: string, effectiveStatus: string): Promise<void>;
  audit(fields: Record<string, unknown>): void;
}

const up = (s: string | null | undefined): string => String(s ?? "").toUpperCase();

/**
 * Motivo pelo qual o item não pode ser ligado/desligado pelo painel (null = pode).
 * O frontend usa a mesma regra (campaigns/StatusToggle.tsx).
 */
export function motivoBloqueio(status: string | null, effectiveStatus: string | null): string | null {
  const s = up(status);
  const e = up(effectiveStatus);
  if (s === "ARCHIVED" || s === "DELETED" || e === "ARCHIVED" || e === "DELETED") return "Itens arquivados ou excluídos não podem ser ligados ou desligados pelo painel.";
  if (e === "DISAPPROVED") return "Reprovado pela Meta: corrija no Gerenciador de Anúncios antes de ligar ou desligar.";
  if (e === "PENDING_REVIEW" || e === "IN_PROCESS") return "Em análise na Meta: aguarde a análise terminar para ligar ou desligar.";
  if (s !== "ACTIVE" && s !== "PAUSED") return "Status desconhecido na Meta: atualize os dados e tente de novo.";
  return null;
}

const CASCADE_OK = new Set(["ACTIVE", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]);

/** Novo effective_status de um filho (null = não mexe), dado o effective_status do pai. */
function childEffective(child: FilhoStatus, parentEff: string, parentNivel: "campanha" | "conjunto"): string | null {
  if (up(child.status) !== "ACTIVE" || !CASCADE_OK.has(up(child.effectiveStatus))) return null;
  let next: string | null = null;
  if (parentEff === "ACTIVE") next = "ACTIVE";
  else if (parentEff === "PAUSED") next = parentNivel === "campanha" ? "CAMPAIGN_PAUSED" : "ADSET_PAUSED";
  else if (parentEff === "CAMPAIGN_PAUSED") next = "CAMPAIGN_PAUSED";
  return next;
}

/**
 * Efeito da mudança nos filhos (o que a Meta mostra como effective_status depois que o pai muda).
 * Só mexe em filhos ligados (status ACTIVE) cujo effective_status é ACTIVE / *_PAUSED; o resto
 * (em análise, reprovado, desligado) fica como está até a próxima sincronização.
 */
export function cascata(
  nivel: NivelStatus,
  parentEff: string,
  adsets: FilhoStatus[],
  ads: FilhoStatus[],
): { adsets: Map<string, string[]>; ads: Map<string, string[]> } {
  const out = { adsets: new Map<string, string[]>(), ads: new Map<string, string[]>() };
  const push = (m: Map<string, string[]>, eff: string, id: string) => {
    const l = m.get(eff);
    if (l) l.push(id); else m.set(eff, [id]);
  };
  const pe = up(parentEff);
  if (nivel === "anuncio") return out;
  const adsetEff = new Map<string, string>();
  if (nivel === "campanha") {
    for (const s of adsets) {
      const n = childEffective(s, pe, "campanha");
      adsetEff.set(s.id, n ?? up(s.effectiveStatus));
      if (n && n !== up(s.effectiveStatus)) push(out.adsets, n, s.id);
    }
  }
  for (const a of ads) {
    const parent = nivel === "conjunto" ? pe : adsetEff.get(a.adsetId ?? "");
    if (!parent) continue;
    // o pai de um anúncio é sempre o conjunto: conjunto PAUSED → ADSET_PAUSED; CAMPAIGN_PAUSED passa adiante
    const n = childEffective(a, parent, "conjunto");
    if (n && n !== up(a.effectiveStatus)) push(out.ads, n, a.id);
  }
  return out;
}

/** Resposta de erro amigável (pt-BR, sem token) para uma falha da Meta ao trocar o status. */
export function erroMetaAmigavel(e: unknown): { http: number; code: string; error: string } {
  const g = e instanceof AdsGraphError ? e : null;
  const detalhe = redactToken(String((e as Error)?.message ?? e))
    .replace(/https?:\/\/graph\.facebook\.com\S*/gi, "[graph]")
    .slice(0, 200);
  if (g?.isTokenError) {
    return { http: 409, code: "TOKEN_INVALIDO", error: "O acesso à Meta deste cliente expirou ou foi removido. Reconecte a conta no cadastro do cliente e tente de novo." };
  }
  if (g?.isRateLimit) {
    return { http: 429, code: "META_LIMITE", error: "A Meta pediu uma pausa nas mudanças desta conta. Espere alguns minutos e tente de novo." };
  }
  if (g && (g.code === 10 || (g.code !== null && g.code >= 200 && g.code <= 299) || g.status === 403)) {
    return { http: 502, code: "META_SEM_PERMISSAO", error: "O acesso da Meta deste cliente não tem permissão para ligar ou desligar anúncios. Reconecte a conta com permissão de gerenciar anúncios." };
  }
  if (/review|revis[ãa]o|em an[áa]lise/i.test(detalhe)) {
    return { http: 409, code: "META_EM_ANALISE", error: "Este item está em análise na Meta e não pode ser alterado agora. Tente de novo quando a análise terminar." };
  }
  if (/archiv|delet|arquivad|exclu[íi]d/i.test(detalhe)) {
    return { http: 409, code: "META_ARQUIVADO", error: "Este item foi arquivado ou excluído na Meta e não pode mais ser ligado ou desligado." };
  }
  if (g && (g.status === 599 || g.code === 2 || g.status >= 500)) {
    return { http: 502, code: "META_INDISPONIVEL", error: "A Meta não respondeu agora. Nada foi alterado. Tente de novo em instantes." };
  }
  return { http: 502, code: "META_FALHOU", error: `A Meta não aceitou a mudança${detalhe ? `: ${detalhe}` : "."}` };
}

export type AlterarResultado =
  | { ok: true; body: AlterarStatusResponse }
  | { ok: false; http: number; code: string; error: string };

export async function alterarStatus(
  deps: StatusDeps,
  a: { clientId: string; conta: string; userId: string | null; nivel: NivelStatus; id: string; status: StatusAlvo },
): Promise<AlterarResultado> {
  const ent = await deps.find(a.clientId, a.conta, a.nivel, a.id);
  if (!ent) return { ok: false, http: 404, code: "NAO_ENCONTRADO", error: "Item não encontrado nesta conta de anúncios." };
  const bloqueio = motivoBloqueio(ent.status, ent.effectiveStatus);
  if (bloqueio) return { ok: false, http: 409, code: "NAO_ALTERAVEL", error: bloqueio };
  const body = (status: StatusAlvo, eff: string | null, mudou: boolean): AlterarStatusResponse => ({
    ok: true, nivel: a.nivel, id: a.id, status_config: status, status_meta: eff, status: mapStatus(eff), mudou,
  });
  if (up(ent.status) === a.status) return { ok: true, body: body(a.status, ent.effectiveStatus, false) };

  try {
    await deps.postStatus(a.clientId, a.id, a.status);
  } catch (e) {
    const m = erroMetaAmigavel(e);
    logger.warn({ clientId: a.clientId, conta: a.conta, nivel: a.nivel, id: a.id, para: a.status, code: m.code, err: redactToken(String((e as Error)?.message ?? e)).slice(0, 300) }, "[traffic] Meta recusou ligar/desligar");
    return { ok: false, ...m };
  }

  // O que a Meta diz agora (o effective_status pode ficar CAMPAIGN_PAUSED etc.). Se a leitura falhar, estimamos.
  const prevEff = up(ent.effectiveStatus);
  let status: StatusAlvo = a.status;
  let eff = a.status === "PAUSED" ? "PAUSED" : prevEff === "CAMPAIGN_PAUSED" || prevEff === "ADSET_PAUSED" ? prevEff : "ACTIVE";
  try {
    const fresh = await deps.getStatus(a.clientId, a.id);
    const fs = up(fresh?.status);
    if (fs === "ACTIVE" || fs === "PAUSED") status = fs;
    if (fresh?.effective_status) eff = up(fresh.effective_status);
  } catch (e) {
    logger.warn({ clientId: a.clientId, id: a.id, err: redactToken(String((e as Error)?.message ?? e)).slice(0, 300) }, "[traffic] status mudou na Meta, mas a leitura de volta falhou");
  }

  try {
    await deps.save(a.clientId, a.conta, a.nivel, a.id, status, eff);
  } catch (e) {
    // A Meta já mudou: a tela recebe sucesso e a próxima sincronização acerta o banco.
    logger.error({ clientId: a.clientId, id: a.id, err: String((e as Error)?.message ?? e).slice(0, 300) }, "[traffic] status mudou na Meta, mas não foi salvo no banco");
  }
  deps.audit({ userId: a.userId, clientId: a.clientId, conta: a.conta, nivel: a.nivel, id: a.id, nome: ent.nome, de: ent.status, para: status, efetivo: eff });
  return { ok: true, body: body(status, eff, true) };
}

// ---------------------------------------------------------------------------
// Dependências reais (Prisma + Graph)
// ---------------------------------------------------------------------------
async function saveUpdates(model: "adsAdset" | "adsAd", clientId: string, conta: string, m: Map<string, string[]>): Promise<void> {
  for (const [eff, ids] of m) {
    if (model === "adsAdset") await prisma.adsAdset.updateMany({ where: { clientId, adAccountId: conta, id: { in: ids } }, data: { effectiveStatus: eff } });
    else await prisma.adsAd.updateMany({ where: { clientId, adAccountId: conta, id: { in: ids } }, data: { effectiveStatus: eff } });
  }
}

export const prismaStatusDeps: StatusDeps = {
  async find(clientId, conta, nivel, id) {
    const where = { clientId, adAccountId: conta, id };
    const select = { id: true, name: true, status: true, effectiveStatus: true } as const;
    const r = nivel === "campanha" ? await prisma.adsCampaign.findFirst({ where, select })
      : nivel === "conjunto" ? await prisma.adsAdset.findFirst({ where, select })
        : await prisma.adsAd.findFirst({ where, select });
    return r ? { id: r.id, nome: r.name, status: r.status, effectiveStatus: r.effectiveStatus } : null;
  },
  postStatus: (clientId, id, status) => adsPostStatus(clientId, id, status),
  getStatus: (clientId, id) => adsGet(clientId, id, { fields: "status,effective_status" }, { interactive: true }),
  async save(clientId, conta, nivel, id, status, effectiveStatus) {
    const where = { clientId, adAccountId: conta, id };
    const data = { status, configuredStatus: status, effectiveStatus };
    if (nivel === "campanha") await prisma.adsCampaign.updateMany({ where, data });
    else if (nivel === "conjunto") await prisma.adsAdset.updateMany({ where, data });
    else {
      await prisma.adsAd.updateMany({ where, data });
      return;
    }
    const sel = { id: true, status: true, effectiveStatus: true } as const;
    const adsets = nivel === "campanha" ? await prisma.adsAdset.findMany({ where: { clientId, adAccountId: conta, campaignId: id }, select: sel }) : [];
    const ads = await prisma.adsAd.findMany({
      where: { clientId, adAccountId: conta, ...(nivel === "campanha" ? { campaignId: id } : { adsetId: id }) },
      select: { ...sel, adsetId: true },
    });
    const c = cascata(nivel, effectiveStatus, adsets, ads);
    await saveUpdates("adsAdset", clientId, conta, c.adsets);
    await saveUpdates("adsAd", clientId, conta, c.ads);
  },
  audit: (fields) => audit("traffic.status.changed", fields),
};
