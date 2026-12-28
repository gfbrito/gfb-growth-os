/**
 * IG.dm: regras puras da caixa de Direct do Instagram (sem banco e sem rede).
 * - chaves (todas desligadas por padrão) e lista de permissão por conta (IG_DM_ACCOUNTS);
 * - leitura de um evento de messaging (formato do webhook) para a linha de ig_dm_messages;
 * - corpo sintético no formato do webhook a partir das mensagens lidas pela Graph (busca periódica);
 * - janela de 24 h (fonte única: automations/policy.ts), prévia e cursores.
 * Nunca devolve token, page id ou IGSID para a tela: quem monta a resposta é dmCaixa.ts.
 */
import { janelaDeContatoAberta } from "../automations/policy.js";

export const JANELA_MS = 24 * 3600_000;
export const TEXTO_FORA_DA_JANELA = "Fora da janela de 24 h do Instagram";
/** Pausa da equipe: human_takeover_until nesta data = "pausadas até retomar" (executor e outbox já seguram). */
export const PAUSA_ATE_RETOMAR = new Date("2100-01-01T00:00:00.000Z");
export const PREVIA_MAX = 140;
export const TEXTO_MAX_ENVIO = 1000;
export const TEXTO_MAX_GUARDA = 2000;
export const RETENCAO_PADRAO_DIAS = 90;

/** IG_DM_INBOX_ENABLED=1 liga projeção e rotas. */
export const dmCaixaLigada = (): boolean => process.env.IG_DM_INBOX_ENABLED === "1";
/** IG_DM_SEND_ENABLED=1 libera o envio da equipe (além da caixa ligada). */
export const dmEnvioLigado = (): boolean => dmCaixaLigada() && process.env.IG_DM_SEND_ENABLED === "1";
/** IG_DM_POLL_ENABLED=1 sobe a busca periódica (além da caixa ligada). */
export const dmBuscaLigada = (): boolean => dmCaixaLigada() && process.env.IG_DM_POLL_ENABLED === "1";

/** Lista de permissão: ids de channel_accounts separados por vírgula. Vazia = nenhuma conta. */
export function contasLiberadas(raw: string | undefined = process.env.IG_DM_ACCOUNTS): Set<string> {
  return new Set(
    String(raw ?? "")
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => /^[A-Za-z0-9_-]{1,128}$/.test(s)),
  );
}

export function retencaoDias(raw: string | undefined = process.env.IG_DM_RETENTION_DAYS): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : RETENCAO_PADRAO_DIAS;
}

export type DmTipo = "texto" | "resposta_story" | "mencao_story" | "anexo" | "nao_suportada";
export type DmOrigem = "contato" | "equipe" | "automacao" | "instagram";

export interface DmLida {
  mid: string;
  direcao: "in" | "out";
  /** IGSID da pessoa (no eco, o destinatário). Fica só no servidor. */
  contato: string;
  tipo: DmTipo;
  texto: string | null;
  storyId: string | null;
  storyUrl: string | null;
  anexoTipo: string | null;
  anexoUrl: string | null;
  em: Date;
  apagada: boolean;
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
const NUM_ID = /^\d{1,30}$/;
const MID = /^[\x21-\x7e]{1,512}$/;
const URL_OK = /^https:\/\/[^\s]{1,2000}$/;

function quando(v: unknown, reserva: Date): Date {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string" && v) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return reserva;
}

const url = (v: unknown): string | null => (URL_OK.test(str(v)) ? str(v) : null);

/** Corta no limite sem partir par de surrogate. */
export function cortar(t: string, max: number): string {
  const a = Array.from(t);
  return a.length <= max ? t : a.slice(0, max).join("");
}

/**
 * Evento de messaging (webhook ou sintético) para a mensagem da caixa. Só `message` (com ou sem eco);
 * postback, reação, leitura e referral não entram. `conta` é o entry.id (IG user id da conta).
 */
export function lerDm(conta: string, ev: unknown, reserva: Date = new Date()): DmLida | null {
  if (!isObj(ev) || !isObj(ev.message)) return null;
  const m = ev.message;
  const mid = str(m.mid);
  if (!MID.test(mid)) return null;
  const eco = m.is_echo === true || str(ev.sender?.id) === conta;
  const contato = str(eco ? ev.recipient?.id : ev.sender?.id);
  if (!NUM_ID.test(contato) || contato === conta) return null;
  const anexos: unknown[] = Array.isArray(m.attachments) ? m.attachments : [];
  const mencao = anexos.find((a) => isObj(a) && a.type === "story_mention") as Record<string, any> | undefined;
  const story = isObj(m.reply_to) && isObj(m.reply_to.story) ? m.reply_to.story : null;
  const outro = anexos.find((a) => isObj(a) && a.type !== "story_mention") as Record<string, any> | undefined;
  const texto = typeof m.text === "string" && m.text.trim() ? cortar(m.text, TEXTO_MAX_GUARDA) : null;
  let tipo: DmTipo = "texto";
  if (story) tipo = "resposta_story";
  else if (mencao) tipo = "mencao_story";
  else if (!texto && outro) tipo = "anexo";
  else if (!texto) tipo = "nao_suportada";
  if (m.is_unsupported === true && !texto) tipo = "nao_suportada";
  return {
    mid,
    direcao: eco ? "out" : "in",
    contato,
    tipo,
    texto,
    storyId: story ? (str(story.id) || null) : null,
    storyUrl: story ? url(story.url ?? story.link) : mencao ? url(mencao.payload?.url) : null,
    anexoTipo: outro ? (str(outro.type).slice(0, 40) || null) : null,
    anexoUrl: outro ? url(outro.payload?.url) : null,
    em: quando(ev.timestamp, reserva),
    apagada: m.is_deleted === true,
  };
}

/** Mensagem como a Graph devolve em GET /{conversation-id}?fields=messages{...}. */
export interface GraphMsg {
  id?: unknown;
  created_time?: unknown;
  from?: { id?: unknown; username?: unknown } | null;
  to?: { data?: Array<{ id?: unknown; username?: unknown }> } | null;
  message?: unknown;
  story?: { reply_to?: { id?: unknown; link?: unknown }; mention?: { id?: unknown; link?: unknown } } | null;
  attachments?: { data?: Array<Record<string, any>> } | null;
  is_unsupported?: unknown;
}

/**
 * Mensagens da Graph para o corpo no formato do webhook (entry[].messaging[]), para passar pelo mesmo
 * gravador do webhook (dedupe pelo mid e SAIR num lugar só). Eco quando `from` é a própria conta.
 */
export function corpoDaBusca(conta: string, msgs: GraphMsg[], agora: Date = new Date()) {
  const messaging: Array<Record<string, unknown>> = [];
  for (const g of msgs) {
    const mid = str(g?.id);
    const de = str(g?.from?.id);
    const para = str(g?.to?.data?.[0]?.id);
    if (!MID.test(mid) || !NUM_ID.test(de) || !NUM_ID.test(para)) continue;
    const eco = de === conta;
    const message: Record<string, unknown> = { mid };
    if (typeof g.message === "string" && g.message) message.text = g.message;
    if (eco) message.is_echo = true;
    if (g.is_unsupported === true) message.is_unsupported = true;
    if (isObj(g.story?.reply_to)) message.reply_to = { story: { id: str(g.story!.reply_to!.id), url: str(g.story!.reply_to!.link) } };
    const anexos: unknown[] = [];
    if (isObj(g.story?.mention)) anexos.push({ type: "story_mention", payload: { url: str(g.story!.mention!.link) } });
    for (const a of g.attachments?.data ?? []) {
      if (!isObj(a)) continue;
      const u = a.image_data?.url ?? a.video_data?.url ?? a.file_url ?? a.payload?.url;
      anexos.push({ type: a.image_data ? "image" : a.video_data ? "video" : str(a.type) || "file", payload: { url: str(u) } });
    }
    if (anexos.length) message.attachments = anexos;
    messaging.push({ sender: { id: de }, recipient: { id: para }, timestamp: quando(g.created_time, agora).getTime(), message });
  }
  return { object: "instagram", entry: [{ id: conta, time: agora.getTime(), messaging }] };
}

export function previa(tipo: DmTipo, texto: string | null): string {
  if (texto) return cortar(texto.replace(/\s+/g, " ").trim(), PREVIA_MAX);
  switch (tipo) {
    case "resposta_story": return "Respondeu ao seu Story";
    case "mencao_story": return "Mencionou você no Story";
    case "anexo": return "Enviou um anexo";
    default: return "Mensagem não suportada";
  }
}

export interface Janela {
  aberta: boolean;
  fechaEm: string | null;
}

/** Janela de 24 h a partir da última mensagem da pessoa (no servidor). */
export function janela(ultimaDaPessoa: Date | null, agora: Date): Janela {
  return {
    aberta: janelaDeContatoAberta(ultimaDaPessoa, agora),
    fechaEm: ultimaDaPessoa ? new Date(ultimaDaPessoa.getTime() + JANELA_MS).toISOString() : null,
  };
}

export const maisRecente = (...ds: Array<Date | null | undefined>): Date | null =>
  ds.reduce<Date | null>((a, d) => (d && (!a || d.getTime() > a.getTime()) ? d : a), null);

export type TipoPausa = "ate_retomar" | "atendente" | null;
export function tipoPausa(ate: Date | null, agora: Date): TipoPausa {
  if (!ate || ate.getTime() <= agora.getTime()) return null;
  return ate.getTime() >= PAUSA_ATE_RETOMAR.getTime() ? "ate_retomar" : "atendente";
}

/** Cursor opaco (base64url de [hora ISO, id]). */
export function codificarCursor(t: Date, id: string): string {
  return Buffer.from(JSON.stringify([t.toISOString(), id]), "utf8").toString("base64url");
}

export function decodificarCursor(c: unknown): { t: Date; id: string } | null {
  if (typeof c !== "string" || !c || c.length > 300) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== "string" || typeof v[1] !== "string" || v[1].length > 200) return null;
    const t = new Date(v[0]);
    return Number.isNaN(t.getTime()) ? null : { t, id: v[1] };
  } catch {
    return null;
  }
}

/** Texto do envio: 1 a 1000 caracteres depois de tirar os espaços das pontas. */
export function textoDeEnvio(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  const n = Array.from(t).length;
  return n >= 1 && n <= TEXTO_MAX_ENVIO ? t : null;
}

export const PEDIDO_RE = /^[A-Za-z0-9-]{8,100}$/;
