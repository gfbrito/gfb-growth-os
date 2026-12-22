/**
 * Webhook leadgen da Meta (V2a/b): grava o lead novo na hora, sem esperar a busca de 5 min.
 *
 * POST: HMAC antes de tudo, cliente pela página, busca do lead pelo id (até 3 tentativas),
 * gravação por upsertLeadRows (mesmo caminho da busca) e um kick do aviso por cliente.
 * Responde 200 no fim, mesmo com item que falhou: o lead fica para a busca de 5 min.
 * FIX-lead-cliente: grava só no dono provado, com routing_state OWNED. Sem dono único (quarentena) ou com dono
 * diferente na releitura: não grava e registra pendência durável só com ids (ads_lead_quarantine); o ciclo do
 * roteamento relê o lead pela Graph e grava no dono quando houver prova, mesmo sem busca agendada do dono.
 *
 * Desligada por padrão: sem `meta_webhooks` em PUBLIC_INGEST_ENABLED o portão dá 401,
 * e sem META_APP_SECRET_LEADGEN o guard dá 401. Nomes das variáveis provisórios (D92).
 * Log: nunca corpo, token, segredo, nome, e-mail ou telefone.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { metaSignatureGuard } from "../webhooks/metaSignature.js";
import { kickLeadNotify } from "../notifications/leadNotify.js";
import { AdsGraphError, pageGet } from "./traffic.graph.js";
import { LEAD_COLS, LEAD_FIELDS, leadRowFromGraph, upsertLeadRows, type Col } from "./traffic.sync.js";
import { LeadRouter, dbRoutingLookup, leadOwnerGuardOn, logLeadRouting, type LeadRefs, type LeadRoute } from "./leadRouting.js";
import { readEpoch, recordPendency, type PendencyOrigin } from "./leadRouting.estado.js";

export const LEADGEN_PATH = "/api/webhooks/meta/leadgen";

/** Espera antes da 2a e da 3a tentativa. */
const RETRY_WAITS_MS = [300, 900];
/** Depois disso, os itens que faltam ficam para a busca de 5 min (a Meta espera resposta rápida). */
const POST_BUDGET_MS = 15_000;
const ID_RE = /^\d{1,30}$/;
const CHALLENGE_RE = /^[\w.-]{1,256}$/;

type Log = Pick<typeof logger, "info" | "warn">;

export interface LeadgenDeps {
  getSecret: () => string | null | undefined;
  getVerifyToken: () => string | null | undefined;
  /** Clientes que usam a página (mesma origem de accountPageIds). */
  clientsByPage: (pageId: string) => Promise<string[]>;
  adAccountOfAd: (clientId: string, adId: string) => Promise<string | null>;
  /** Contas de anúncio do cliente que usam a página. */
  pageAccounts: (clientId: string, pageId: string) => Promise<string[]>;
  fetchLead: (clientId: string, pageId: string, leadgenId: string) => Promise<unknown>;
  upsertRows: (clientId: string, cols: Col[], rows: unknown[][]) => Promise<number>;
  kick: typeof kickLeadNotify;
  /** Roteador pelo dono do anúncio (FIX-lead-cliente), um por POST. */
  router: () => LeadRouter;
  /** FIX-lead-cliente r4: época atual do roteamento. */
  epoch?: () => Promise<bigint | null>;
  /** Pendência durável (só ids) do lead sem dono provado: o replay grava no dono depois, sem depender da busca. */
  pendency?: (p: { leadgenId: string; refs: LeadRefs; formId: string | null; route: LeadRoute; origin: PendencyOrigin; seenBy: string | null; now: Date }) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  log: Log;
}

interface Item {
  leadgenId: string;
  pageId: string;
  formId: string;
  adId: string | null;
}

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

function itemsOf(body: any): { items: Item[]; invalid: number } {
  const items: Item[] = [];
  let invalid = 0;
  for (const e of Array.isArray(body?.entry) ? body.entry : []) {
    for (const ch of Array.isArray(e?.changes) ? e.changes : []) {
      if (ch?.field !== "leadgen") continue;
      const v = ch.value ?? {};
      const leadgenId = str(v.leadgen_id);
      const pageId = str(v.page_id);
      if (!ID_RE.test(leadgenId) || !ID_RE.test(pageId)) {
        invalid++;
        continue;
      }
      const adId = str(v.ad_id);
      items.push({ leadgenId, pageId, formId: str(v.form_id), adId: ID_RE.test(adId) ? adId : null });
    }
  }
  return { items, invalid };
}

function sameToken(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Erro de token ou limite da Meta: tentar de novo no mesmo pedido não adianta. */
const isFinal = (err: unknown) => err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit);

async function fetchWithRetry(deps: LeadgenDeps, clientId: string, it: Item, t0: number): Promise<{ lead: unknown; tentativas: number; erro?: string }> {
  let tentativas = 0;
  for (;;) {
    tentativas++;
    try {
      return { lead: await deps.fetchLead(clientId, it.pageId, it.leadgenId), tentativas };
    } catch (err) {
      const code = err instanceof AdsGraphError ? (err.isTokenError ? "token" : err.isRateLimit ? "limite" : `graph_${err.code ?? err.status}`) : "erro";
      if (isFinal(err) || tentativas > RETRY_WAITS_MS.length || Date.now() - t0 > POST_BUDGET_MS) return { lead: null, tentativas, erro: code };
      await deps.sleep(RETRY_WAITS_MS[tentativas - 1]);
    }
  }
}

export function createLeadgenRouter(deps: LeadgenDeps): Router {
  const router = wrapAsyncRouter(Router());

  router.get(LEADGEN_PATH, (req: Request, res: Response) => {
    const expected = deps.getVerifyToken() ?? "";
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (!expected || mode !== "subscribe" || typeof token !== "string" || !sameToken(token, expected)) {
      deps.log.warn({ tipo: "leadgen_verificacao_recusada" }, "Webhook leadgen: verificação recusada");
      res.sendStatus(403);
      return;
    }
    if (typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) {
      res.sendStatus(400);
      return;
    }
    res.type("text/plain").send(challenge);
  });

  router.post(LEADGEN_PATH, metaSignatureGuard({ getSecret: deps.getSecret }), async (req: Request, res: Response) => {
    if (req.body?.object !== "page") {
      deps.log.warn({ tipo: "leadgen_objeto_errado" }, "Webhook leadgen: objeto diferente de page");
      res.status(400).json({ error: "Objeto não aceito nesta rota.", code: "WRONG_OBJECT" });
      return;
    }
    const t0 = Date.now();
    const { items, invalid } = itemsOf(req.body);
    if (invalid) deps.log.warn({ tipo: "leadgen_item_invalido", itens: invalid }, "Webhook leadgen: item sem id válido");

    const gravados = new Map<string, number>();
    const clientsCache = new Map<string, string[]>();
    // FIX-lead-cliente: o dono é o cliente do anúncio; página compartilhada sem anúncio conhecido não escolhe cliente.
    const guard = leadOwnerGuardOn();
    // FIX-lead-cliente r5: item não gravado (sem tempo, Graph, conta incerta, erro de gravação) vira pendência durável
    // antes do 200; se nem a pendência grava, responde 503 (a Meta reenvia) em vez de perder o lead.
    let semRegistro = 0;
    for (const it of items) {
      // FIX-lead-cliente r4: época lida ANTES de montar o roteador (um por item); a gravação confere sob trava
      const epoch = guard ? await (deps.epoch ?? (async () => null))() : null;
      const router = guard ? deps.router() : null;
      const ti = Date.now();
      const base = { tipo: "leadgen_webhook", origem: "webhook", leadgen_id: it.leadgenId };
      let clientId: string | null = null;
      let tentativas = 0;
      let route0: LeadRoute | null = null;
      let pendente = false;
      const durable = async (motivo: string, refs?: LeadRefs) => {
        if (pendente) return;
        // V5-7/V6-1: guarda desligada (o job de pendências também): sem registro durável, a Meta reenvia (503). O
        // lead inválido não melhora com reenvio.
        if (!guard) {
          if (motivo !== "nao_gravado_lead_invalido") semRegistro++;
          return;
        }
        if (!deps.pendency) return;
        const r: LeadRoute = route0?.ok && clientId ? route0 : { ok: false, reason: motivo as never, clientIds: [] };
        try {
          await deps.pendency({ leadgenId: it.leadgenId, refs: refs ?? { adId: it.adId, adsetId: null, campaignId: null, pageId: it.pageId }, formId: it.formId || null, route: r, origin: "webhook", seenBy: null, now: deps.now() });
          pendente = true;
        } catch (err) {
          semRegistro++;
          deps.log.warn({ ...base, erro: (err as Error)?.message?.slice(0, 200) }, "Webhook leadgen: lead não gravado e sem pendência (a Meta vai reenviar)");
        }
      };
      const done = (resultado: string, extra: Record<string, unknown> = {}) => {
        const entry = { ...base, clientId, resultado, tentativas, ms: Date.now() - ti, ...extra };
        if (resultado === "gravado") deps.log.info(entry, "Webhook leadgen: lead gravado");
        else deps.log.warn(entry, "Webhook leadgen: lead não gravado, fica para a busca");
      };
      try {
        if (Date.now() - t0 > POST_BUDGET_MS) {
          await durable("nao_gravado_sem_tempo");
          done("sem_tempo");
          continue;
        }
        let adAccountId: string | null = null;
        if (router) {
          const refs: LeadRefs = { adId: it.adId, adsetId: null, campaignId: null, pageId: it.pageId };
          const route = await router.route(refs);
          route0 = route;
          if (!route.ok) {
            logLeadRouting(deps.log, { origem: "webhook", leadgenId: it.leadgenId, jobClientId: null, refs, formId: it.formId || null, route, acao: "pendencia" });
            if (deps.pendency) await deps.pendency({ leadgenId: it.leadgenId, refs, formId: it.formId || null, route, origin: "webhook", seenBy: null, now: deps.now() });
            if (route.reason === "pagina_sem_cliente") done("pagina_sem_cliente");
            else if (route.reason === "anuncio_em_varios_clientes") done("anuncio_em_varios_clientes", { clientes: route.clientIds.length });
            else done("pagina_em_varios_clientes", { clientes: route.clientIds.length });
            continue;
          }
          clientId = route.clientId;
          if (route.via !== "pagina") adAccountId = route.adAccountId;
        } else {
          let clients = clientsCache.get(it.pageId);
          if (!clients) clientsCache.set(it.pageId, (clients = await deps.clientsByPage(it.pageId)));
          // V6-1: guarda desligada não grava pendência: sem cliente único, a Meta reenvia (503), nunca 200 sem registro
          if (clients.length === 0) {
            await durable("pagina_sem_cliente");
            done("pagina_sem_cliente");
            continue;
          }
          if (clients.length > 1) {
            await durable("pagina_em_varios_clientes");
            done("pagina_em_varios_clientes", { clientes: clients.length });
            continue;
          }
          clientId = clients[0];
        }
        if (!adAccountId && it.adId) adAccountId = await deps.adAccountOfAd(clientId, it.adId);
        if (!adAccountId) {
          const accs = await deps.pageAccounts(clientId, it.pageId);
          if (accs.length !== 1) {
            await durable("nao_gravado_conta_incerta");
            done("conta_incerta", { contas: accs.length });
            continue;
          }
          adAccountId = accs[0];
        }
        const r = await fetchWithRetry(deps, clientId, it, t0);
        tentativas = r.tentativas;
        if (!r.lead) {
          await durable("nao_gravado_graph");
          done("falhou", { erro: r.erro });
          continue;
        }
        // Graph sem ad_id e aviso da Meta com ad_id: grava o anúncio do aviso (o roteamento e o aviso usam o mesmo)
        const g0 = r.lead as Record<string, unknown>;
        const lead = it.adId && g0 && !g0.ad_id ? { ...g0, ad_id: it.adId } : r.lead;
        const row = leadRowFromGraph(lead, { clientId, adAccountId, pageId: it.pageId, formId: it.formId, now: deps.now() });
        if (!row || row[1] !== it.leadgenId) {
          await durable("nao_gravado_lead_invalido");
          done("falhou", { erro: "lead_invalido" });
          continue;
        }
        if (router) {
          // Confere com o anúncio, conjunto e campanha que a Graph devolveu (o aviso da Meta pode vir sem ad_id).
          const g = lead as { ad_id?: unknown; adset_id?: unknown; campaign_id?: unknown };
          const id = (v: unknown) => (typeof v === "string" || typeof v === "number") && ID_RE.test(String(v)) ? String(v) : null;
          const refs: LeadRefs = { adId: id(g.ad_id) ?? it.adId, adsetId: id(g.adset_id), campaignId: id(g.campaign_id), pageId: it.pageId };
          const again: LeadRoute = await router.route(refs);
          if (!again.ok || again.clientId !== clientId) {
            logLeadRouting(deps.log, { origem: "webhook", leadgenId: it.leadgenId, jobClientId: clientId, refs, formId: it.formId || null, route: again, acao: "pendencia" });
            if (deps.pendency) await deps.pendency({ leadgenId: it.leadgenId, refs, formId: it.formId || null, route: again, origin: "webhook", seenBy: null, now: deps.now() });
            done("roteamento_divergente");
            continue;
          }
          // Gravado com a prova (estado OWNED) calculada agora
          const owned = leadRowFromGraph(lead, { clientId, adAccountId, pageId: it.pageId, formId: it.formId, now: deps.now(), routing: { state: "OWNED", owner: clientId, reason: again.via, epoch } });
          if (owned) row.splice(0, row.length, ...owned);
        }
        const n = await deps.upsertRows(clientId, LEAD_COLS, [row]);
        gravados.set(clientId, (gravados.get(clientId) ?? 0) + n);
        done("gravado");
      } catch (err) {
        await durable("nao_gravado_erro");
        done("falhou", { erro: err instanceof AdsGraphError ? `graph_${err.code ?? err.status}` : "erro_interno" });
      }
    }
    // Um kick por cliente: vários leads no mesmo POST viram um ciclo só do aviso.
    for (const [clientId, rows] of gravados) if (rows > 0) deps.kick({ clientId, rows });
    if (semRegistro) {
      res.status(503).json({ error: "Lead não gravado e sem registro para reprocessar; reenviar.", code: "LEADGEN_RETRY" });
      return;
    }
    res.status(200).json({ ok: true });
  });

  return router;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Deps reais: banco, Graph com token da página e o aviso de lead. */
export function leadgenDeps(): LeadgenDeps {
  return {
    getSecret: () => process.env.META_APP_SECRET_LEADGEN,
    getVerifyToken: () => process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN,
    clientsByPage: async (pageId) => {
      const rows = await prisma.$queryRaw<Array<{ client_id: string }>>(Prisma.sql`
        SELECT client_id FROM ads_adsets WHERE promoted_object->>'page_id' = ${pageId}
        UNION
        SELECT client_id FROM ads_creatives WHERE page_id = ${pageId}`);
      return rows.map((r) => r.client_id);
    },
    adAccountOfAd: async (clientId, adId) =>
      (await prisma.adsAd.findFirst({ where: { clientId, id: adId }, select: { adAccountId: true } }))?.adAccountId ?? null,
    pageAccounts: async (clientId, pageId) => {
      const rows = await prisma.$queryRaw<Array<{ ad_account_id: string }>>(Prisma.sql`
        SELECT ad_account_id FROM ads_adsets WHERE client_id = ${clientId} AND promoted_object->>'page_id' = ${pageId}
        UNION
        SELECT ad_account_id FROM ads_creatives WHERE client_id = ${clientId} AND page_id = ${pageId}`);
      return rows.map((r) => r.ad_account_id);
    },
    fetchLead: (clientId, pageId, leadgenId) => pageGet(clientId, pageId, leadgenId, { fields: LEAD_FIELDS }, { interactive: true }),
    upsertRows: (clientId, cols, rows) => upsertLeadRows(clientId, cols, rows),
    kick: kickLeadNotify,
    router: () => new LeadRouter(dbRoutingLookup),
    pendency: (p) => recordPendency(prisma as never, p),
    epoch: () => readEpoch(),
    sleep,
    now: () => new Date(),
    log: logger,
  };
}
