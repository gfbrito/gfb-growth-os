/**
 * Web Push: validação pura (sem banco, sem rede) da inscrição enviada pelo navegador, das preferências
 * e do payload que vai ao service worker. Testada em push.test.ts.
 */

/** Eventos que geram push. A ordem é a da tela de preferências. */
export const PUSH_EVENTS = ["lead_novo", "alerta_conta", "metrica_ruim", "tarefa_atribuida", "aprovacao_pendente", "relatorio_disponivel", "mensagem_recebida"] as const;
export type PushEvent = (typeof PUSH_EVENTS)[number];
export type PushEventPrefs = Record<PushEvent, boolean>;

export function isPushEvent(v: unknown): v is PushEvent {
  return typeof v === "string" && (PUSH_EVENTS as readonly string[]).includes(v);
}

/** Payload JSON lido pelo service worker (sw.js): { title, body, url, tag, badge? }. */
export interface PushPayload {
  title: string;
  body: string;
  /** Caminho dentro do app ("/?client=...&view=..."); nunca URL externa. */
  url: string;
  /** Mesma tag substitui a notificação anterior no aparelho. */
  tag: string;
  badge?: number;
}

/** Serviços de push conhecidos. Host exato ou sufixo (".push.apple.com" casa "api.push.apple.com"). */
const PUSH_HOSTS_EXACT = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

export function isKnownPushHost(host: string): boolean {
  const h = host.toLowerCase();
  if (PUSH_HOSTS_EXACT.has(h)) return true;
  return PUSH_HOST_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length);
}

export const MAX_ENDPOINT_LEN = 2048;
export const MAX_DEVICE_LABEL_LEN = 80;

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/** Decodifica base64url (ou base64 padrão) estrito. null = inválido. */
function b64urlBytes(v: unknown, max: number): Buffer | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/\+/g, "-").replace(/\//g, "_");
  if (!s || s.length > max || !B64URL.test(s)) return null;
  return Buffer.from(s.replace(/=+$/, ""), "base64url");
}

export interface ValidSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel: string | null;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Corpo do POST /api/push/subscriptions: { subscription: { endpoint, keys: { p256dh, auth } }, deviceLabel? }.
 * - endpoint https, sem usuário/senha nem porta, host de um serviço de push conhecido (evita SSRF: o servidor
 *   faz POST nesse endereço);
 * - p256dh = chave pública P-256 não comprimida (65 bytes, começa com 0x04); auth = 16 bytes.
 */
export function parseSubscriptionBody(body: unknown): ParseResult<ValidSubscription> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const sub = (b.subscription && typeof b.subscription === "object" ? b.subscription : null) as Record<string, unknown> | null;
  if (!sub) return { ok: false, error: "Inscrição ausente" };
  const endpoint = typeof sub.endpoint === "string" ? sub.endpoint.trim() : "";
  if (!endpoint || endpoint.length > MAX_ENDPOINT_LEN) return { ok: false, error: "Endereço de push inválido" };
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, error: "Endereço de push inválido" };
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    return { ok: false, error: "Endereço de push inválido" };
  }
  if (!isKnownPushHost(url.hostname)) return { ok: false, error: "Serviço de push não suportado" };

  const keys = (sub.keys && typeof sub.keys === "object" ? sub.keys : {}) as Record<string, unknown>;
  const p = b64urlBytes(keys.p256dh, 200);
  if (!p || p.length !== 65 || p[0] !== 0x04) return { ok: false, error: "Chave do aparelho inválida" };
  const a = b64urlBytes(keys.auth, 64);
  if (!a || a.length !== 16) return { ok: false, error: "Chave do aparelho inválida" };

  let deviceLabel: string | null = null;
  if (b.deviceLabel !== undefined && b.deviceLabel !== null) {
    if (typeof b.deviceLabel !== "string") return { ok: false, error: "Nome do aparelho inválido" };
    deviceLabel = b.deviceLabel.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_DEVICE_LABEL_LEN) || null;
  }
  return { ok: true, value: { endpoint: url.toString(), p256dh: p.toString("base64url"), auth: a.toString("base64url"), deviceLabel } };
}

/** Nome do aparelho a partir do User-Agent, quando o navegador não manda um. */
export function deviceLabelFromUserAgent(ua: string | null | undefined): string | null {
  const s = String(ua ?? "");
  if (!s) return null;
  const os = /iPhone/.test(s) ? "iPhone" : /iPad/.test(s) ? "iPad" : /Android/.test(s) ? "Android" : /Mac OS X|Macintosh/.test(s) ? "Mac" : /Windows/.test(s) ? "Windows" : /Linux/.test(s) ? "Linux" : null;
  const br = /Edg\//.test(s) ? "Edge" : /Firefox\//.test(s) ? "Firefox" : /(Chrome|CriOS)\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : null;
  if (!os && !br) return null;
  return [os, br].filter(Boolean).join(" · ");
}

/** Preferências gravadas (jsonb) → todos os eventos, ausente = ligado. */
export function readEventPrefs(v: unknown): PushEventPrefs {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  return Object.fromEntries(PUSH_EVENTS.map((e) => [e, o[e] !== false])) as PushEventPrefs;
}

/** client_ids gravado (jsonb): array de ids ou null (= todos os clientes). */
export function readClientIds(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return [...new Set(v.filter((x): x is string => typeof x === "string" && x !== ""))];
}

export const MAX_PREF_CLIENTS = 500;

/** Corpo do PUT /api/push/preferences: { events: { <evento>: boolean }, clientIds: string[] | null }. */
export function parsePreferencesBody(body: unknown): ParseResult<{ events: PushEventPrefs; clientIds: string[] | null }> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const ev = (b.events && typeof b.events === "object" && !Array.isArray(b.events) ? b.events : null) as Record<string, unknown> | null;
  if (!ev) return { ok: false, error: "Preferências inválidas" };
  for (const [k, v] of Object.entries(ev)) {
    if (!isPushEvent(k)) return { ok: false, error: `Evento desconhecido: ${k.slice(0, 40)}` };
    if (typeof v !== "boolean") return { ok: false, error: "Preferências inválidas" };
  }
  let clientIds: string[] | null = null;
  if (b.clientIds !== undefined && b.clientIds !== null) {
    if (!Array.isArray(b.clientIds) || b.clientIds.length > MAX_PREF_CLIENTS) return { ok: false, error: "Lista de clientes inválida" };
    if (!b.clientIds.every((x) => typeof x === "string" && x.length > 0 && x.length <= 64)) return { ok: false, error: "Lista de clientes inválida" };
    clientIds = [...new Set(b.clientIds as string[])];
  }
  return { ok: true, value: { events: readEventPrefs(ev), clientIds } };
}

/** Caminho interno ("/...", nunca "//" nem "/\\") ou URL https sem credenciais. */
export function isAllowedPushUrl(v: unknown): v is string {
  if (typeof v !== "string" || !v || v.length > 500) return false;
  if (v.startsWith("/")) return !v.startsWith("//") && !v.startsWith("/\\") && !/[\u0000-\u001f\s]/.test(v);
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Normaliza o payload: textos curtos (limite do serviço de push ~4 KB) e url só interna. */
export function normalizePayload(p: PushPayload): PushPayload {
  const url = isAllowedPushUrl(p.url) ? p.url.slice(0, 500) : "/";
  const out: PushPayload = {
    title: clip(String(p.title ?? "").trim() || "Growth OS", 120),
    body: clip(String(p.body ?? "").trim(), 400),
    url,
    tag: clip(String(p.tag ?? "").trim() || "growthos", 100),
  };
  if (typeof p.badge === "number" && Number.isFinite(p.badge) && p.badge >= 0) out.badge = Math.floor(p.badge);
  return out;
}

/**
 * Caminhos do app usados nos pushes (link de entrada lido por frontend/src/App.tsx → parseEntryLink):
 * "/?view=notificacoes|tarefas|notificacoes-personalizadas" e "/?cliente=<id>&aba=<aba>[&sub=<subaba>]",
 * com aba = dashboard | organic | traffic | tasks | reports | crm | whatsapp | media.
 */
const portal = (clientId: string, aba: string, sub?: string) =>
  `/?cliente=${encodeURIComponent(clientId)}&aba=${aba}${sub ? `&sub=${encodeURIComponent(sub)}` : ""}`;
export const pushUrls = {
  notifications: () => "/?view=notificacoes",
  customNotifications: () => "/?view=notificacoes-personalizadas",
  trafficLeads: (clientId: string) => portal(clientId, "traffic", "leads"),
  trafficOverview: (clientId: string) => portal(clientId, "traffic", "visao_geral"),
  trafficStatus: (clientId: string) => portal(clientId, "traffic", "status"),
  organic: (clientId: string) => portal(clientId, "organic"),
  reports: (clientId: string, _mes?: string | null) => portal(clientId, "reports"),
  /** Tarefa de cliente abre o portal dele na aba Tarefas; tarefa interna, a tela Tarefas da agência. */
  task: (_taskId: string, clientId?: string | null) => (clientId ? portal(clientId, "tasks") : "/?view=tarefas"),
  /** 3.5: abre WhatsApp > Chat na conversa (frontend/src/nav.ts, parâmetro conversa). */
  conversation: (clientId: string, conversationId: string) => `${portal(clientId, "whatsapp")}&conversa=${encodeURIComponent(conversationId)}`,
};
