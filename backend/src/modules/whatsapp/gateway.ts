/**
 * Gateway de WhatsApp: uma interface, dois adaptadores (EvoGo e Evolution API v2), escolhido por configuração.
 *
 * Configuração (por organização, app_settings "whatsapp.gateway", editada só por OWNER):
 *   { provider: "evogo" | "evolution", url, token, instanceKey? }
 *   - evogo:     POST {url}/send/text, cabeçalho apikey = token da instância (o token define o chip).
 *                GET {url}/instance/status informa se o chip está conectado; `instanceKey` diz a qual chip
 *                (whatsapp_instances.instance_key) esse token corresponde. Sem ele, o status fica manual.
 *                Só envia texto; mídia e criar/alterar/listar grupos não são suportados por este adaptador.
 *   - evolution: Evolution API v2, cabeçalho apikey = chave global; o chip é o instanceKey do lançamento/conversa.
 *                Mídia: POST /message/sendMedia (imagem, vídeo, documento) e /message/sendWhatsAppAudio (áudio).
 * Sem linha em app_settings, vale EVOLUTION_API_URL + EVOLUTION_API_KEY do ambiente (provider evolution).
 * Sem nenhum dos dois: null = "WhatsApp não configurado" (ninguém marca envio como feito).
 *
 * É separado do canal do aviso de novo lead (leadNotify.whatsapp): aquele chip só fala com a equipe/cliente.
 */
import { env } from "../../config/env.js";
import { prisma } from "../../services/db.js";
import { GatewaySemOrganizacaoError, GATEWAY_KEY, evoGoTokenFor, resolveGatewayConfigCom, type EnvGateway, type GatewayConfig, type GatewayProvider } from "./gatewayConfig.js";
import { loadChipTokens } from "./chipToken.js";

// Parte pura (sem env.ts nem banco) mora em gatewayConfig.ts; daqui segue exportada como antes.
export { GatewaySemOrganizacaoError, GATEWAY_KEY, evoGoTokenFor, gatewayConfigReady, parseGatewayConfig, type GatewayConfig, type GatewayProvider } from "./gatewayConfig.js";
export const GATEWAY_TIMEOUT_MS = 30_000;

/** Estado do chip informado pelo gateway (sem QUARANTINED: esse é decisão do Growth OS). */
export type ChipState = "CONNECTED" | "DISCONNECTED" | "QR_READY";
export interface ChipStatus {
  state: ChipState;
  detail: string;
}

export interface GroupInfo {
  jid: string;
  name: string;
  memberCount: number | null;
}
export type GroupChange =
  | { kind: "subject"; value: string }
  | { kind: "description"; value: string }
  | { kind: "picture"; value: string }
  | { kind: "announce"; value: boolean };

export type MediaKind = "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT";
export const MEDIA_KINDS: readonly MediaKind[] = ["IMAGE", "VIDEO", "AUDIO", "DOCUMENT"];
export const isMediaKind = (v: unknown): v is MediaKind => typeof v === "string" && (MEDIA_KINDS as readonly string[]).includes(v);

/** Recusa clara da EvoGo para mídia (usada também na hora de agendar). */
export const EVOGO_NO_MEDIA =
  "A EvoGo configurada só envia texto pelo Growth OS: imagem, vídeo, áudio e documento precisam da Evolution API. Envie como texto (com o link) ou troque o gateway.";

export interface WhatsAppGateway {
  readonly provider: GatewayProvider;
  sendText(instanceKey: string, to: string, text: string): Promise<{ providerMessageId: string | null }>;
  sendMedia(instanceKey: string, to: string, media: { kind: MediaKind; url: string; caption: string }): Promise<{ providerMessageId: string | null }>;
  createGroup(instanceKey: string, subject: string, description: string): Promise<{ jid: string; inviteUrl: string | null }>;
  listGroups(instanceKey: string): Promise<GroupInfo[]>;
  updateGroup(instanceKey: string, jid: string, change: GroupChange): Promise<void>;
  /** Estado do chip no gateway (somente leitura). Lança se a resposta não for compreendida. */
  getStatus(instanceKey: string): Promise<ChipStatus>;
  /** 1.2-b: o gateway tem como enviar por este chip? Ausente = qualquer chip (como antes). */
  servesChip?(instanceKey: string): boolean;
}

/** O gateway não faz esta operação: não é falha passageira (não adianta tentar de novo). */
export class GatewayUnsupportedError extends Error {}

/** 1.2-b: chip sem token próprio na EvoGo. Se escapar do executor, vira NOT_SENT sem contar falha no chip. */
export class ChipSemTokenError extends GatewayUnsupportedError {
  constructor() {
    super("o chip não tem token próprio na EvoGo");
    this.name = "ChipSemTokenError";
  }
}

/** WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED=1: a EvoGo envia com o token do chip da linha. */
export const evoGoTokenByChipEnabled = () => process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED === "1";

/**
 * Classe do erro do provedor (0.8). RECIPIENT: o número foi recusado (400 ou 422).
 * TIMEOUT: tempo esgotado ou rede sem resposta. OTHER: status fora da tabela.
 */
export type ProviderErrorKind = "RECIPIENT" | "AUTH_OR_CONFIG" | "RATE" | "SERVER" | "TIMEOUT" | "OTHER";

export function providerErrorKind(status: number): ProviderErrorKind {
  if (status === 400 || status === 422) return "RECIPIENT";
  if (status === 401 || status === 403 || status === 404) return "AUTH_OR_CONFIG";
  if (status === 429) return "RATE";
  if (status >= 500 && status <= 599) return "SERVER";
  return "OTHER";
}

/** Erro de chamada ao provedor. A `message` é a mesma de antes (quem trata Error genérico não muda). */
export class ProviderSendError extends Error {
  constructor(message: string, readonly status: number | null, readonly kind: ProviderErrorKind, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ProviderSendError";
  }
}

/**
 * EvoGo GET /instance/status (formato confirmado no ambiente):
 *   {"data":{"Connected":true,"LoggedIn":true,"Name":"..."},"message":"success"}
 * Connected+LoggedIn = conectado; Connected sem LoggedIn = aguardando o pareamento (QR); senão desconectado.
 */
export function parseEvoGoStatus(body: unknown): ChipStatus {
  const data = (body as { data?: unknown } | null)?.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object" || typeof data.Connected !== "boolean") {
    throw new Error("EvoGo: resposta de status não reconhecida");
  }
  const loggedIn = data.LoggedIn === true;
  if (data.Connected && loggedIn) return { state: "CONNECTED", detail: "conectado" };
  if (data.Connected) return { state: "QR_READY", detail: "aguardando pareamento" };
  return { state: "DISCONNECTED", detail: "desconectado" };
}

/** Evolution v2 GET /instance/connectionState/<instância>: { instance: { state: open|connecting|close } }. */
export function parseEvolutionState(body: unknown): ChipStatus {
  const b = (body ?? {}) as Record<string, unknown>;
  const inst = b.instance as Record<string, unknown> | undefined;
  const state = String(inst?.state ?? b.state ?? "").toLowerCase();
  if (state === "open") return { state: "CONNECTED", detail: "conectado" };
  if (state === "connecting") return { state: "QR_READY", detail: "conectando / aguardando pareamento" };
  if (state === "close" || state === "closed") return { state: "DISCONNECTED", detail: "desconectado" };
  throw new Error("Evolution: estado da instância não reconhecido");
}

/** O gateway informa o status deste chip? EvoGo: só o chip do token (instanceKey); Evolution: qualquer um. */
export function gatewayReportsStatusFor(cfg: GatewayConfig | null | undefined, instanceKey: string): boolean {
  if (!cfg) return false;
  return cfg.provider === "evolution" || (!!cfg.instanceKey && cfg.instanceKey === instanceKey);
}

/** Configuração efetiva: a da organização; sem ela, a Evolution do ambiente; senão null. */
export function resolveGatewayConfig(
  stored: unknown,
  envCfg: EnvGateway = { url: env.EVOLUTION_API_URL, key: env.EVOLUTION_API_KEY },
): GatewayConfig | null {
  return resolveGatewayConfigCom(stored, envCfg);
}

function exigeOrganizacao(organizationId: unknown): asserts organizationId is string {
  if (typeof organizationId !== "string" || !organizationId.trim()) throw new GatewaySemOrganizacaoError();
}

export async function loadGatewayConfig(organizationId: string, opts: { withChipTokens?: boolean } = {}): Promise<GatewayConfig | null> {
  exigeOrganizacao(organizationId);
  const row = await prisma.appSetting.findUnique({
    where: { organizationId_key: { organizationId, key: GATEWAY_KEY } },
  });
  return gatewayConfigWithChipTokens(resolveGatewayConfig(row?.value), opts, () => loadChipTokens(prisma, organizationId));
}

/** Só busca tokens quando o chamador vai usá-los. */
export async function gatewayConfigWithChipTokens(
  cfg: GatewayConfig | null,
  opts: { withChipTokens?: boolean },
  load: () => Promise<Record<string, string>>,
): Promise<GatewayConfig | null> {
  if (!opts.withChipTokens || !cfg || cfg.provider !== "evogo" || !evoGoTokenByChipEnabled()) return cfg;
  return { ...cfg, chipTokens: await load() };
}

export async function loadGateway(organizationId: string): Promise<WhatsAppGateway | null> {
  const cfg = await loadGatewayConfig(organizationId, { withChipTokens: true });
  return cfg ? createGateway(cfg) : null;
}

export function createGateway(cfg: GatewayConfig, fetchFn: typeof fetch = fetch): WhatsAppGateway {
  return cfg.provider === "evolution" ? evolutionGateway(cfg, fetchFn) : evoGoGateway(cfg, fetchFn);
}

/** Nome do arquivo para documento: último trecho do caminho da URL (ou "documento"). Pura. */
export function mediaFileName(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
    return last.replace(/[^\w.\- ]+/g, "").slice(0, 100) || "documento";
  } catch {
    return "documento";
  }
}

/** Telefone só com dígitos; JID de grupo (…@g.us) fica como está. */
export function gatewayNumber(to: string): string {
  return /@g\.us$/i.test(to) ? to : to.replace(/\D/g, "");
}

async function call(fetchFn: typeof fetch, label: string, url: string, token: string, init: { method: string; body?: unknown }) {
  let r: Response;
  try {
    r = await fetchFn(url, {
      method: init.method,
      headers: { "Content-Type": "application/json", apikey: token },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
    });
  } catch (err) {
    // Sem resposta (tempo esgotado ou rede): mesma mensagem de antes
    throw new ProviderSendError(String((err as Error)?.message ?? err), null, "TIMEOUT", { cause: err });
  }
  const text = await r.text().catch(() => "");
  if (!r.ok) throw new ProviderSendError(`${label} ${r.status}: ${text.slice(0, 200)}`, r.status, providerErrorKind(r.status));
  try {
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function pickId(body: Record<string, unknown>): string | null {
  const key = body.key as Record<string, unknown> | undefined;
  const data = body.data as Record<string, unknown> | undefined;
  const dataKey = data?.key as Record<string, unknown> | undefined;
  const id = key?.id ?? dataKey?.id ?? body.id ?? data?.id ?? body.messageId ?? data?.messageId;
  return typeof id === "string" && id ? id.slice(0, 200) : null;
}

function evoGoGateway(cfg: GatewayConfig, fetchFn: typeof fetch): WhatsAppGateway {
  const unsupported = (what: string) =>
    Promise.reject(new GatewayUnsupportedError(`A EvoGo configurada não ${what} pelo Growth OS (use a Evolution API ou faça no WhatsApp e vincule)`));
  return {
    provider: "evogo",
    ...(cfg.chipTokens ? { servesChip: (instanceKey: string) => evoGoTokenFor(cfg, instanceKey) !== null } : {}),
    async sendText(instanceKey, to, text) {
      const token = evoGoTokenFor(cfg, instanceKey);
      if (token === null) throw new ChipSemTokenError();
      const body = await call(fetchFn, "EvoGo", `${cfg.url}/send/text`, token, {
        method: "POST",
        body: { number: gatewayNumber(to), text },
      });
      return { providerMessageId: pickId(body) };
    },
    sendMedia: () => Promise.reject(new GatewayUnsupportedError(EVOGO_NO_MEDIA)),
    createGroup: () => unsupported("cria grupos"),
    listGroups: () => unsupported("lista grupos"),
    updateGroup: () => unsupported("altera grupos"),
    async getStatus(instanceKey) {
      const token = evoGoTokenFor(cfg, instanceKey);
      if (token === null) throw new ChipSemTokenError();
      return parseEvoGoStatus(await call(fetchFn, "EvoGo", `${cfg.url}/instance/status`, token, { method: "GET" }));
    },
  };
}

function evolutionGateway(cfg: GatewayConfig, fetchFn: typeof fetch): WhatsAppGateway {
  const inst = (k: string) => encodeURIComponent(k);
  const q = (jid: string) => `groupJid=${encodeURIComponent(jid)}`;
  return {
    provider: "evolution",
    async sendText(instanceKey, to, text) {
      const body = await call(fetchFn, "Evolution", `${cfg.url}/message/sendText/${inst(instanceKey)}`, cfg.token, {
        method: "POST",
        body: { number: gatewayNumber(to), text },
      });
      return { providerMessageId: pickId(body) };
    },
    async sendMedia(instanceKey, to, media) {
      const number = gatewayNumber(to);
      const body =
        media.kind === "AUDIO"
          ? await call(fetchFn, "Evolution", `${cfg.url}/message/sendWhatsAppAudio/${inst(instanceKey)}`, cfg.token, {
              method: "POST",
              body: { number, audio: media.url },
            })
          : await call(fetchFn, "Evolution", `${cfg.url}/message/sendMedia/${inst(instanceKey)}`, cfg.token, {
              method: "POST",
              body: {
                number,
                mediatype: media.kind.toLowerCase(),
                media: media.url,
                caption: media.caption,
                ...(media.kind === "DOCUMENT" ? { fileName: mediaFileName(media.url) } : {}),
              },
            });
      return { providerMessageId: pickId(body) };
    },
    async createGroup(instanceKey, subject, description) {
      const body = await call(fetchFn, "Evolution", `${cfg.url}/group/create/${inst(instanceKey)}`, cfg.token, {
        method: "POST",
        body: { subject, description, participants: [] },
      });
      const jid = String(body.id ?? (body.groupMetadata as Record<string, unknown> | undefined)?.id ?? "");
      if (!/@g\.us$/.test(jid)) throw new Error("Evolution: resposta sem o ID do grupo criado");
      let inviteUrl: string | null = null;
      try {
        const inv = await call(fetchFn, "Evolution", `${cfg.url}/group/inviteCode/${inst(instanceKey)}?${q(jid)}`, cfg.token, { method: "GET" });
        const u = String(inv.inviteUrl ?? "");
        inviteUrl = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/.test(u) ? u : null;
      } catch {
        inviteUrl = null; // grupo existe; sem link ele fica pausado até alguém vincular o convite
      }
      return { jid, inviteUrl };
    },
    async listGroups(instanceKey) {
      const r = await fetchFn(`${cfg.url}/group/fetchAllGroups/${inst(instanceKey)}?getParticipants=false`, {
        headers: { apikey: cfg.token },
        signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`Evolution ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
      const list = (await r.json().catch(() => [])) as unknown;
      if (!Array.isArray(list)) return [];
      return list
        .map((g) => g as Record<string, unknown>)
        .filter((g) => typeof g.id === "string" && /@g\.us$/.test(g.id as string))
        .map((g) => ({
          jid: g.id as string,
          name: String(g.subject ?? g.id).slice(0, 200),
          memberCount: typeof g.size === "number" ? g.size : null,
        }));
    },
    async getStatus(instanceKey) {
      return parseEvolutionState(
        await call(fetchFn, "Evolution", `${cfg.url}/instance/connectionState/${inst(instanceKey)}`, cfg.token, { method: "GET" }),
      );
    },
    async updateGroup(instanceKey, jid, change) {
      const base = `${cfg.url}/group`;
      const i = inst(instanceKey);
      if (change.kind === "subject") {
        await call(fetchFn, "Evolution", `${base}/updateGroupSubject/${i}?${q(jid)}`, cfg.token, { method: "POST", body: { subject: change.value } });
      } else if (change.kind === "description") {
        await call(fetchFn, "Evolution", `${base}/updateGroupDescription/${i}?${q(jid)}`, cfg.token, { method: "POST", body: { description: change.value } });
      } else if (change.kind === "picture") {
        await call(fetchFn, "Evolution", `${base}/updateGroupPicture/${i}?${q(jid)}`, cfg.token, { method: "POST", body: { image: change.value } });
      } else {
        await call(fetchFn, "Evolution", `${base}/updateSetting/${i}?${q(jid)}`, cfg.token, {
          method: "POST",
          body: { action: change.value ? "announcement" : "not_announcement" },
        });
      }
    },
  };
}
