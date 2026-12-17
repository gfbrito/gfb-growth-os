/**
 * 1.12: mídia recebida em fila própria, uma por vez por cliente. Peças sem banco, sem env.ts e sem log.
 *
 * - Referência da mídia lida do corpo do evento (inbound_events.body), nunca do texto da mensagem:
 *   Meta (API oficial): `messages[].<tipo>.id`; a URL sai da Graph com o token e é baixada na hora
 *   (URL de vida curta, N14). Evolution: `data.message.mediaUrl` (S3 da Evolution). EvoGo:
 *   `data.Message.mediaUrl` (armazenamento da EvoGo; INFERÊNCIA, conferir com evento real). A URL
 *   `url` do whatsmeow/Baileys (CDN do WhatsApp, cifrada) é recusada: sem a chave não vira arquivo.
 * - Download: só https, porta padrão, sem usuário na URL, host na lista (Meta fixa; EvoGo e Evolution
 *   em INBOUND_MEDIA_HOSTS, vazia = nada), `redirect: "manual"` (3xx = erro), prazo, teto de tamanho
 *   (Content-Length e contagem), tipo pelos primeiros bytes (lista da biblioteca de mídia).
 * - Tipos aceitos: os da biblioteca (imagem, vídeo, áudio, PDF) e, só na mídia recebida, docx, xlsx e zip,
 *   todos conferidos pelos bytes e com o mesmo teto.
 * - Erros só com código (`MidiaErro.codigo`): nunca URL, token, telefone ou conteúdo. Falha do disco sai
 *   como "disco_cheio" (ENOSPC, EDQUOT) ou "disco", nunca como "rede".
 * - Fila (inboundMedia.fila.ts): "uma por vez por cliente" é garantida no banco (claim com SKIP LOCKED e o
 *   índice único parcial inbound_media_jobs_one_processing_uq), não em memória.
 * - Rede (inboundMedia.rede.ts): o FetchLike de produção resolve o DNS uma vez, recusa IP privado e fixa o IP.
 *
 * Tudo atrás de INBOUND_MEDIA_QUEUE_ENABLED=1 (desligada).
 */
import { DETECT_HEAD_BYTES, MB, detectMediaType } from "./media.validation.js";

type Env = Record<string, string | undefined>;

export const inboundMediaLigada = (env: Env = process.env): boolean => env.INBOUND_MEDIA_QUEUE_ENABLED === "1";

/** D17: mídia recebida fica 90 dias. */
export const GUARDA_MIDIA_DIAS = 90;
export const GUARDA_MIDIA_MS = GUARDA_MIDIA_DIAS * 24 * 3600_000;
export const expiraEm = (recebidaEm: Date): Date => new Date(recebidaEm.getTime() + GUARDA_MIDIA_MS);

/** Teto padrão de 16 MB (mídia comum do WhatsApp); INBOUND_MEDIA_MAX_MB até 100 (documento do WhatsApp). */
export const MAX_MB_PADRAO = 16;
export const MAX_MB_TETO = 100;
export const PRAZO_MS = 60_000;
/** Hosts de download da Meta (FATO da documentação: lookaside.fbsbx.com). Fixos, fora do env. */
export const HOSTS_META = Object.freeze(["lookaside.fbsbx.com"]);
const GRAPH_ORIGIN = "https://graph.facebook.com";

export interface InboundMediaConfig {
  maxBytes: number;
  /** Hosts de EvoGo e Evolution. "*.dominio" vale para subdomínios. */
  hosts: string[];
  timeoutMs: number;
}

const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Domínios em que qualquer pessoa cria um subdomínio ou um bucket (nuvem, CDN, hospedagem). Curinga sobre
 * eles ("*.amazonaws.com", "*.s3.amazonaws.com") deixaria quem forja o webhook servir o próprio arquivo.
 * Host exato dentro deles continua aceito (o bucket da EvoGo, por exemplo).
 */
export const SUFIXOS_COMPARTILHADOS = Object.freeze([
  "amazonaws.com", "cloudfront.net", "googleapis.com", "googleusercontent.com", "appspot.com", "run.app",
  "cloudfunctions.net", "firebaseapp.com", "web.app", "windows.net", "azurewebsites.net", "azureedge.net",
  "cloudapp.net", "digitaloceanspaces.com", "ondigitalocean.app", "r2.dev", "cloudflarestorage.com",
  "workers.dev", "pages.dev", "backblazeb2.com", "wasabisys.com", "linodeobjects.com", "herokuapp.com",
  "vercel.app", "netlify.app", "github.io", "githubusercontent.com", "gitlab.io", "ngrok.io", "ngrok-free.app",
  "ngrok.app", "trycloudflare.com", "easypanel.host", "fly.dev", "render.com", "onrender.com", "supabase.co",
  "fbsbx.com", "fbcdn.net", "whatsapp.net", "blogspot.com", "blogspot.com.br", "wordpress.com", "wixsite.com",
]);

/**
 * Sufixos públicos (lista mínima fixa, não a PSL inteira): quem registra um nome logo abaixo deles não é dono
 * do sufixo. "*.com.br" ou "*.co.uk" liberaria qualquer site do país. "*.empresa.com.br" continua valendo.
 */
export const SUFIXOS_PUBLICOS = Object.freeze([
  "com", "net", "org", "edu", "gov", "io", "co", "app", "dev", "br", "uk", "us", "eu", "pt", "ar", "mx", "au", "nz", "jp", "cn", "in", "za", "de", "fr", "es", "it",
  "com.br", "net.br", "org.br", "gov.br", "edu.br", "mil.br", "art.br", "blog.br", "eti.br", "ind.br", "inf.br", "tv.br", "log.br", "app.br",
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk",
  "com.pt", "com.ar", "com.mx", "com.au", "net.au", "org.au", "edu.au", "gov.au", "co.nz", "net.nz", "org.nz",
  "co.jp", "or.jp", "ne.jp", "ac.jp", "co.za", "org.za", "com.cn", "net.cn", "org.cn", "co.in", "net.in", "org.in",
  "com.co", "com.uy", "com.py", "com.bo", "com.pe", "com.ve", "com.ec", "com.es", "com.tr", "com.hk", "com.sg", "com.ua",
]);

/**
 * Quantos rótulos finais formam o sufixo público: o mais longo da lista fixa; fora da lista, a heurística de
 * código de país com segundo nível curto (med.br, adv.br, co.kr, com.tw: último rótulo de 2 letras e o anterior
 * de até 3); senão, só o último rótulo. A lista não é a PSL inteira: o que ela não cobre cai na heurística, e
 * na dúvida o curinga é recusado pelo mínimo de 2 rótulos além do sufixo.
 */
export function tamanhoDoSufixoPublico(rotulos: readonly string[]): number {
  const base = rotulos.join(".");
  let n = 1;
  for (const p of SUFIXOS_PUBLICOS) if (base === p || base.endsWith(`.${p}`)) n = Math.max(n, p.split(".").length);
  const [ultimo, anterior] = [rotulos[rotulos.length - 1], rotulos[rotulos.length - 2]];
  if (n < 2 && ultimo?.length === 2 && anterior !== undefined && anterior.length <= 3) n = 2;
  return n;
}

/**
 * Entrada válida de INBOUND_MEDIA_HOSTS: nome de host (nunca IP literal: o último rótulo não pode ser só
 * número) ou "*.dominio" com pelo menos dois rótulos e fora de SUFIXOS_COMPARTILHADOS.
 */
export function hostDaListaValido(h: string): boolean {
  if (!HOST_RE.test(h)) return false;
  const base = h.startsWith("*.") ? h.slice(2) : h;
  const rotulos = base.split(".");
  if (/^\d+$/.test(rotulos[rotulos.length - 1])) return false;
  if (!h.startsWith("*.")) return true;
  if (rotulos.length < 2) return false;
  // Regra estrita: o curinga exige pelo menos 2 rótulos além do sufixo público; senão é recusado.
  // "*.empresa.com.br" (1 rótulo além de com.br) é recusado; "*.api.empresa.com.br" vale.
  if (rotulos.length - tamanhoDoSufixoPublico(rotulos) < 2) return false;
  return !SUFIXOS_COMPARTILHADOS.some((s) => base === s || base.endsWith(`.${s}`) || s.endsWith(`.${base}`));
}

export function inboundMediaConfig(env: Env = process.env): InboundMediaConfig {
  const n = Number(env.INBOUND_MEDIA_MAX_MB);
  const mb = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_MB_TETO) : MAX_MB_PADRAO;
  const hosts = (env.INBOUND_MEDIA_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(hostDaListaValido);
  return { maxBytes: mb * MB, hosts: [...new Set(hosts)], timeoutMs: PRAZO_MS };
}

// ---------------------------------------------------------------------------
// Erros (só código)
// ---------------------------------------------------------------------------

export type CodigoMidia =
  | "host_nao_permitido"
  | "redirect"
  | "grande_demais"
  | "tipo_nao_permitido"
  | "url_vencida"
  | "http_erro"
  | "http_temporario"
  | "tempo_esgotado"
  | "rede"
  | "sem_token"
  | "resposta_invalida"
  | "vazio"
  | "sem_referencia"
  | "cota_cliente"
  | "disco_cheio"
  | "disco"
  | "ip_proibido"
  | "lock_vencido";

/** Erros que podem passar numa próxima tentativa. O resto vai direto para 'falhou'. */
const TEMPORARIOS: ReadonlySet<CodigoMidia> = new Set(["http_temporario", "tempo_esgotado", "rede", "disco_cheio", "disco", "lock_vencido"]);

export class MidiaErro extends Error {
  readonly temporario: boolean;
  constructor(readonly codigo: CodigoMidia, temporario?: boolean) {
    super(`midia: ${codigo}`);
    this.name = "MidiaErro";
    this.temporario = temporario ?? TEMPORARIOS.has(codigo);
  }
}

// ---------------------------------------------------------------------------
// Referência da mídia no corpo do evento
// ---------------------------------------------------------------------------

export type ProvedorMidia = "meta" | "evogo" | "evolution";
export type MidiaRef =
  | { provedor: "meta"; mediaId: string; phoneNumberId: string | null }
  | { provedor: "evogo" | "evolution"; url: string };

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const META_TIPOS = ["image", "audio", "video", "document", "sticker"] as const;
const MEDIA_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const PID_RE = /^[\x21-\x7e]{1,512}$/;

function urlTexto(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= 2048 ? v : null;
}

/**
 * Acha a mídia da mensagem `providerMessageId` no corpo guardado do evento. null = sem mídia
 * (mensagem de texto, corpo já limpo, id que não bate).
 */
export function refDaMidia(provedor: ProvedorMidia, body: unknown, providerMessageId: string): MidiaRef | null {
  if (!isObj(body) || !PID_RE.test(providerMessageId)) return null;
  if (provedor === "meta") {
    if (!Array.isArray(body.entry)) return null;
    for (const entry of body.entry) {
      for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
        const value = change?.value;
        if (!isObj(value) || !Array.isArray(value.messages)) continue;
        for (const m of value.messages) {
          if (!isObj(m) || m.id !== providerMessageId) continue;
          const tipo = META_TIPOS.find((t) => t === m.type) ?? META_TIPOS.find((t) => isObj(m[t]));
          const mediaId = tipo && isObj(m[tipo]) ? m[tipo].id : null;
          if (typeof mediaId !== "string" || !MEDIA_ID_RE.test(mediaId)) return null;
          const phone = value.metadata?.phone_number_id;
          return { provedor: "meta", mediaId, phoneNumberId: typeof phone === "string" && /^\d{1,32}$/.test(phone) ? phone : null };
        }
      }
    }
    return null;
  }
  const data = body.data;
  if (!isObj(data)) return null;
  if (provedor === "evolution") {
    if (!isObj(data.key) || data.key.id !== providerMessageId || !isObj(data.message)) return null;
    const url = urlTexto(data.message.mediaUrl);
    return url ? { provedor, url } : null;
  }
  if (!isObj(data.Info) || data.Info.ID !== providerMessageId) return null;
  const url = urlTexto(isObj(data.Message) ? data.Message.mediaUrl : null) ?? urlTexto(data.mediaUrl);
  return url ? { provedor, url } : null;
}

/** Texto guardado em inbound_media_jobs.media_ref (pode ter URL assinada: nunca em log). */
export function refParaTexto(ref: MidiaRef): string {
  return ref.provedor === "meta"
    ? JSON.stringify({ provedor: "meta", mediaId: ref.mediaId, phoneNumberId: ref.phoneNumberId })
    : JSON.stringify({ provedor: ref.provedor, url: ref.url });
}

/** Lê media_ref de volta, com as mesmas regras de refDaMidia. null = inválida ou de outro provedor. */
export function refDeTexto(provedor: ProvedorMidia, texto: string | null | undefined): MidiaRef | null {
  if (typeof texto !== "string" || texto.length > 4096) return null;
  let j: unknown;
  try {
    j = JSON.parse(texto);
  } catch {
    return null;
  }
  if (!isObj(j) || j.provedor !== provedor) return null;
  if (provedor === "meta") {
    if (typeof j.mediaId !== "string" || !MEDIA_ID_RE.test(j.mediaId)) return null;
    const phone = typeof j.phoneNumberId === "string" && /^\d{1,32}$/.test(j.phoneNumberId) ? j.phoneNumberId : null;
    return { provedor: "meta", mediaId: j.mediaId, phoneNumberId: phone };
  }
  const url = urlTexto(j.url);
  return url ? { provedor, url } : null;
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

/** URL pode ser baixada? https, porta 443, sem usuário, host exato ou subdomínio de "*.x" da lista. */
export function urlPermitida(raw: string, hosts: readonly string[]): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  const host = u.hostname.toLowerCase();
  const ok = hosts.some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1)) && host.length > h.length - 1 : host === h));
  return ok ? u : null;
}

// ---------------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------------

export interface RespostaLike {
  status: number;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | null;
  json(): Promise<unknown>;
  /** Solta a conexão sem ler o corpo (resposta recusada). */
  cancelar?(): void;
}
export type FetchLike = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<RespostaLike>;

/** Tipo conferido pelos bytes. kind: o da biblioteca ou DOCUMENT (docx, xlsx, zip; só mídia recebida). */
export interface TipoRecebido {
  mime: string;
  ext: string;
  kind: string;
}

/** Destino dos bytes (disco). `abortar` apaga o parcial; `concluir` fecha e move para o lugar final. */
export interface DestinoMidia {
  escrever(pedaco: Uint8Array): Promise<void>;
  abortar(): Promise<void>;
  concluir(tipo: TipoRecebido): Promise<void>;
}

export interface DepsDownload {
  fetch: FetchLike;
  config: InboundMediaConfig;
  /** Token da conta Meta do cliente (só no provedor meta). */
  tokenMeta?: () => Promise<string | null>;
  graphVersion?: string;
}

export interface Baixada {
  bytes: number;
  tipo: TipoRecebido;
}

// ---------------------------------------------------------------------------
// Tipo pelos bytes (biblioteca + docx, xlsx e zip)
// ---------------------------------------------------------------------------

/** Bytes lidos antes de decidir o tipo: o bastante para achar "word/" ou "xl/" nas primeiras entradas do zip. */
export const CABECA_BYTES = 4096;
export const TIPO_DOCX: TipoRecebido = Object.freeze({ mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx", kind: "DOCUMENT" });
export const TIPO_XLSX: TipoRecebido = Object.freeze({ mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx", kind: "DOCUMENT" });
export const TIPO_ZIP: TipoRecebido = Object.freeze({ mime: "application/zip", ext: "zip", kind: "DOCUMENT" });

/**
 * Zip pelo cabeçalho local ("PK\x03\x04"). Percorre as entradas que cabem na cabeça: "word/" = docx,
 * "xl/" = xlsx; sem uma delas (ou com tamanho só no fim, bit 3) fica zip. Os três têm o mesmo teto.
 */
function tipoZip(b: Buffer): TipoRecebido | null {
  if (b.length < 30 || b.readUInt32LE(0) !== 0x04034b50) return null;
  let off = 0;
  for (let i = 0; i < 64 && off + 30 <= b.length; i++) {
    if (b.readUInt32LE(off) !== 0x04034b50) break;
    const flags = b.readUInt16LE(off + 6);
    const comprimido = b.readUInt32LE(off + 18);
    const nome = b.readUInt16LE(off + 26);
    const extra = b.readUInt16LE(off + 28);
    if (off + 30 + nome > b.length) break;
    const n = b.toString("latin1", off + 30, off + 30 + nome);
    if (n.startsWith("word/")) return TIPO_DOCX;
    if (n.startsWith("xl/")) return TIPO_XLSX;
    if (flags & 0x08) break;
    off += 30 + nome + extra + comprimido;
  }
  return TIPO_ZIP;
}

/** Tipo da mídia recebida: a lista da biblioteca (primeiros 64 bytes) ou docx, xlsx e zip. */
export function detectarRecebida(cabeca: Buffer): TipoRecebido | null {
  return detectMediaType(cabeca.subarray(0, DETECT_HEAD_BYTES)) ?? tipoZip(cabeca);
}

/** Falha do destino (disco): ENOSPC/EDQUOT = disco_cheio; o resto = disco. Nunca "rede". */
export function erroDoDisco(e: unknown): MidiaErro {
  if (e instanceof MidiaErro) return e;
  const code = (e as { code?: string } | null)?.code;
  return new MidiaErro(code === "ENOSPC" || code === "EDQUOT" ? "disco_cheio" : "disco");
}

async function noDisco(fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    throw erroDoDisco(e);
  }
}

async function chamar(deps: DepsDownload, url: string, headers: Record<string, string>): Promise<RespostaLike> {
  const signal = AbortSignal.timeout(deps.config.timeoutMs);
  try {
    return await deps.fetch(url, { method: "GET", headers, redirect: "manual", signal });
  } catch (e) {
    if (e instanceof MidiaErro) throw e;
    const nome = (e as { name?: string } | null)?.name;
    throw new MidiaErro(nome === "TimeoutError" || nome === "AbortError" ? "tempo_esgotado" : "rede");
  }
}

function erroHttp(status: number, vencida: readonly number[]): MidiaErro {
  if (status >= 300 && status < 400) return new MidiaErro("redirect");
  if (vencida.includes(status)) return new MidiaErro("url_vencida");
  if (status === 429 || status >= 500) return new MidiaErro("http_temporario");
  return new MidiaErro("http_erro");
}

/** Pede à Graph a URL curta da mídia. Devolve só a URL validada. */
async function urlDaMeta(deps: DepsDownload, ref: Extract<MidiaRef, { provedor: "meta" }>, token: string): Promise<URL> {
  const versao = deps.graphVersion && /^v\d{1,3}\.\d{1,3}$/.test(deps.graphVersion) ? deps.graphVersion : null;
  if (!versao) throw new MidiaErro("resposta_invalida");
  const q = ref.phoneNumberId ? `?phone_number_id=${ref.phoneNumberId}` : "";
  const r = await chamar(deps, `${GRAPH_ORIGIN}/${versao}/${encodeURIComponent(ref.mediaId)}${q}`, { Authorization: `Bearer ${token}` });
  if (r.status !== 200) {
    r.cancelar?.();
    throw erroHttp(r.status, [400, 404]);
  }
  let j: unknown;
  try {
    j = await r.json();
  } catch {
    throw new MidiaErro("resposta_invalida");
  }
  if (!isObj(j) || typeof j.url !== "string") throw new MidiaErro("resposta_invalida");
  const tamanho = Number(j.file_size);
  if (Number.isFinite(tamanho) && tamanho > deps.config.maxBytes) throw new MidiaErro("grande_demais");
  const u = urlPermitida(j.url, HOSTS_META);
  if (!u) throw new MidiaErro("host_nao_permitido");
  return u;
}

/** Lê o corpo contando bytes; confere o tipo pelos primeiros bytes antes de gravar qualquer coisa. */
async function transferir(r: RespostaLike, max: number, destino: DestinoMidia): Promise<Baixada> {
  const declarado = Number(r.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > max) {
    r.cancelar?.();
    throw new MidiaErro("grande_demais");
  }
  if (!r.body) throw new MidiaErro("vazio");
  let total = 0;
  let cabeca: Buffer = Buffer.alloc(0);
  let tipo: TipoRecebido | null = null;
  try {
    for await (const p of r.body) {
      const pedaco = p instanceof Uint8Array ? p : new Uint8Array(p as ArrayBufferLike);
      total += pedaco.length;
      if (total > max) throw new MidiaErro("grande_demais");
      if (!tipo) {
        cabeca = Buffer.concat([cabeca, pedaco]);
        if (cabeca.length < CABECA_BYTES) continue;
        tipo = detectarRecebida(cabeca);
        if (!tipo) throw new MidiaErro("tipo_nao_permitido");
        const c = cabeca;
        await noDisco(() => destino.escrever(c));
        continue;
      }
      await noDisco(() => destino.escrever(pedaco));
    }
    if (!tipo) {
      if (!cabeca.length) throw new MidiaErro("vazio");
      tipo = detectarRecebida(cabeca);
      if (!tipo) throw new MidiaErro("tipo_nao_permitido");
      const c = cabeca;
      await noDisco(() => destino.escrever(c));
    }
    const t = tipo;
    await noDisco(() => destino.concluir(t));
    return { bytes: total, tipo };
  } catch (e) {
    await destino.abortar().catch(() => undefined);
    if (e instanceof MidiaErro) throw e;
    const nome = (e as { name?: string } | null)?.name;
    throw new MidiaErro(nome === "TimeoutError" || nome === "AbortError" ? "tempo_esgotado" : "rede");
  }
}

/**
 * Baixa uma mídia para o destino. Meta: pede a URL à Graph e baixa na hora com o mesmo token; se a URL
 * venceu no meio (401, 403, 404 ou 410), pede outra uma vez. EvoGo e Evolution: URL vencida é definitiva.
 */
export async function baixarMidia(ref: MidiaRef, deps: DepsDownload, destino: DestinoMidia): Promise<Baixada> {
  if (ref.provedor === "meta") {
    const token = deps.tokenMeta ? await deps.tokenMeta() : null;
    if (!token) throw new MidiaErro("sem_token");
    for (let tentativa = 0; ; tentativa++) {
      const u = await urlDaMeta(deps, ref, token);
      const r = await chamar(deps, u.href, { Authorization: `Bearer ${token}` });
      if (r.status === 200) return transferir(r, deps.config.maxBytes, destino);
      r.cancelar?.();
      const erro = erroHttp(r.status, [401, 403, 404, 410]);
      if (erro.codigo === "url_vencida" && tentativa === 0) continue;
      throw erro.codigo === "url_vencida" ? new MidiaErro("url_vencida", true) : erro;
    }
  }
  const u = urlPermitida(ref.url, deps.config.hosts);
  if (!u) throw new MidiaErro("host_nao_permitido");
  const r = await chamar(deps, u.href, {});
  if (r.status !== 200) {
    r.cancelar?.();
    throw erroHttp(r.status, [401, 403, 404, 410]);
  }
  return transferir(r, deps.config.maxBytes, destino);
}

// ---------------------------------------------------------------------------
// Cota e tentativas
// ---------------------------------------------------------------------------

/** Folga mínima de disco antes de gravar mídia recebida (o volume é dividido com outros sistemas). */
export const RESERVA_DISCO_BYTES = 2 * 1024 * MB;

/** Antes do download: teto próprio da mídia recebida (INBOUND, mesmo valor da cota da biblioteca, mas contado à parte) e disco livre. */
export function checarEspaco(p: { usadoCliente: number; cotaCliente: number; maxBytes: number; livreDisco: number | null }): void {
  if (p.usadoCliente + p.maxBytes > p.cotaCliente) throw new MidiaErro("cota_cliente");
  if (p.livreDisco !== null && p.livreDisco - p.maxBytes < RESERVA_DISCO_BYTES) throw new MidiaErro("disco_cheio");
}

export const MAX_TENTATIVAS = 5;
export const ESPERA_BASE_MS = 60_000;

/** Depois de uma falha: tenta de novo (1, 2, 4, 8 min) ou falha de vez. */
export function depoisDaFalha(erro: unknown, tentativas: number, agora: Date = new Date()): { estado: "recebido"; em: Date; codigo: CodigoMidia } | { estado: "falhou"; codigo: CodigoMidia } {
  const e = erro instanceof MidiaErro ? erro : new MidiaErro("rede");
  if (!e.temporario || tentativas >= MAX_TENTATIVAS) return { estado: "falhou", codigo: e.codigo };
  return { estado: "recebido", em: new Date(agora.getTime() + ESPERA_BASE_MS * 2 ** Math.max(0, tentativas - 1)), codigo: e.codigo };
}
