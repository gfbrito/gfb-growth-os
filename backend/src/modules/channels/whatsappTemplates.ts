/**
 * V3.14a (1B.9): sincronização dos modelos (templates) da conta oficial com whatsapp_templates.
 * - Lê GET /<waba_id>/message_templates na Graph (versão única do projeto), seguindo paging.next.
 * - Upsert idempotente por (conta, nome, idioma): versão sobe só quando categoria, situação,
 *   motivo ou componentes mudam. Modelo que não veio ganha missing_since; se voltar, limpa.
 * - Falha em qualquer página: nada muda no banco (lista parcial não marca sumido).
 * - Só roda com WHATSAPP_TEMPLATES_ENABLED=1 (desligada por padrão). Nenhum agendador chama esta função.
 * - Token só no cabeçalho; nunca em log nem em mensagem de erro (redactCloudApiText).
 */
import { createHash } from "node:crypto";
import { logger } from "../../utils/logger.js";
import { CLOUD_API_GRAPH_ORIGIN, CLOUD_API_GRAPH_VERSION, CLOUD_API_TIMEOUT_MS, redactCloudApiText } from "./cloudApiGateway.js";
import type { CloudApiLogger } from "./cloudApiGateway.js";
import { deriveParameterSpec, templatesEnabled } from "./templateParams.js";
import { masterCapEnabled, masterMarketingReclassifiedText } from "./masterCap.js";

export { templatesEnabled };


export const TEMPLATE_FIELDS = "id,name,language,category,status,components,rejected_reason,parameter_format";
const WABA_RE = /^\d{5,30}$/;
const MAX_PAGES = 50;

export interface MetaTemplate {
  metaTemplateId: string | null;
  name: string;
  language: string;
  category: string;
  status: string;
  statusReason: string | null;
  components: unknown[];
  parameterFormat: string | null;
}

export type FetchTemplatesResult = { ok: true; templates: MetaTemplate[]; ignorados: number } | { ok: false; motivo: string };

export interface SyncDeps {
  fetch?: typeof fetch;
  timeoutMs?: number;
  graphVersion?: string;
  log?: CloudApiLogger;
  enabled?: () => boolean;
  masterCapEnabled?: () => boolean;
  alertOps?: (key: string, message: string) => Promise<void> | void;
  now?: () => Date;
}

export type SyncResult =
  | { ok: true; criados: number; atualizados: number; iguais: number; sumiram: number; ignorados: number }
  | { ok: false; motivo: string };

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** JSON com chaves ordenadas: o hash não muda se a Meta trocar a ordem das chaves. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = asObj(v);
  if (o) return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

export function templateHash(t: MetaTemplate): string {
  return createHash("sha256")
    .update(stableJson({ c: t.category, s: t.status, r: t.statusReason, k: t.components, f: t.parameterFormat, id: t.metaTemplateId }))
    .digest("hex");
}

export function parseMetaTemplate(raw: unknown): MetaTemplate | null {
  const o = asObj(raw);
  if (!o) return null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const name = str(o.name), language = str(o.language), category = str(o.category), status = str(o.status);
  if (!name || !language || !category || !status) return null;
  const reason = str(o.rejected_reason);
  return {
    metaTemplateId: str(o.id),
    name,
    language,
    category: category.toUpperCase(),
    status: status.toUpperCase(),
    statusReason: reason && reason.toUpperCase() !== "NONE" ? reason : null,
    components: Array.isArray(o.components) ? o.components : [],
    parameterFormat: str(o.parameter_format),
  };
}

/** Só a listagem de modelos da própria WABA na Graph: https, host exato, sem usuário, porta ou outro caminho. */
export function isOwnTemplatesUrl(raw: string, wabaId: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const origin = new URL(CLOUD_API_GRAPH_ORIGIN);
  return (
    u.protocol === "https:" &&
    u.hostname === origin.hostname &&
    u.port === "" &&
    u.username === "" &&
    u.password === "" &&
    new RegExp(`^/v\\d+\\.\\d+/${wabaId}/message_templates/?$`).test(u.pathname)
  );
}

/** Lê todas as páginas de modelos da WABA. Não lança: devolve motivo redigido. */
export async function fetchTemplatesFromGraph(
  wabaId: string,
  token: string,
  deps: SyncDeps = {},
): Promise<FetchTemplatesResult> {
  const httpFetch = deps.fetch ?? globalThis.fetch;
  const version = deps.graphVersion ?? CLOUD_API_GRAPH_VERSION;
  const timeoutMs = deps.timeoutMs ?? CLOUD_API_TIMEOUT_MS;
  if (!WABA_RE.test(wabaId)) return { ok: false, motivo: "waba_id inválido" };
  if (!/^v\d+\.\d+$/.test(version)) return { ok: false, motivo: "versão da Graph API inválida" };
  const secrets = [token];
  let url: string | null =
    `${CLOUD_API_GRAPH_ORIGIN}/${version}/${wabaId}/message_templates?fields=${encodeURIComponent(TEMPLATE_FIELDS)}&limit=100`;
  const templates: MetaTemplate[] = [];
  let ignorados = 0;
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) return { ok: false, motivo: `mais de ${MAX_PAGES} páginas de modelos` };
    if (!isOwnTemplatesUrl(url, wabaId)) return { ok: false, motivo: "paging.next fora da Graph API ou de outra WABA" };
    let res: Response;
    let text: string;
    try {
      res = await httpFetch(url, { method: "GET", headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
      text = await res.text();
    } catch (err) {
      const e = err as { name?: string; message?: string };
      if (e?.name === "TimeoutError" || e?.name === "AbortError") return { ok: false, motivo: "tempo esgotado ao listar modelos" };
      return { ok: false, motivo: `falha de rede ao listar modelos: ${redactCloudApiText(String(e?.message ?? err), secrets)}` };
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = asObj(text ? JSON.parse(text) : null);
    } catch {
      body = null;
    }
    const errObj = asObj(body?.error);
    if (!res.ok || errObj || !body) {
      const code = typeof errObj?.code === "number" ? ` (código ${errObj.code})` : "";
      const msg = typeof errObj?.message === "string" ? errObj.message : `HTTP ${res.status}`;
      return { ok: false, motivo: `Meta recusou a lista de modelos${code}: ${redactCloudApiText(msg, secrets)}` };
    }
    if (!Array.isArray(body.data)) return { ok: false, motivo: "resposta da Meta sem data" };
    for (const raw of body.data) {
      const t = parseMetaTemplate(raw);
      if (t) templates.push(t);
      else ignorados++;
    }
    const next = asObj(body.paging)?.next;
    url = typeof next === "string" && next ? next : null;
  }
  // Tudo descartado: não dá para saber o que sumiu; não marca nada.
  if (templates.length === 0 && ignorados > 0) return { ok: false, motivo: `nenhum modelo legível na resposta (${ignorados} descartados)` };
  return { ok: true, templates, ignorados };
}

/**
 * Sincroniza os modelos de uma conta oficial (id de whatsapp_cloud_accounts).
 * Desligada (WHATSAPP_TEMPLATES_ENABLED != "1"): não chama a Meta nem grava.
 */
export async function syncWhatsAppTemplates(cloudAccountId: string, deps: SyncDeps = {}): Promise<SyncResult> {
  const log = deps.log ?? logger;
  if (!(deps.enabled ?? templatesEnabled)()) return { ok: false, motivo: "sincronização de modelos desligada (WHATSAPP_TEMPLATES_ENABLED)" };
  const { prisma } = await import("../../services/db.js");
  // id junto com accessToken: a extensão (prisma.secrets.ts) decifra enc:v3 preso à linha.
  const acc = await prisma.whatsAppCloudAccount.findUnique({
    where: { id: cloudAccountId },
    select: { id: true, wabaId: true, accessToken: true, channelAccount: { select: { organizationId: true, clientId: true, channel: true, scope: true } } },
  });
  if (!acc || acc.channelAccount.channel !== "whatsapp") return { ok: false, motivo: "conta oficial não encontrada" };
  const token = typeof acc.accessToken === "string" ? acc.accessToken.trim() : "";
  if (!token || token.startsWith("enc:")) return { ok: false, motivo: "conta sem token de acesso válido" };
  if (!acc.wabaId) return { ok: false, motivo: "conta sem waba_id" };

  const got = await fetchTemplatesFromGraph(acc.wabaId, token, deps);
  if (!got.ok) {
    log.warn({ tipo: "whatsapp_templates_sync_falhou", accountId: acc.id, motivo: got.motivo }, "WhatsApp Cloud: sincronização de modelos falhou");
    return got;
  }

  const now = (deps.now ?? (() => new Date()))();
  const out = { criados: 0, atualizados: 0, iguais: 0, sumiram: 0, ignorados: got.ignorados };
  const masterMarketingAlertas: Array<{ name: string; language: string }> = [];
  const isMaster = acc.channelAccount.scope === "MASTER";
  const masterGuardOn = (deps.masterCapEnabled ?? masterCapEnabled)();
  await prisma.$transaction(async (tx) => {
    const existing = await tx.whatsAppTemplate.findMany({
      where: { whatsappCloudAccountId: acc.id },
      select: { id: true, name: true, language: true, category: true, contentHash: true, version: true, missingSince: true },
    });
    const byKey = new Map(existing.map((r) => [`${r.name}\u0000${r.language}`, r]));
    const seen = new Set<string>();
    for (const t of got.templates) {
      const k = `${t.name}\u0000${t.language}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const hash = templateHash(t);
      const fields = {
        metaTemplateId: t.metaTemplateId,
        category: t.category,
        status: t.status,
        statusReason: t.statusReason,
        components: t.components as object[],
        parameterSpec: deriveParameterSpec(t.components, t.parameterFormat) as unknown as object[],
        contentHash: hash,
      };
      const row = byKey.get(k);
      if (masterGuardOn && isMaster && t.category === "MARKETING" && (!row || row.category !== "MARKETING")) {
        masterMarketingAlertas.push({ name: t.name, language: t.language });
      }
      if (!row) {
        await tx.whatsAppTemplate.create({
          data: {
            ...fields,
            organizationId: acc.channelAccount.organizationId,
            clientId: acc.channelAccount.clientId,
            whatsappCloudAccountId: acc.id,
            name: t.name,
            language: t.language,
            syncedAt: now,
          },
        });
        out.criados++;
      } else if (row.contentHash !== hash) {
        await tx.whatsAppTemplate.update({ where: { id: row.id }, data: { ...fields, version: row.version + 1, missingSince: null, syncedAt: now } });
        out.atualizados++;
      } else {
        await tx.whatsAppTemplate.update({ where: { id: row.id }, data: { missingSince: null, syncedAt: now } });
        out.iguais++;
      }
    }
    const sumiram = existing.filter((r) => !seen.has(`${r.name}\u0000${r.language}`) && !r.missingSince).map((r) => r.id);
    if (sumiram.length) {
      await tx.whatsAppTemplate.updateMany({ where: { id: { in: sumiram } }, data: { missingSince: now } });
    }
    out.sumiram = sumiram.length;
  }, { timeout: 60_000 });
  if (masterMarketingAlertas.length) {
    const alertFn = deps.alertOps ?? (await import("../ops/alertOps.js")).alertOps;
    for (const item of masterMarketingAlertas) {
      log.warn(
        { tipo: "whatsapp_templates_reclassificado_marketing", accountId: acc.id, templateName: item.name, language: item.language },
        "WhatsApp mestre: modelo classificado como MARKETING pela Meta e bloqueado no mestre",
      );
      try {
        await alertFn(
          `master-marketing:${acc.channelAccount.organizationId}:${acc.id}:${item.name}:${item.language}`,
          masterMarketingReclassifiedText(item.name, item.language),
        );
      } catch (err) {
        log.warn(
          { tipo: "whatsapp_templates_alerta_falhou", accountId: acc.id, err: String((err as Error)?.message ?? err).slice(0, 120) },
          "WhatsApp mestre: falha ao avisar reclassificação para MARKETING",
        );
      }
    }
  }
  log.info({ tipo: "whatsapp_templates_sync_ok", accountId: acc.id, ...out }, "WhatsApp Cloud: modelos sincronizados");
  return { ok: true, ...out };
}
