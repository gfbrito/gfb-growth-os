/**
 * HUB.11b: URL do site da loja -> chave de domínio (`dominioKey`). Puro: sem banco nem rede.
 *
 * Regras (decisões):
 *  - Todo parse é `new URL()` (WHATWG); nunca parse manual de host. Sem esquema => "https://". Só http/https.
 *    O host decidido é SEMPRE o `hostname` que o WHATWG devolve (cobre `%77a.me`, largura total, `\`, IDN/punycode),
 *    então a classificação e a rejeição olham o mesmo host que um navegador usaria.
 *  - Texto livre: antes de qualquer `new URL`, o texto é cortado em candidatos (por espaço , ; |) e cada candidato
 *    é aparado de pontuação de borda. Só vira candidato quem tem http(s):// , "//" ou algo "host.tld".
 *  - hostname minúsculo, sem ponto final, sem "www." inicial. Porta, caminho, consulta e fragmento não entram na chave.
 *  - REGISTRÁVEL (eTLD+1 aproximado): 1 rótulo + sufixo público. `dominioKey` = registrável (www.loja.com.br,
 *    blog.loja.com.br e loja.com.br => "loja.com.br"); o subdomínio fica em `subdominio`. Sem a PSL completa: só a lista
 *    SUFIXOS abaixo (.com.br, .net.br, .org.br, .gov.br, .edu.br, .co.uk e alguns outros); fora dela, o sufixo é o último
 *    rótulo (sufixo desconhecido de 2 níveis, ex. "com.co", sai errado: acrescente em SUFIXOS). Plataformas multi-inquilino
 *    (myshopify.com, vercel.app, github.io...) entram como sufixo: a loja é "minhaloja.myshopify.com" (tipo proprio,
 *    `plataforma` preenchida), nunca "myshopify.com" (agruparia lojas sem relação).
 *  - Rejeita: IP (v4 em qualquer grafia que o WHATWG normalize, v6), localhost/.local/.internal/.lan, host sem ponto,
 *    TLD numérico, host que é só sufixo público, esquema fora de http/https, QUALQUER userinfo (`a@b`, `a:b@c`; e-mail
 *    sem esquema também cai aqui), rótulo inválido (underscore incluso), porta inválida (o WHATWG já recusa).
 *  - tipo: `social` | `encurtador` | `proprio`. Para social/encurtador `dominioKey` é null (não é domínio da loja);
 *    o registrável fica em `registravel`. `handle` (minúsculo, sem @) quando o caminho traz um; wa.me/wa.link é
 *    `encurtador` e NÃO tenta ler número (isso é do phoneBr.ts). Marca conhecida num subdomínio de outro registrável
 *    (instagram.com.evil.com) vira `proprio` do registrável real (evil.com) com alerta `marca_em_subdominio`.
 */

export type TipoSite = "proprio" | "social" | "encurtador" | "marketplace";
export type MotivoRejeicao =
  | "vazio" | "sem_candidato" | "muito_longo" | "esquema_nao_suportado" | "url_invalida" | "userinfo"
  | "ip" | "host_local" | "host_sem_ponto" | "tld_invalido" | "rotulo_invalido" | "sufixo_publico";

export type SiteResultado =
  | {
    ok: true;
    tipo: TipoSite;
    /** Chave de agrupamento da loja; null quando tipo != proprio. */
    dominioKey: string | null;
    /** eTLD+1 aproximado (sempre presente). */
    registravel: string;
    /** hostname normalizado, sem www. */
    host: string;
    /** parte à esquerda do registrável (sem www.), ou null. */
    subdominio: string | null;
    sufixo: string;
    plataforma: string | null;
    handle: string | null;
    alertas: string[];
  }
  | { ok: false; motivo: MotivoRejeicao };

/**
 * PLATAFORMAS_VERSAO: versão da lista de plataformas com subdomínio por loja (em SUFIXOS/PLATAFORMAS).
 * LIMITAÇÃO ACEITA: plataforma fora da lista é tratada como domínio próprio (subdomínios colapsam no registrável e
 * lojas diferentes se fundem). Ao descobrir uma, acrescente em SUFIXOS + PLATAFORMAS e suba a versão.
 * Hotmart/Kiwify/Eduzz são por caminho (host compartilhado): entram em MARKETPLACES, não aqui.
 */
export const PLATAFORMAS_VERSAO = "2026-12-22.3";

/**
 * identificaPorCaminho: plataformas em que o SITE é o 1º segmento do caminho (conta.wixsite.com/loja-a e /loja-b são
 * sites diferentes no mesmo host). dominioKey = "host/segmento1" (minúsculo); sem segmento válido => null + alerta
 * `site_nao_identificado`. (github.io: raiz user.github.io também cai nesse alerta; é conservador.) Demais plataformas
 * da lista identificam a loja pelo subdomínio.
 */
const IDENTIFICA_POR_CAMINHO: ReadonlySet<string> = new Set(["wixsite.com", "github.io"]);

/** Sufixos públicos de 2 níveis (e plataformas multi-inquilino). Não é a PSL completa. */
const SUFIXOS: ReadonlySet<string> = new Set([
  // Brasil
  "com.br", "net.br", "org.br", "gov.br", "edu.br", "mil.br", "ind.br", "eco.br", "adv.br", "art.br", "blog.br",
  "eti.br", "far.br", "med.br", "tur.br", "jus.br", "ong.br", "fot.br", "log.br", "mus.br", "tv.br", "esp.br",
  // Reino Unido e outros comuns
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "sch.uk",
  "com.ar", "com.mx", "com.au", "co.nz", "co.za", "com.pt", "com.co", "com.py", "com.uy", "com.pe", "com.ve",
  "com.bo", "com.ec", "co.jp", "co.in", "com.cn",
  // plataformas multi-inquilino (subdomínio = loja)
  "myshopify.com", "vercel.app", "netlify.app", "github.io", "blogspot.com", "wordpress.com", "wixsite.com",
  "webflow.io", "carrd.co", "herokuapp.com", "pages.dev", "web.app", "firebaseapp.com", "lojaintegrada.com.br",
  "mercadoshops.com.br", "yampi.io", "nuvemshop.com.br", "mitiendanube.com", "tray.com.br", "vtexcommercestable.com.br",
  // PLATAFORMAS_VERSAO 2026-12-22.2
  "lojavirtualnuvem.com.br", "awsli.com.br", "commercesuite.com.br", "yampi.com.br", "bagy.com.br", "loja2.com.br",
  "myvtex.com", "company.site", "wix.com", "webnode.page", "webnode.com.br", "squarespace.com", "weebly.com",
]);
const PLATAFORMAS: Readonly<Record<string, string>> = {
  "myshopify.com": "shopify", "vercel.app": "vercel", "netlify.app": "netlify", "github.io": "github-pages",
  "blogspot.com": "blogger", "wordpress.com": "wordpress", "wixsite.com": "wix", "webflow.io": "webflow",
  "carrd.co": "carrd", "herokuapp.com": "heroku", "pages.dev": "cloudflare-pages", "web.app": "firebase",
  "firebaseapp.com": "firebase", "lojaintegrada.com.br": "loja-integrada", "mercadoshops.com.br": "mercado-shops",
  "yampi.io": "yampi", "nuvemshop.com.br": "nuvemshop", "mitiendanube.com": "nuvemshop", "tray.com.br": "tray",
  "vtexcommercestable.com.br": "vtex",
  "lojavirtualnuvem.com.br": "nuvemshop", "awsli.com.br": "loja-integrada", "commercesuite.com.br": "tray",
  "yampi.com.br": "yampi", "bagy.com.br": "bagy", "loja2.com.br": "loja2", "myvtex.com": "vtex",
  "company.site": "ecwid", "wix.com": "wix", "webnode.page": "webnode", "webnode.com.br": "webnode",
  "squarespace.com": "squarespace", "weebly.com": "weebly",
};

/** registrável -> plataforma social. */
const SOCIAIS: Readonly<Record<string, string>> = {
  "instagram.com": "instagram", "instagr.am": "instagram", "facebook.com": "facebook", "fb.com": "facebook",
  "fb.me": "facebook", "fb.watch": "facebook", "twitter.com": "x", "x.com": "x", "tiktok.com": "tiktok",
  "youtube.com": "youtube", "youtu.be": "youtube", "linkedin.com": "linkedin", "kwai.com": "kwai",
  "pinterest.com": "pinterest", "threads.net": "threads", "threads.com": "threads", "t.me": "telegram",
  "telegram.me": "telegram", "telegram.org": "telegram",
};
/** registrável -> encurtador / link na bio. */
const ENCURTADORES: Readonly<Record<string, string>> = {
  "linktr.ee": "linktree", "beacons.ai": "beacons", "bio.link": "biolink", "campsite.bio": "campsite",
  "lnk.bio": "lnkbio", "taplink.cc": "taplink", "wa.link": "wa.link", "bit.ly": "bitly", "tinyurl.com": "tinyurl",
  "t.co": "t.co", "goo.gl": "goo.gl", "ow.ly": "ow.ly", "is.gd": "is.gd", "cutt.ly": "cuttly", "rb.gy": "rebrandly",
  "lnkd.in": "linkedin", "buff.ly": "buffer", "shorturl.at": "shorturl", "tiny.cc": "tiny.cc", "s.id": "s.id",
  "l.wl.co": "whatsapp", "linkin.bio": "linkinbio", "msha.ke": "milkshake", "solo.to": "solo.to", "wa.me": "whatsapp", "whatsapp.com": "whatsapp",
};
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const ROTULO = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOST_LOCAL = /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/;
const MAX_ENTRADA = 2048;

function rejeita(motivo: MotivoRejeicao): SiteResultado {
  return { ok: false, motivo };
}

function decod(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

/** Primeiro rótulo de caminho (segmentos já separados pelo WHATWG), decodificado. */
function segmentos(pathname: string): string[] {
  return pathname.split("/").filter(Boolean).map((s) => decod(s) ?? "");
}

const RESERVADOS_IG = new Set(["p", "reel", "reels", "explore", "stories", "accounts", "tv", "direct", "about", "legal", "web", "developer", "oauth", "challenge", "s"]);
const RESERVADOS_X = new Set(["i", "intent", "share", "home", "search", "hashtag", "explore", "login", "settings", "messages", "notifications", "compose"]);
const RESERVADOS_FB = new Set(["profile.php", "pages", "groups", "share", "sharer", "sharer.php", "watch", "people", "events", "marketplace", "login", "dialog", "plugins", "tr", "hashtag", "photo", "photo.php", "permalink.php", "story.php", "reel", "reels", "gaming", "help", "policies", "business", "ads", "l.php", "login.php", "public"]);
const RESERVADOS_GERAL = new Set(["share", "login", "signup", "search", "explore", "home", "about", "help", "privacy", "terms"]);

function handleValido(s: string | undefined, re: RegExp, reservados: ReadonlySet<string>): string | null {
  if (!s) return null;
  const h = s.replace(/^@/, "").toLowerCase();
  return re.test(h) && !reservados.has(h) ? h : null;
}

function extrairHandle(plataforma: string, url: URL): string | null {
  const seg = segmentos(url.pathname);
  const s0 = seg[0];
  switch (plataforma) {
    case "instagram": return handleValido(s0, /^[a-z0-9._]{1,30}$/, RESERVADOS_IG);
    case "x": return handleValido(s0, /^[a-z0-9_]{1,15}$/, RESERVADOS_X);
    case "facebook": return handleValido(s0, /^[a-z0-9.\-]{5,50}$/, RESERVADOS_FB);
    case "tiktok": return s0?.startsWith("@") ? handleValido(s0, /^[a-z0-9._]{2,24}$/, new Set()) : null;
    case "youtube":
      if (s0?.startsWith("@")) return handleValido(s0, /^[a-z0-9._\-]{3,30}$/, new Set());
      if (s0 === "c" || s0 === "user") return handleValido(seg[1], /^[a-z0-9._\-]{1,100}$/, new Set());
      return null;
    case "linkedin":
      return s0 === "company" || s0 === "in" || s0 === "showcase" ? handleValido(seg[1], /^[a-z0-9\-_%.]{2,100}$/, new Set()) : null;
    case "telegram": return handleValido(s0, /^[a-z0-9_]{5,32}$/, new Set(["joinchat", "share", "s", "addstickers", "proxy"]));
    case "threads": return s0?.startsWith("@") ? handleValido(s0, /^[a-z0-9._]{1,30}$/, new Set()) : null;
    case "pinterest": return handleValido(s0, /^[a-z0-9_]{3,30}$/, RESERVADOS_GERAL);
    case "kwai": return handleValido(s0?.startsWith("@") ? s0 : undefined, /^[a-z0-9._]{2,30}$/, new Set());
    case "linktree": case "beacons": case "biolink": case "campsite": case "lnkbio": case "taplink": case "linkinbio": case "solo.to":
      return handleValido(s0, /^[a-z0-9._\-]{2,50}$/, RESERVADOS_GERAL);
    default: return null;
  }
}

function extrairLojista(plataforma: string, url: URL, sub: string[]): string | null {
  const seg = segmentos(url.pathname);
  const s0 = seg[0]?.toLowerCase();
  const ok = (v: string | undefined, re = /^[a-z0-9._\-@]{2,80}$/) => (v && re.test(v.toLowerCase()) ? v.toLowerCase().replace(/^@/, "") : null);
  switch (plataforma) {
    case "shopee": {
      if (!s0 || ["search", "cart", "user", "mall", "flash_sale", "daily_discover", "buyer", "m", "list"].includes(s0)) return null;
      const m = /-i\.(\d+)\.\d+$/.exec(seg[0] ?? ""); // produto: -i.<shopid>.<itemid>
      if (m) return `shop:${m[1]}`;
      if (s0 === "product") return seg[1] && /^\d+$/.test(seg[1]) ? `shop:${seg[1]}` : null;
      return ok(s0);
    }
    case "mercadolivre":
      if (sub[0] === "perfil") return ok(s0);
      return s0 === "loja" || s0 === "tienda" ? ok(seg[1]) : null;
    case "amazon": { const v = url.searchParams.get("seller") ?? url.searchParams.get("me"); return v && /^[A-Z0-9]{8,20}$/i.test(v) ? v.toUpperCase() : null; }
    case "magalu":
      return s0 === "loja" || s0 === "lojista" ? ok(seg[1]) : url.hostname.includes("magazinevoce") ? ok(s0) : null;
    case "aliexpress": {
      const i = seg.findIndex((x) => x.toLowerCase() === "store");
      return i >= 0 && seg[i + 1] && /^\d+$/.test(seg[i + 1]!) ? seg[i + 1]! : null;
    }
    case "elo7": {
      const sb = sub.find((x) => !SUB_RESERVADOS.has(x));
      return sb ? ok(sb) : s0 && !["produto", "busca", "categoria", "loja"].includes(s0) ? ok(s0) : null;
    }
    case "ifood": return s0 === "delivery" && seg[2] ? ok(seg[2]) : null;
    case "enjoei": return s0?.startsWith("@") ? ok(s0) : null;
    default: return null;
  }
}

/** Resolve o sufixo público (nº de rótulos) de uma lista de rótulos do host. */
function tamanhoSufixo(labels: string[]): number {
  // sufixo MAIS LONGO da lista: do maior número de rótulos para o menor (3 -> 2 -> 1)
  for (let n = Math.min(3, labels.length); n >= 2; n--) {
    if (SUFIXOS.has(labels.slice(-n).join("."))) return n;
  }
  return 1;
}

/** Casa o host (ou um sufixo dele, em fronteira de rótulo) com as chaves do mapa; devolve a plataforma e a chave. */
function buscaHost(mapa: Readonly<Record<string, string>>, labels: string[]): { chave: string; valor: string } | null {
  for (let i = 0; i < labels.length - 1; i++) {
    const k = labels.slice(i).join(".");
    const v = mapa[k];
    if (v) return { chave: k, valor: v };
  }
  return null;
}

/**
 * Marketplaces: o host pertence a um terceiro e vários lojistas o compartilham; nunca geram `dominioKey`.
 * Lista versionada (adicione aqui; suba a versão).
 */
export const MARKETPLACES_VERSAO = "2026-12-22.2";
const MARKETPLACES: Readonly<Record<string, string>> = {
  "shopee.com.br": "shopee", "shopee.com": "shopee",
  "mercadolivre.com.br": "mercadolivre", "mercadolivre.com": "mercadolivre", "mercadolibre.com": "mercadolivre",
  "amazon.com.br": "amazon", "amazon.com": "amazon",
  "magazineluiza.com.br": "magalu", "magalu.com": "magalu", "magazinevoce.com.br": "magalu",
  "americanas.com.br": "americanas", "lojasamericanas.com.br": "americanas", "submarino.com.br": "americanas",
  "shein.com.br": "shein", "shein.com": "shein",
  "aliexpress.com": "aliexpress", "aliexpress.us": "aliexpress",
  "elo7.com.br": "elo7", "ifood.com.br": "ifood", "enjoei.com.br": "enjoei",
  "hotmart.com": "hotmart", "kiwify.com.br": "kiwify", "eduzz.com": "eduzz",
};
const SUB_RESERVADOS = new Set(["www", "lista", "produto", "perfil", "m", "pt", "br", "loja", "api", "mobile"]);

/**
 * Analisa UM candidato já recortado. Exposta para quem já tem o campo "site" isolado; para texto livre use
 * `analisarSite` / `extrairSites`.
 */
export function analisarCandidato(bruto: string): SiteResultado {
  if (typeof bruto !== "string") return rejeita("vazio");
  const c = bruto.trim();
  if (!c) return rejeita("vazio");
  if (c.length > MAX_ENTRADA) return rejeita("muito_longo");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(c)) return rejeita("url_invalida");

  let alvo: string;
  if (/^https?:\/\//i.test(c)) alvo = c;
  else if (c.startsWith("//")) alvo = `https:${c}`;
  else if (/^[a-z][a-z0-9+.\-]*:/i.test(c) && !/^[^:/?#@\\]+:\d+(?:[/?#\\]|$)/.test(c)) return rejeita("esquema_nao_suportado"); // mailto:, javascript:, tel:, ftp:, "http:x"; "loja.com:8080" passa
  else alvo = `https://${c}`;

  let url: URL;
  try { url = new URL(alvo); } catch { return rejeita("url_invalida"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") return rejeita("esquema_nao_suportado");
  if (url.username || url.password) return rejeita("userinfo");

  let host = url.hostname.toLowerCase();
  if (host.startsWith("[")) return rejeita("ip");
  if (host.endsWith(".")) host = host.replace(/\.+$/, "");
  if (!host) return rejeita("url_invalida");
  if (IPV4.test(host)) return rejeita("ip");
  if (HOST_LOCAL.test(host)) return rejeita("host_local");
  if (host.length > 253) return rejeita("rotulo_invalido");

  let labels = host.split(".");
  if (labels.length < 2) return rejeita("host_sem_ponto");
  if (labels.some((l) => !ROTULO.test(l))) return rejeita("rotulo_invalido");
  const tld = labels[labels.length - 1]!;
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) return rejeita("tld_invalido");

  if (labels[0] === "www" && labels.length > 2) labels = labels.slice(1);
  host = labels.join(".");

  const nSuf = tamanhoSufixo(labels);
  if (labels.length <= nSuf) return rejeita("sufixo_publico");
  const sufixo = labels.slice(-nSuf).join(".");
  const registravel = labels.slice(-(nSuf + 1)).join(".");
  const sub = labels.slice(0, -(nSuf + 1));
  const subdominio = sub.length ? sub.join(".") : null;
  const alertas: string[] = [];

  const social = buscaHost(SOCIAIS, labels);
  const encurt = social ? null : buscaHost(ENCURTADORES, labels);
  if (social || encurt) {
    const plataforma = (social ?? encurt)!.valor;
    return {
      ok: true, tipo: social ? "social" : "encurtador", dominioKey: null, registravel: (social ?? encurt)!.chave, host,
      subdominio, sufixo, plataforma, handle: extrairHandle(plataforma, url), alertas,
    };
  }
  const mkt = buscaHost(MARKETPLACES, labels);
  if (mkt) {
    const sb = labels.slice(0, labels.length - mkt.chave.split(".").length);
    return {
      ok: true, tipo: "marketplace", dominioKey: null, registravel: mkt.chave, host, subdominio: sb.length ? sb.join(".") : null,
      sufixo, plataforma: mkt.valor, handle: extrairLojista(mkt.valor, url, sb), alertas,
    };
  }

  // marca conhecida como rótulo à esquerda de outro registrável (instagram.com.evil.com)
  const sobra = labels.slice(0, -(nSuf + 1));
  for (let i = 0; i < sobra.length; i++) {
    const par = sobra.slice(i, i + 2).join(".");
    if (SOCIAIS[par] || ENCURTADORES[par] || SOCIAIS[sobra.slice(i).join(".")] || ENCURTADORES[sobra.slice(i).join(".")]) {
      alertas.push("marca_em_subdominio");
      break;
    }
  }
  const plataforma = PLATAFORMAS[sufixo] ?? null;
  let chave: string | null = registravel;
  if (IDENTIFICA_POR_CAMINHO.has(sufixo)) {
    const seg0 = segmentos(url.pathname)[0]?.toLowerCase();
    if (seg0 && /^[a-z0-9._~-]{1,100}$/.test(seg0) && seg0 !== "." && seg0 !== "..") chave = `${host}/${seg0}`;
    else { chave = null; alertas.push("site_nao_identificado"); }
  }
  return { ok: true, tipo: "proprio", dominioKey: chave, registravel, host, subdominio, sufixo, plataforma, handle: null, alertas };
}

const BORDA_INI = /^[<(\[{"'«“‘`*_]+/;
const BORDA_FIM = /[>)\]}"'»”’`*_.,;:!?]+$/;

/** Recorta candidatos de URL/host de um texto livre. NUNCA chama `new URL`. */
export function recortarCandidatos(texto: unknown): string[] {
  if (typeof texto !== "string") return [];
  const out: string[] = [];
  for (const bruto of texto.slice(0, 20000).split(/[\s,;|]+/)) {
    const t = bruto.replace(BORDA_INI, "").replace(BORDA_FIM, "");
    if (!t) continue;
    if (/^https?:\/\//i.test(t) || t.startsWith("//")) { out.push(t); continue; }
    // "host.tld" (com ou sem caminho/porta): precisa de ponto antes do primeiro / ? #
    const fim = t.search(/[/?#]/);
    const hostParte = fim === -1 ? t : t.slice(0, fim);
    if (/\./.test(hostParte) && !hostParte.startsWith(".")) out.push(t);
    else if (/^[a-z][a-z0-9+.\-]*:/i.test(t) && !/^[^:/?#@\\]+:\d+/.test(t)) out.push(t); // mailto:, javascript:... => rejeitado adiante
  }
  return out;
}

/** Todos os sites do texto livre, na ordem, com o resultado de cada um (sem deduplicar). */
export function analisarSites(texto: unknown): Array<{ candidato: string; resultado: SiteResultado }> {
  return recortarCandidatos(texto).map((candidato) => ({ candidato, resultado: analisarCandidato(candidato) }));
}

/** Primeiro candidato aceito do texto; se nenhum for aceito, o motivo do primeiro candidato. */
export function analisarSite(texto: unknown): SiteResultado {
  if (typeof texto !== "string" || !texto.trim()) return rejeita("vazio");
  const todos = analisarSites(texto);
  if (!todos.length) return rejeita("sem_candidato");
  return todos.find((x) => x.resultado.ok)?.resultado ?? todos[0]!.resultado;
}

/** Atalho: chave de domínio próprio da loja ou null (social, encurtador, rejeitado). */
export function dominioKey(texto: unknown): string | null {
  const r = analisarSite(texto);
  return r.ok ? r.dominioKey : null;
}
