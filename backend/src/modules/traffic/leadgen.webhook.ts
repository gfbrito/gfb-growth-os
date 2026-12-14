/**
 * Webhook leadgen da Meta (V2a/b): grava o lead novo na hora, sem esperar a busca de 5 min.
 *
 * POST: HMAC antes de tudo, cliente pela página, busca do lead pelo id (até 3 tentativas),
 * gravação por upsertLeadRows (mesmo caminho da busca) e um kick do aviso por cliente.
 * Responde 200 no fim, mesmo com item que falhou: o lead fica para a busca de 5 min.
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
    for (const it of items) {
      const ti = Date.now();
      const base = { tipo: "leadgen_webhook", origem: "webhook", leadgen_id: it.leadgenId };
      let clientId: string | null = null;
      let tentativas = 0;
      const done = (resultado: string, extra: Record<string, unknown> = {}) => {
        const entry = { ...base, clientId, resultado, tentativas, ms: Date.now() - ti, ...extra };
        if (resultado === "gravado") deps.log.info(entry, "Webhook leadgen: lead gravado");
        else deps.log.warn(entry, "Webhook leadgen: lead não gravado, fica para a busca");
      };
      try {
        if (Date.now() - t0 > POST_BUDGET_MS) {
          done("sem_tempo");
          continue;
        }
        let clients = clientsCache.get(it.pageId);
        if (!clients) clientsCache.set(it.pageId, (clients = await deps.clientsByPage(it.pageId)));
        if (clients.length === 0) {
          done("pagina_sem_cliente");
          continue;
        }
        if (clients.length > 1) {
          done("pagina_em_varios_clientes", { clientes: clients.length });
          continue;
        }
        clientId = clients[0];
        let adAccountId = it.adId ? await deps.adAccountOfAd(clientId, it.adId) : null;
        if (!adAccountId) {
          const accs = await deps.pageAccounts(clientId, it.pageId);
          if (accs.length !== 1) {
            done("conta_incerta", { contas: accs.length });
            continue;
          }
          adAccountId = accs[0];
        }
        const r = await fetchWithRetry(deps, clientId, it, t0);
        tentativas = r.tentativas;
        if (!r.lead) {
          done("falhou", { erro: r.erro });
          continue;
        }
        const row = leadRowFromGraph(r.lead, { clientId, adAccountId, pageId: it.pageId, formId: it.formId, now: deps.now() });
        if (!row || row[1] !== it.leadgenId) {
          done("falhou", { erro: "lead_invalido" });
          continue;
        }
        const n = await deps.upsertRows(clientId, LEAD_COLS, [row]);
        gravados.set(clientId, (gravados.get(clientId) ?? 0) + n);
        done("gravado");
      } catch (err) {
        done("falhou", { erro: err instanceof AdsGraphError ? `graph_${err.code ?? err.status}` : "erro_interno" });
      }
    }
    // Um kick por cliente: vários leads no mesmo POST viram um ciclo só do aviso.
    for (const [clientId, rows] of gravados) if (rows > 0) deps.kick({ clientId, rows });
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
    sleep,
    now: () => new Date(),
    log: logger,
  };
}
