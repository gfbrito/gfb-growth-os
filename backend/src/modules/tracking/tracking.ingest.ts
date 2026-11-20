/**
 * Coleta pública do snippet do site (D-6): validação pura do que chega em /api/events e
 * /api/checkout-intent (TRK-7, TRK-11, TRK-12, LGPD-3). Sem banco: testado em tracking.ingest.test.ts.
 *
 * - Só eventos de navegador da allowlist. `Purchase` (e outros eventos de dinheiro) nunca vem do
 *   navegador: a venda chega pelo webhook da plataforma, autenticado.
 * - custom_data só com chaves conhecidas e `value` limitado.
 * - UTMs, gclid e fbclid em campos próprios.
 * - E-mail e telefone viram hash antes de gravar; o IP gravado em events_raw é hash
 *   (o IP em claro só vai na fila da Meta, que precisa dele, e no checkout_intent até a venda).
 */
import { createHash, randomBytes } from "node:crypto";
import { buildUserData } from "../capi/capi.userData.js";

/** Eventos aceitos do navegador. Sem Purchase, Subscribe, StartTrial e Donate. */
export const BROWSER_EVENT_ALLOWLIST = [
  "PageView",
  "ViewContent",
  "Search",
  "AddToCart",
  "AddToWishlist",
  "InitiateCheckout",
  "AddPaymentInfo",
  "Lead",
  "CompleteRegistration",
  "Contact",
  "Schedule",
  "SubmitApplication",
] as const;
export type BrowserEventName = (typeof BROWSER_EVENT_ALLOWLIST)[number];

/** Teto de custom_data.value vindo do navegador (R$). Acima disso o evento é recusado. */
export const MAX_BROWSER_VALUE = 100_000;
/** Evento com horário fora desta janela usa a hora do servidor. */
const EVENT_TIME_PAST_MS = 24 * 3600_000;
const EVENT_TIME_FUTURE_MS = 5 * 60_000;

export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "gclid", "fbclid"] as const;
export type Utms = Partial<Record<(typeof UTM_KEYS)[number], string>>;

const KEY_RE = /^[A-Za-z0-9_-]{1,100}$/;
const EVENT_ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const FBP_RE = /^fb\.\d\.\d{10,16}\.\d{1,30}$/;
const FBC_RE = /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{1,450}$/;

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max ? t : null;
};

/** URL http(s) de até 2000 caracteres; qualquer outra coisa → null. */
export function cleanUrl(v: unknown): string | null {
  const s = str(v, 2000);
  return s && /^https?:\/\//i.test(s) ? s : null;
}

export function cleanFbp(v: unknown): string | null {
  const s = str(v, 100);
  return s && FBP_RE.test(s) ? s : null;
}

export function cleanFbc(v: unknown): string | null {
  const s = str(v, 500);
  return s && FBC_RE.test(s) ? s : null;
}

/** UTMs/gclid/fbclid do corpo (objeto `utms`); se faltar, tenta ler da URL da página. */
export function pickUtms(raw: unknown, url?: string | null): Utms {
  const out: Utms = {};
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  for (const k of UTM_KEYS) {
    const v = str(src[k], 300);
    if (v) out[k] = v;
  }
  if (url) {
    try {
      const q = new URL(url).searchParams;
      for (const k of UTM_KEYS) {
        if (out[k]) continue;
        const v = str(q.get(k), 300);
        if (v) out[k] = v;
      }
    } catch {
      /* URL inválida: fica só com o corpo */
    }
  }
  return out;
}

/** custom_data com chaves conhecidas. `value` acima do teto → erro. */
export function sanitizeCustomData(raw: unknown): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  if (src.value !== undefined && src.value !== null && src.value !== "") {
    const n = typeof src.value === "number" ? src.value : Number(String(src.value).replace(",", "."));
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: "custom_data.value inválido" };
    if (n > MAX_BROWSER_VALUE) return { ok: false, error: `custom_data.value acima de ${MAX_BROWSER_VALUE}` };
    out.value = Math.round(n * 100) / 100;
  }
  const currency = str(src.currency, 3);
  if (currency && /^[A-Za-z]{3}$/.test(currency)) out.currency = currency.toUpperCase();
  else if (out.value !== undefined) out.currency = "BRL";
  for (const k of ["content_name", "content_category", "content_type", "search_string", "status"]) {
    const v = str(src[k], 200);
    if (v) out[k] = v;
  }
  if (Array.isArray(src.content_ids)) {
    const ids = src.content_ids.map((x) => str(typeof x === "number" ? String(x) : x, 100)).filter((x): x is string => !!x).slice(0, 50);
    if (ids.length) out.content_ids = ids;
  }
  const items = Number(src.num_items);
  if (Number.isInteger(items) && items > 0 && items <= 10_000) out.num_items = items;
  return { ok: true, data: out };
}

/** Horário do evento informado pelo navegador (ms), se plausível; senão agora. */
export function clampEventTime(raw: unknown, now: Date): Date {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return now;
  const t = now.getTime();
  return n >= t - EVENT_TIME_PAST_MS && n <= t + EVENT_TIME_FUTURE_MS ? new Date(Math.floor(n)) : now;
}

export function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/** IP para guardar no banco: hash (nunca o IP em claro). */
export function hashIp(ip: string | null | undefined): string | null {
  const s = typeof ip === "string" ? ip.trim() : "";
  if (!s) return null;
  return /^[0-9a-f]{64}$/.test(s) ? s : sha256(s);
}

/** E-mail/telefone do navegador só como hash (em/ph), para guardar em events_raw.user_data. */
export function hashedUserData(raw: unknown): Record<string, unknown> {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const email = str(src.email ?? src.em, 320);
  const phone = str(src.phone ?? src.ph, 40);
  if (!email && !phone) return {};
  const u = buildUserData({ email, phone, country: null });
  const out: Record<string, unknown> = {};
  if (u.em) out.em = u.em;
  if (u.ph) out.ph = u.ph;
  return out;
}

export type IngestError = { ok: false; status: number; code: string; error: string };

export interface BrowserEvent {
  pixelKey: string;
  eventName: BrowserEventName;
  eventId: string;
  eventTime: Date;
  url: string | null;
  referrer: string | null;
  fbp: string | null;
  fbc: string | null;
  capiIdx: string | null;
  externalId: string | null;
  customData: Record<string, unknown>;
  /** e-mail/telefone ainda em claro, só para montar o user_data da Meta (já com hash) */
  email: string | null;
  phone: string | null;
  utms: Utms;
}

/** Valida o corpo de POST /api/events. */
export function parseBrowserEvent(body: Record<string, any>, now: Date): { ok: true; event: BrowserEvent } | IngestError {
  const pixelKey = str(body.pixelKey, 100);
  const eventName = str(body.eventName, 50);
  const eventId = str(body.eventId, 100);
  if (!pixelKey || !eventName || !eventId || !KEY_RE.test(pixelKey) || !EVENT_ID_RE.test(eventId)) {
    return { ok: false, status: 400, code: "INVALID_EVENT", error: "pixelKey, eventName e eventId são obrigatórios" };
  }
  if (!(BROWSER_EVENT_ALLOWLIST as readonly string[]).includes(eventName)) {
    return { ok: false, status: 422, code: "EVENT_NOT_ALLOWED", error: `Evento "${eventName}" não é aceito do navegador` };
  }
  const cd = sanitizeCustomData(body.customData);
  if (!cd.ok) return { ok: false, status: 422, code: "INVALID_CUSTOM_DATA", error: cd.error };
  const url = cleanUrl(body.url);
  const ud = body.userData && typeof body.userData === "object" ? body.userData : {};
  const capiIdx = str(body.capiIdx, 100);
  const externalId = str(body.externalId, 100);
  return {
    ok: true,
    event: {
      pixelKey,
      eventName: eventName as BrowserEventName,
      eventId,
      eventTime: clampEventTime(body.eventTime, now),
      url,
      referrer: cleanUrl(body.referrer),
      fbp: cleanFbp(body.fbp),
      fbc: cleanFbc(body.fbc),
      capiIdx: capiIdx && KEY_RE.test(capiIdx) ? capiIdx : null,
      externalId: externalId && KEY_RE.test(externalId) ? externalId : null,
      customData: cd.data,
      email: str(ud.email, 320),
      phone: str(ud.phone, 40),
      utms: pickUtms(body.utms, url),
    },
  };
}

export interface CheckoutIntentInput {
  capiIdx: string;
  pixelKey: string;
  fbp: string | null;
  fbc: string | null;
  externalId: string | null;
  landingUrl: string | null;
  checkoutUrl: string | null;
  utms: Utms;
}

/** Valida o corpo de POST /api/checkout-intent. */
export function parseCheckoutIntent(body: Record<string, any>): { ok: true; intent: CheckoutIntentInput } | IngestError {
  const capiIdx = str(body.capiIdx, 100);
  const pixelKey = str(body.pixelKey, 100);
  if (!capiIdx || !pixelKey || !KEY_RE.test(capiIdx) || !KEY_RE.test(pixelKey)) {
    return { ok: false, status: 400, code: "INVALID_INTENT", error: "capiIdx e pixelKey são obrigatórios" };
  }
  const externalId = str(body.externalId, 100);
  const landingUrl = cleanUrl(body.landingUrl);
  return {
    ok: true,
    intent: {
      capiIdx,
      pixelKey,
      fbp: cleanFbp(body.fbp),
      fbc: cleanFbc(body.fbc),
      externalId: externalId && KEY_RE.test(externalId) ? externalId : null,
      landingUrl,
      checkoutUrl: cleanUrl(body.checkoutUrl),
      utms: pickUtms(body.utms, landingUrl),
    },
  };
}

/** Chave pública do pixel (vai no snippet): "px_" + 18 caracteres aleatórios. */
export function generatePixelKey(): string {
  return `px_${randomBytes(14).toString("base64url").slice(0, 18)}`;
}

/** Token mascarado para a tela: só os 4 últimos. */
export function maskToken(t: string | null | undefined): string | null {
  const s = (t ?? "").trim();
  if (!s) return null;
  return s.length <= 8 ? "••••" : `••••${s.slice(-4)}`;
}

/** Base pública do snippet e da coleta: PUBLIC_BASE_URL, senão API_BASE_URL. */
export function trackingBaseUrl(env: { PUBLIC_BASE_URL?: string; API_BASE_URL?: string }): string {
  return (env.PUBLIC_BASE_URL || env.API_BASE_URL || "").replace(/\/+$/, "");
}

/** Tag pronta para colar no <head> do site do cliente. */
export function snippetTag(base: string, pixelKey: string): string {
  return `<script async src="${base}/s/${pixelKey}.js"></script>`;
}
