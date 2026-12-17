/**
 * Peças puras da porta EvoGo (1.5-evogo-p). Sem rota, sem banco e sem log.
 * Corpo da EvoGo: { event, data, instanceToken, instanceId, instanceName }, com `data` = evento do whatsmeow.
 * O cliente sai da conta do chip, nunca do corpo (L1009). Chip sem conta ou AGENCY_SHARED vira `ignorado` (D111 provisória = b).
 */
import { dedupeKey } from "./dedupeKey.js";
import { pediuSaidaWhatsapp, tipoDaMensagemWhatsapp } from "../whatsapp/optout.js";

export interface ChipDaUrl {
  instanceKey: string;
  providerInstanceId?: string | null;
}

export interface ContaDoChip {
  id: string;
  external_id: string;
  client_id: string | null;
  organization_id: string;
  scope: string;
  active_since?: Date;
}

export interface EvogoItem {
  channel: "whatsapp";
  channelAccountId: string | null;
  externalAccountId: string;
  senderExternalId: string | null;
  clientId: string | null;
  organizationId: string | null;
  scope: "CLIENT" | "UNKNOWN";
  kind: string;
  dedupeKey: string;
  state: "recebido" | "ignorado";
  optoutCandidate: boolean;
  providerAt: Date | null;
  fromMe: boolean;
  grupo: boolean;
}

export interface Ignorado {
  evento: string;
  motivo: "nao_usado" | "malformado" | "grupo";
}

type Parsed = Pick<EvogoItem, "senderExternalId" | "kind" | "dedupeKey" | "optoutCandidate" | "providerAt" | "fromMe" | "grupo">;

const SEGREDOS = new Set(["instancetoken", "apikey", "token", "access_token", "accesstoken", "authorization"]);
const EVENTO_RE = /^[A-Za-z]{1,40}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const ESTADO_RE = /^[A-Za-z_-]{1,32}$/;
const TELEFONE_RE = /^\d{8,15}$/;
const SERVIDORES_GRUPO = new Set(["g.us", "broadcast", "newsletter"]);

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const texto = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * Cópia profunda sem `instanceToken`, `apikey` e `token` (qualquer caixa, qualquer nível). Regra da 1.5a.
 * Feita por JSON: `__proto__` do corpo vira chave comum e não troca protótipo.
 */
export function limparSegredos<T>(body: T): T {
  if (body === undefined) return body;
  return JSON.parse(JSON.stringify(body), (k, v) => (SEGREDOS.has(k.toLowerCase()) ? undefined : v));
}

/** Só lê; quem compara com o token do chip é a rota (1.5-evogo). */
export function tokenDoCorpo(body: unknown): string | null {
  return isObj(body) && typeof body.instanceToken === "string" && body.instanceToken ? body.instanceToken : null;
}

/** A URL global da EvoGo pode trazer evento de outro chip, inclusive do Grupos (D26): esse é descartado. */
export function eventoDoChip(body: unknown, chip: ChipDaUrl): boolean {
  if (!isObj(body) || !chip) return false;
  const nome = texto(body.instanceName);
  const id = texto(body.instanceId);
  if (nome && chip.instanceKey && nome === chip.instanceKey) return true;
  return Boolean(id && chip.providerInstanceId && id === chip.providerInstanceId);
}

function nomeDoEvento(body: unknown): string {
  const e = isObj(body) ? texto(body.event) : "";
  return EVENTO_RE.test(e) ? e : "desconhecido";
}

function quando(v: unknown): Date | null {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) || d.getTime() <= 0 ? null : d;
}

/** JID do whatsmeow: `usuario[:aparelho]@servidor`. */
function jid(v: unknown): { usuario: string; servidor: string } | null {
  const s = texto(v);
  const at = s.lastIndexOf("@");
  if (at <= 0) return null;
  return { usuario: s.slice(0, at).split(/[:.]/)[0] ?? "", servidor: s.slice(at + 1) };
}

function telefone(v: unknown): string | null {
  const j = jid(v);
  return j && j.servidor === "s.whatsapp.net" && TELEFONE_RE.test(j.usuario) ? j.usuario : null;
}

/** Contato da conversa. Grupo e lista de transmissão não têm contato. Em `@lid` o número vem do campo Alt. */
function contato(fonte: Record<string, any>, fromMe: boolean): { sender: string | null; grupo: boolean } | null {
  const chat = jid(fonte.Chat);
  if (!chat) return null;
  if (SERVIDORES_GRUPO.has(chat.servidor)) return { sender: null, grupo: true };
  // No eco o SenderAlt é o próprio chip; o contato é o destinatário.
  if (chat.servidor === "lid") return { sender: telefone(fromMe ? fonte.RecipientAlt : fonte.SenderAlt), grupo: false };
  return { sender: telefone(fonte.Chat), grupo: false };
}

function idDoProvedor(v: unknown): string | null {
  return typeof v === "string" && ID_RE.test(v) ? v : null;
}

function deMensagem(data: Record<string, any>, account: string): Parsed | null {
  const info = data.Info;
  if (!isObj(info)) return null;
  const fromMe = info.IsFromMe === true;
  const c = contato(info, fromMe);
  if (!c) return null;
  const kind = fromMe ? "echo" : "message";
  const providerAt = quando(info.Timestamp);
  const key = dedupeKey({ kind, providerId: idDoProvedor(info.ID), account, providerAt });
  if (!key) return null;
  const msg = isObj(data.Message) ? data.Message : {};
  const corpoTexto = texto(msg.conversation) || (isObj(msg.extendedTextMessage) ? texto(msg.extendedTextMessage.text) : "");
  const optout = !fromMe && !c.grupo && pediuSaidaWhatsapp(corpoTexto);
  // 1.10b-1: SIM e ENTRAR ganham tipo próprio só com a chave ligada; a chave de deduplicação não muda.
  const tipo = !fromMe && !c.grupo && !optout ? tipoDaMensagemWhatsapp(corpoTexto) : kind;
  return { senderExternalId: c.sender, kind: tipo, dedupeKey: key, optoutCandidate: optout, providerAt, fromMe, grupo: c.grupo };
}

/** whatsmeow manda Type vazio para entregue; a EvoGo põe o nome no `state` do topo. */
function estadoDoRecibo(body: Record<string, any>, data: Record<string, any>): string | null {
  const s = texto(body.state);
  if (ESTADO_RE.test(s)) return s;
  if (data.Type === "") return "Delivered";
  const t = texto(data.Type);
  return ESTADO_RE.test(t) ? t : null;
}

function deRecibo(body: Record<string, any>, data: Record<string, any>, account: string, ignorados: Ignorado[]): Parsed[] {
  const ids: unknown[] = Array.isArray(data.MessageIDs) ? data.MessageIDs : [];
  const status = estadoDoRecibo(body, data);
  const fromMe = data.IsFromMe === true;
  const c = contato(data, fromMe);
  if (!ids.length || !status || !c) {
    ignorados.push({ evento: "Receipt", motivo: "malformado" });
    return [];
  }
  const providerAt = quando(data.Timestamp);
  const out: Parsed[] = [];
  for (const raw of ids) {
    const providerId = idDoProvedor(raw);
    const key = providerId ? dedupeKey({ kind: "status", providerId, status, account, providerAt }) : null;
    if (!key) {
      ignorados.push({ evento: "Receipt", motivo: "malformado" });
      continue;
    }
    out.push({ senderExternalId: c.sender, kind: "status", dedupeKey: key, optoutCandidate: false, providerAt, fromMe, grupo: c.grupo });
  }
  return out;
}

/** Ban e logout não trazem hora nem id: a chave usa o minuto de chegada, e repetição no mesmo minuto cai na mesma chave. */
function doChip(kind: string, account: string, agora: Date): Parsed | null {
  const minuto = new Date(Math.floor(agora.getTime() / 60_000) * 60_000);
  const key = dedupeKey({ kind, account, providerAt: minuto });
  return key ? { senderExternalId: null, kind, dedupeKey: key, optoutCandidate: false, providerAt: null, fromMe: false, grupo: false } : null;
}

function comDono(it: Parsed, account: string, conta: ContaDoChip | null | undefined): EvogoItem {
  const base = { ...it, channel: "whatsapp" as const, externalAccountId: account };
  if (!conta) return { ...base, channelAccountId: null, clientId: null, organizationId: null, scope: "UNKNOWN", state: "ignorado" };
  if (conta.scope !== "CLIENT" || !conta.client_id) {
    return { ...base, channelAccountId: conta.id, clientId: null, organizationId: conta.organization_id, scope: "UNKNOWN", state: "ignorado" };
  }
  return { ...base, channelAccountId: conta.id, clientId: conta.client_id, organizationId: conta.organization_id, scope: "CLIENT", state: it.providerAt && conta.active_since && it.providerAt < conta.active_since ? "ignorado" : "recebido" };
}

/**
 * Itens no formato de inbound_items, mais `fromMe` e `grupo` (quem filtra grupo é a 1.9a).
 * Evento sem uso e item malformado contam em `ignorados` sem derrubar os outros.
 */
export function itensDoEvento(
  body: unknown,
  conta: ContaDoChip | null | undefined,
  agora: Date = new Date()
): { items: EvogoItem[]; ignorados: Ignorado[] } {
  const evento = nomeDoEvento(body);
  const ignorados: Ignorado[] = [];
  const malformado = () => ({ items: [], ignorados: [{ evento, motivo: "malformado" as const }] });
  if (!isObj(body)) return malformado();
  const account = conta?.external_id || texto(body.instanceId) || texto(body.instanceName);
  const data = body.data;

  if (process.env.WHATSAPP_FILTER_GROUPS_ENABLED === "1" && isObj(data) &&
      (evento === "Message" || evento === "Receipt") &&
      jid(evento === "Message" && isObj(data.Info) ? data.Info.Chat : data.Chat)?.servidor.toLowerCase() === "g.us") {
    return { items: [], ignorados: [{ evento, motivo: "grupo" }] };
  }

  let parsed: Parsed[];
  if (evento === "Message") {
    const it = isObj(data) && account ? deMensagem(data, account) : null;
    if (!it) return malformado();
    parsed = [it];
  } else if (evento === "Receipt") {
    if (!isObj(data) || !account) return malformado();
    parsed = deRecibo(body, data, account, ignorados);
  } else if (evento === "TemporaryBan" || evento === "LoggedOut") {
    const it = account ? doChip(evento === "TemporaryBan" ? "chip_banido" : "chip_deslogado", account, agora) : null;
    if (!it) return malformado();
    parsed = [it];
  } else {
    return { items: [], ignorados: [{ evento, motivo: "nao_usado" }] };
  }
  return { items: parsed.map((it) => comDono(it, account, conta)), ignorados };
}
