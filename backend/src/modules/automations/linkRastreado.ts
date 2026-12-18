/**
 * IG.7b/2: link rastreado `/r/:token/:ref` (plano, IG.7, rodada redonda 4). O destino fica no servidor, em
 * automation_links (um por versão e nó; a versão é imutável e o destino entra no hash do grafo), nunca na URL:
 * sem redirecionamento aberto. Só https, sem encurtador conhecido e com domínio na lista do ADMIN da agência
 * (automation_allowed_domains), conferida na publicação e de novo no clique.
 * `:ref` = `<runId>.<assinatura>`: identifica a execução para gravar o clique (automation_link_clicks) sem deixar
 * forjar clique de outra execução. Assinatura errada: redireciona igual, sem gravar clique.
 * O caminho de 1 segmento `/r/:token` continua sendo a página pública do relatório (SPA).
 * Tudo atrás de IG_FLOW_STEPS_V1B_ENABLED; desligada, a rota responde 404 e nada é gravado.
 * SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor. Log sem token, destino ou execução.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Grafo } from "./graph.js";
import { dominioPermitido, linkValido, nosComLink } from "./passosV1b.js";

type Sql = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
};

export const TOKEN_LINK_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const REF_CLIQUE_RE = /^([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{22})$/;
const ASSINATURA_CHARS = 22;

/** Id aleatório com prefixo, sem importar o cliente do banco (o módulo fica testável sem env) e sem ler o relógio. */
const novoId = (prefixo: string) => `${prefixo}_${randomBytes(12).toString("base64url")}`;

/** Base pública do app: PUBLIC_BASE_URL, senão FRONTEND_URL (mesma regra de report.links.ts, sem importar o env validado). */
export function publicBaseUrl(env: Record<string, string | undefined> = process.env): string {
  return (env.PUBLIC_BASE_URL || env.FRONTEND_URL || "").replace(/\/+$/, "");
}

/** 24 bytes aleatórios (32 caracteres base64url); nunca derivado do destino. */
export function novoTokenLink(): string {
  return randomBytes(24).toString("base64url");
}

/** Chave da assinatura do clique, derivada do COOKIE_SECRET (sem segredo novo). Sem ele: null (nada confere). */
export function chaveClique(env: Record<string, string | undefined> = process.env): string | null {
  const s = env.COOKIE_SECRET;
  return typeof s === "string" && s.length >= 16 ? createHmac("sha256", s).update("ig-link-clique:v1").digest("base64url") : null;
}

export function assinarClique(token: string, runId: string, chave: string): string {
  return createHmac("sha256", chave).update(`${token}.${runId}`, "utf8").digest("base64url").slice(0, ASSINATURA_CHARS);
}

/** URL que vai no Direct. Sem chave, a parte da execução não confere e o clique não é gravado (o link funciona). */
export function urlRastreada(token: string, runId: string, env: Record<string, string | undefined> = process.env): string {
  const chave = chaveClique(env);
  const sig = chave ? assinarClique(token, runId, chave) : "x".repeat(ASSINATURA_CHARS);
  return `${publicBaseUrl(env)}/r/${token}/${runId}.${sig}`;
}

/** Execução do `:ref` quando a assinatura confere; senão null. */
export function execucaoDoClique(token: string, ref: string, chave: string | null): string | null {
  const m = REF_CLIQUE_RE.exec(ref);
  if (!m || !chave) return null;
  const [, runId, sig] = m;
  const esperada = Buffer.from(assinarClique(token, runId!, chave), "utf8");
  const recebida = Buffer.from(sig!, "utf8");
  return esperada.length === recebida.length && timingSafeEqual(esperada, recebida) ? runId! : null;
}

/** Pré-visualização de link (Instagram, Facebook, WhatsApp) e robôs: redireciona, mas não conta clique. */
export function ehRobo(userAgent: string | undefined): boolean {
  const ua = userAgent ?? "";
  return !ua.trim() || /bot\b|bot\/|crawler|spider|preview|facebookexternalhit|facebot|meta-externalagent|whatsapp|slurp|curl|wget|python-requests|headless/i.test(ua);
}

export async function dominiosLiberados(tx: Sql, organizationId: string): Promise<string[]> {
  const linhas = await tx.$queryRaw<Array<{ domain: string }>>`
    SELECT domain FROM automation_allowed_domains WHERE organization_id = ${organizationId}`;
  return linhas.map((l) => l.domain);
}

/** Domínios do link na publicação (o formato já foi conferido em errosPassosV1b). */
export async function errosLinksDaPublicacao(tx: Sql, p: { organizationId: string; grafo: Grafo }): Promise<string[]> {
  const comLink = nosComLink(p.grafo).filter((n) => linkValido(n.link));
  if (!comLink.length) return [];
  const lista = await dominiosLiberados(tx, p.organizationId);
  return comLink
    .filter((n) => !dominioPermitido(n.link as string, lista))
    .map((n) => `link de ${n.id}: domínio fora da lista liberada pelo ADMIN da agência`);
}

/** Um destino por nó da versão recém-publicada. */
export async function gravarLinksDaVersao(
  tx: Sql,
  p: { clientId: string; organizationId: string; flowId: string; versionId: string; grafo: Grafo },
): Promise<number> {
  let n = 0;
  for (const no of nosComLink(p.grafo)) {
    if (!linkValido(no.link)) continue;
    n += await tx.$executeRaw`
      INSERT INTO automation_links (id, client_id, organization_id, flow_id, flow_version_id, node_id, token, destination_url)
      VALUES (${novoId("alk")}, ${p.clientId}, ${p.organizationId}, ${p.flowId}, ${p.versionId}, ${no.id}, ${novoTokenLink()}, ${no.link})
      ON CONFLICT (flow_version_id, node_id) DO NOTHING`;
  }
  return n;
}

/** Token do link do nó na versão da execução (do mesmo cliente); null se a versão não tem destino gravado. */
export async function tokenDoLink(tx: Sql, p: { clientId: string; flowVersionId: string; nodeId: string }): Promise<string | null> {
  const [l] = await tx.$queryRaw<Array<{ token: string }>>`
    SELECT token FROM automation_links
    WHERE flow_version_id = ${p.flowVersionId} AND node_id = ${p.nodeId} AND client_id = ${p.clientId}`;
  return l?.token ?? null;
}

export type ResultadoClique = { destino: string; gravou: boolean } | null;

/**
 * Clique: destino do token se o fluxo está no ar e o domínio segue liberado; null = 404 (fluxo pausado,
 * token desconhecido, domínio tirado da lista). Grava o clique só com assinatura certa, execução da mesma
 * versão e cliente, GET e sem cara de robô.
 */
export async function resolverClique(
  db: Sql,
  p: { token: string; ref: string; agora: Date; userAgent?: string; contar: boolean; env?: Record<string, string | undefined> },
): Promise<ResultadoClique> {
  if (!TOKEN_LINK_RE.test(p.token) || !REF_CLIQUE_RE.test(p.ref)) return null;
  const [l] = await db.$queryRaw<Array<{ id: string; client_id: string; organization_id: string; flow_version_id: string; destination_url: string; status: string }>>`
    SELECT l.id, l.client_id, l.organization_id, l.flow_version_id, l.destination_url, f.status
    FROM automation_links l JOIN automation_flows f ON f.id = l.flow_id AND f.client_id = l.client_id
      AND f.organization_id = l.organization_id
    WHERE l.token = ${p.token}`;
  if (!l || l.status !== "no_ar" || !linkValido(l.destination_url)) return null;
  if (!dominioPermitido(l.destination_url, await dominiosLiberados(db, l.organization_id))) return null;

  const runId = execucaoDoClique(p.token, p.ref, chaveClique(p.env));
  if (!runId || !p.contar || ehRobo(p.userAgent)) return { destino: l.destination_url, gravou: false };
  const n = await db.$executeRaw`
    INSERT INTO automation_link_clicks (id, link_id, run_id, channel_contact_id, client_id, organization_id, clicked_at)
    SELECT ${novoId("alc")}, ${l.id}, r.id, r.channel_contact_id, r.client_id, ${l.organization_id}, ${p.agora}
    FROM automation_runs r
    WHERE r.id = ${runId} AND r.client_id = ${l.client_id} AND r.organization_id = ${l.organization_id}
      AND r.flow_version_id = ${l.flow_version_id}`;
  return { destino: l.destination_url, gravou: n > 0 };
}
