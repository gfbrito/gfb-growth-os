/**
 * IG.9a: o que a tela de automações do Instagram usa do motor. Formulário mínimo (nome, palavras do
 * comentário e resposta) vira um grafo de dois nós (mensagem e fim); a lista lê fluxos, versões e a
 * última execução do cliente. Toda consulta e toda escrita levam o escopo (organização e clientes).
 * Publicar e ativar continuam em fluxoSimulacao.ts (hash, simulação obrigatória).
 */
import { genId } from "../../services/db.js";
import { cancelOpenFor, limitesIgLigados } from "./cancel.js";
import {
  publicarVersaoFluxo,
  versaoFoiSimulada,
  type EscopoFluxo,
  type ErroOperacao,
  type SqlSimulacao,
} from "./fluxoSimulacao.js";
import { MIDIAS_GATILHO_MAX, MIDIA_ID_RE, type Grafo } from "./graph.js";
import { pediuSaida } from "./match.js";

export const NOME_MAX = 80;
export const PALAVRAS_MAX = 10;
export const PALAVRA_MAX = 60;
/** Limite do texto do Direct. */
export const RESPOSTA_MAX = 1000;

export interface Formulario {
  nome: string;
  palavras: string[];
  resposta: string;
  /**
   * IG.poll: posts (id de mídia) em que a automação vale. Lista vazia explícita = qualquer post (a consulta pela API
   * não lê). Ausente (undefined) = não mexe: o grafo sai sem `gatilho.midias` e a seleção já gravada no gatilho fica.
   */
  midias?: string[];
}

/** Posts do formulário: texto ou lista; separa por vírgula, espaço ou quebra de linha; tira vazios e repetidos. */
export function lerMidias(raw: unknown): string[] {
  const partes = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,\s]+/) : [];
  const out: string[] = [];
  for (const p of partes) {
    const t = typeof p === "string" || typeof p === "number" ? String(p).trim() : "";
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

const norm = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Palavras aceitas do formulário: texto ou lista; separa por vírgula ou quebra de linha, tira vazias e repetidas. */
export function lerPalavras(raw: unknown): string[] {
  const partes = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,\n]/) : [];
  const vistas = new Set<string>();
  const out: string[] = [];
  for (const p of partes) {
    if (typeof p !== "string") continue;
    const t = p.trim().replace(/\s+/g, " ");
    if (!t || vistas.has(norm(t))) continue;
    vistas.add(norm(t));
    out.push(t);
  }
  return out;
}

export function validarFormulario(raw: unknown): { ok: true; valor: Formulario } | { ok: false; erros: string[] } {
  const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const erros: string[] = [];
  const nome = typeof b.nome === "string" ? b.nome.trim() : "";
  const resposta = typeof b.resposta === "string" ? b.resposta.trim() : "";
  const palavras = lerPalavras(b.palavras);
  // R8-P1-01: campo ausente (ou null) é diferente de lista vazia: ausente preserva a seleção do gatilho.
  const informouMidias = b.midias !== undefined && b.midias !== null;
  const midias = informouMidias ? lerMidias(b.midias) : [];
  if (!nome) erros.push("Dê um nome à automação.");
  else if (Array.from(nome).length > NOME_MAX) erros.push(`O nome pode ter até ${NOME_MAX} caracteres.`);
  if (palavras.length === 0) erros.push("Informe pelo menos uma palavra que a pessoa vai comentar.");
  else if (palavras.length > PALAVRAS_MAX) erros.push(`Use até ${PALAVRAS_MAX} palavras.`);
  else if (palavras.some((p) => Array.from(p).length > PALAVRA_MAX)) erros.push(`Cada palavra pode ter até ${PALAVRA_MAX} caracteres.`);
  else if (palavras.some((p) => pediuSaida(p))) {
    erros.push("Palavras de saída (sair, parar, pare, cancelar, stop) não podem ligar uma automação.");
  }
  if (!resposta) erros.push("Escreva a resposta que a pessoa recebe no Direct.");
  else if (Array.from(resposta).length > RESPOSTA_MAX) erros.push(`A resposta pode ter até ${RESPOSTA_MAX} caracteres.`);
  if (b.midias !== undefined && b.midias !== null && !Array.isArray(b.midias) && typeof b.midias !== "string") erros.push("Informe os posts como lista.");
  else if (midias.length > MIDIAS_GATILHO_MAX) erros.push(`Use até ${MIDIAS_GATILHO_MAX} posts.`);
  else if (midias.some((m) => !MIDIA_ID_RE.test(m))) erros.push("Cada post deve ser o id numérico da mídia do Instagram.");
  return erros.length > 0 ? { ok: false, erros } : { ok: true, valor: { nome, palavras, resposta, ...(informouMidias ? { midias } : {}) } };
}

export function grafoDoFormulario(flowId: string, f: Pick<Formulario, "palavras" | "resposta"> & { midias?: string[] }): Grafo {
  return {
    schemaVersion: 1,
    id: flowId,
    // Lista informada (mesmo vazia) vai no grafo; ausente, o grafo fica como os antigos (sem o campo).
    gatilho: f.midias !== undefined ? { tipo: "comentario", palavras: f.palavras, midias: f.midias } : { tipo: "comentario", palavras: f.palavras },
    inicio: "resposta",
    nos: [
      { id: "resposta", tipo: "mensagem", sideEffect: "envio", texto: f.resposta },
      { id: "fim", tipo: "fim", sideEffect: "nenhum" },
    ],
    arestas: [{ de: "resposta", rotulo: "proximo", para: "fim" }],
  };
}

/** Lê de volta o grafo do formulário; null quando o grafo é de outro formato (a tela só mostra, não edita). */
export function formularioDoGrafo(g: unknown): Pick<Formulario, "palavras" | "resposta" | "midias"> | null {
  const grafo = g as Partial<Grafo> | null;
  if (!grafo || typeof grafo !== "object" || grafo.gatilho?.tipo !== "comentario") return null;
  const nos = grafo.nos;
  // O hash normaliza a ordem dos nós: acha a mensagem e o fim pelo tipo, não pela posição.
  if (!Array.isArray(nos) || nos.length !== 2) return null;
  const msg = nos.find((n) => n?.tipo === "mensagem");
  const fim = nos.find((n) => n?.tipo === "fim");
  if (!msg || !fim || grafo.inicio !== msg.id || !Array.isArray(grafo.arestas) || grafo.arestas.length !== 1) return null;
  const midias = Array.isArray(grafo.gatilho.midias) ? { midias: [...grafo.gatilho.midias] } : {};
  return { palavras: [...(grafo.gatilho.palavras ?? [])], resposta: (msg as { texto: string }).texto, ...midias };
}

export type EstadoFluxo = "ligado" | "desligado" | "teste";

export function estadoDoStatus(status: string): EstadoFluxo {
  return status === "no_ar" ? "ligado" : status === "em_teste" ? "teste" : "desligado";
}

export interface FluxoLista {
  id: string;
  nome: string;
  estado: EstadoFluxo;
  status: string;
  gatilho: { tipo: "comentario"; palavras: string[]; midias: string[] };
  /** Texto da resposta da versão alvo; null quando o grafo não é do formulário. */
  resposta: string | null;
  editavel: boolean;
  /** IG.9b: grafo da versão alvo (rascunho, senão a publicada), para o editor em lista; null sem versão. */
  grafo: unknown;
  /** 4.12: canal da conta do fluxo (null = fluxo sem conta escolhida, como os da IG.9a). */
  canal: "instagram" | "whatsapp" | null;
  /** 4.12: a conta é um número oficial da Meta (tem janela de 24 h e aceita modelo). */
  oficial: boolean;
  ultimaExecucaoEm: string | null;
  /** Há versão nova ainda não ativada (editada depois de ligada). */
  alteracaoPendente: boolean;
  /** A versão que o botão Ligar ativaria (rascunho, senão a publicada) foi simulada com sucesso. */
  simulada: boolean;
  /** Existe versão para ligar: rascunho, ou publicada em fluxo desligado. */
  podeLigar: boolean;
  atualizadoEm: string;
}

interface LinhaLista {
  id: string;
  name: string;
  status: string;
  client_id: string;
  draft_version_id: string | null;
  current_version_id: string | null;
  draft_graph: unknown;
  current_graph: unknown;
  canal: string | null;
  oficial: boolean | null;
  ultima: Date | null;
  updated_at: Date;
}

export async function listarFluxos(db: SqlSimulacao, scope: EscopoFluxo, clientId: string): Promise<FluxoLista[]> {
  const orgId = scope.organizationId ?? null;
  const clientIds = scope.clientIds ?? null;
  const linhas = await db.$queryRaw<LinhaLista[]>`
    SELECT f.id, f.name, f.status, f.client_id, f.draft_version_id, f.current_version_id, f.updated_at,
      dv.graph AS draft_graph, cv.graph AS current_graph,
      ca.channel AS canal,
      (ca.id IS NOT NULL AND EXISTS (SELECT 1 FROM whatsapp_cloud_accounts w WHERE w.channel_account_id = ca.id)) AS oficial,
      (SELECT max(r.created_at) FROM automation_runs r WHERE r.flow_id = f.id AND r.client_id = f.client_id) AS ultima
    FROM automation_flows f
    LEFT JOIN automation_flow_versions dv ON dv.id = f.draft_version_id AND dv.flow_id = f.id
    LEFT JOIN automation_flow_versions cv ON cv.id = f.current_version_id AND cv.flow_id = f.id
    LEFT JOIN channel_accounts ca ON ca.id = f.channel_account_id AND ca.client_id = f.client_id AND ca.organization_id = f.organization_id
    WHERE f.client_id = ${clientId}
      AND (${orgId}::text IS NULL OR f.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR f.client_id = ANY(${clientIds}::text[]))
    ORDER BY f.created_at DESC, f.id
    LIMIT 200`;
  const out: FluxoLista[] = [];
  for (const l of linhas) {
    const alvo = l.draft_graph ?? l.current_graph ?? null;
    const form = formularioDoGrafo(alvo);
    const base = (l.current_graph ?? l.draft_graph) as Partial<Grafo> | null;
    const palavras = form?.palavras ?? (Array.isArray(base?.gatilho?.palavras) ? [...base!.gatilho!.palavras] : []);
    const midias = form?.midias ?? (Array.isArray(base?.gatilho?.midias) ? [...base!.gatilho!.midias] : []);
    const ligado = l.status === "no_ar" || l.status === "em_teste";
    const alteracaoPendente = ligado && l.draft_version_id !== null;
    const podeLigar = alvo !== null && (!ligado || alteracaoPendente);
    out.push({
      id: l.id,
      nome: l.name,
      estado: estadoDoStatus(l.status),
      status: l.status,
      gatilho: { tipo: "comentario", palavras, midias },
      resposta: form?.resposta ?? null,
      editavel: alvo === null || form !== null,
      grafo: alvo,
      canal: l.canal === "whatsapp" ? "whatsapp" : l.canal === "instagram" ? "instagram" : null,
      oficial: l.canal === "whatsapp" && l.oficial === true,
      ultimaExecucaoEm: l.ultima ? new Date(l.ultima).toISOString() : null,
      alteracaoPendente,
      simulada: podeLigar ? await versaoFoiSimulada(db, { clientId: l.client_id, flowId: l.id, status: l.status, grafo: alvo }) : false,
      podeLigar,
      atualizadoEm: new Date(l.updated_at).toISOString(),
    });
  }
  return out;
}

interface FluxoRow {
  id: string;
  client_id: string;
  organization_id: string;
  status: string;
  current_version_id: string | null;
  draft_version_id: string | null;
}

async function fluxoDoEscopo(db: SqlSimulacao, flowId: string, scope: EscopoFluxo): Promise<FluxoRow | null> {
  const orgId = scope.organizationId ?? null;
  const clientIds = scope.clientIds ?? null;
  const rows = await db.$queryRaw<FluxoRow[]>`
    SELECT id, client_id, organization_id, status, current_version_id, draft_version_id
    FROM automation_flows f
    WHERE f.id = ${flowId}
      AND (${orgId}::text IS NULL OR f.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR f.client_id = ANY(${clientIds}::text[]))
    FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Mantém UMA linha de gatilho de comentário por fluxo, com as palavras da versão (o motor lê a tabela, não o grafo).
 * Duplicatas antigas são apagadas na mesma transação; sobra a mais antiga. Quem chama passa a transação.
 */
export async function sincronizarGatilho(
  db: SqlSimulacao,
  f: { flowId: string; clientId: string; organizationId: string; palavras: string[]; midias?: string[]; agora: Date },
): Promise<void> {
  // IG.poll: com post marcado, o gatilho vale só nele (all_posts falso); lista vazia explícita, em qualquer um.
  // R8-P1-01: sem lista (grafo antigo, sem gatilho.midias), a seleção já gravada (all_posts e media_ids) fica como
  // está; gatilho novo nasce em qualquer post, como antes.
  const preservar = f.midias === undefined;
  const midias = f.midias ?? [];
  const todos = midias.length === 0;
  const ids = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM automation_triggers
    WHERE flow_id = ${f.flowId} AND client_id = ${f.clientId} AND kind = 'comentario'
    ORDER BY created_at, id`;
  if (ids.length === 0) {
    await db.$executeRaw`
      INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, media_ids, keywords, enabled, updated_at)
      VALUES (${genId("atg")}, ${f.flowId}, ${f.clientId}, ${f.organizationId}, 'comentario', ${todos}, ${midias}::text[], ${f.palavras}::text[], true, ${f.agora})`;
    return;
  }
  const manter = ids[0]!.id;
  await db.$executeRaw`
    UPDATE automation_triggers SET keywords = ${f.palavras}::text[],
      all_posts = CASE WHEN ${preservar} THEN all_posts ELSE ${todos} END,
      media_ids = CASE WHEN ${preservar} THEN media_ids ELSE ${midias}::text[] END,
      enabled = true, updated_at = ${f.agora}
    WHERE id = ${manter}`;
  await db.$executeRaw`
    DELETE FROM automation_triggers
    WHERE flow_id = ${f.flowId} AND client_id = ${f.clientId} AND kind = 'comentario' AND id <> ${manter}`;
}

/**
 * IG.9a: callback da ativação (rota de ativar com AUTOMATIONS_UI_ENABLED): as palavras da versão ativada valem no
 * gatilho, na mesma transação. R8-P1-01: versão sem gatilho.midias (antiga) não mexe na seleção de posts do gatilho;
 * lista vazia explícita amplia para qualquer post.
 */
export function gatilhoAoAtivar(agora: Date) {
  return async (tx: SqlSimulacao, c: { flowId: string; clientId: string; organizationId: string; graph: Grafo }): Promise<void> => {
    const palavras = c.graph.gatilho?.palavras;
    if (!Array.isArray(palavras) || palavras.length === 0) return;
    const midias = Array.isArray(c.graph.gatilho?.midias) ? c.graph.gatilho.midias : undefined;
    await sincronizarGatilho(tx, { flowId: c.flowId, clientId: c.clientId, organizationId: c.organizationId, palavras, midias, agora });
  };
}

export type ResultadoGravacao = { ok: true; flowId: string; versionId: string; version: number } | ErroOperacao;

async function emTx<T>(db: SqlSimulacao, fn: (tx: SqlSimulacao) => Promise<T>): Promise<T> {
  return db.$transaction ? db.$transaction(fn) : fn(db);
}

export async function criarFluxo(
  db: SqlSimulacao,
  p: { clientId: string; organizationId: string; form: Formulario; actorUserId: string; agora: Date; scope: EscopoFluxo },
): Promise<ResultadoGravacao> {
  return emTx(db, async (tx) => {
    const flowId = genId("afl");
    await tx.$executeRaw`
      INSERT INTO automation_flows (id, client_id, organization_id, name, status, created_at, updated_at)
      VALUES (${flowId}, ${p.clientId}, ${p.organizationId}, ${p.form.nome}, 'rascunho', ${p.agora}, ${p.agora})`;
    const r = await publicarVersaoFluxo(tx, {
      flowId,
      grafo: grafoDoFormulario(flowId, p.form),
      actorUserId: p.actorUserId,
      agora: p.agora,
      scope: p.scope,
    });
    if (!r.ok) throw Object.assign(new Error("publicar"), { erro: r });
    await sincronizarGatilho(tx, { flowId, clientId: p.clientId, organizationId: p.organizationId, palavras: p.form.palavras, midias: p.form.midias, agora: p.agora });
    return { ok: true as const, flowId, versionId: r.versionId, version: r.version };
  }).catch((e: unknown) => {
    const erro = (e as { erro?: ErroOperacao }).erro;
    if (erro) return erro;
    throw e;
  });
}

export async function editarFluxo(
  db: SqlSimulacao,
  p: { flowId: string; form: Formulario; actorUserId: string; agora: Date; scope: EscopoFluxo },
): Promise<ResultadoGravacao> {
  return emTx(db, async (tx): Promise<ResultadoGravacao> => {
    const fl = await fluxoDoEscopo(tx, p.flowId, p.scope);
    if (!fl) return { ok: false, status: 404, code: "FLOW_NOT_FOUND", error: "Fluxo não encontrado." };
    const r = await publicarVersaoFluxo(tx, {
      flowId: fl.id,
      grafo: grafoDoFormulario(fl.id, p.form),
      actorUserId: p.actorUserId,
      agora: p.agora,
      scope: p.scope,
    });
    if (!r.ok) throw Object.assign(new Error("publicar"), { erro: r });
    await tx.$executeRaw`UPDATE automation_flows SET name = ${p.form.nome}, updated_at = ${p.agora} WHERE id = ${fl.id}`;
    // No ar, as palavras novas só valem quando a versão nova for ativada (depois de simular).
    if (fl.status !== "no_ar" && fl.status !== "em_teste") {
      await sincronizarGatilho(tx, { flowId: fl.id, clientId: fl.client_id, organizationId: fl.organization_id, palavras: p.form.palavras, midias: p.form.midias, agora: p.agora });
    }
    return { ok: true, flowId: fl.id, versionId: r.versionId, version: r.version };
  }).catch((e: unknown) => {
    const erro = (e as { erro?: ErroOperacao }).erro;
    if (erro) return erro;
    throw e;
  });
}

export type ResultadoDesligar = { ok: true; flowId: string; status: "pausada" } | ErroOperacao;

export async function desligarFluxo(
  db: SqlSimulacao,
  p: { flowId: string; motivo?: string; actorUserId: string; agora: Date; scope: EscopoFluxo },
): Promise<ResultadoDesligar> {
  return emTx(db, async (tx): Promise<ResultadoDesligar> => {
    const fl = await fluxoDoEscopo(tx, p.flowId, p.scope);
    if (!fl) return { ok: false, status: 404, code: "FLOW_NOT_FOUND", error: "Fluxo não encontrado." };
    if (fl.status !== "no_ar" && fl.status !== "em_teste") {
      return { ok: false, status: 409, code: "NOT_RUNNING", error: "A automação já está desligada." };
    }
    await tx.$executeRaw`UPDATE automation_flows SET status = 'pausada', updated_at = ${p.agora} WHERE id = ${fl.id}`;
    if (limitesIgLigados()) await cancelOpenFor(tx, { tipo: "fluxo", clientId: fl.client_id, flowId: fl.id }, "fluxo desligado", p.agora);
    const motivo = p.motivo?.trim() ? p.motivo.trim().slice(0, 200) : "Automação desligada pela tela";
    const after = JSON.stringify({ acao: "fluxo_desligado", status: "pausada" });
    const before = JSON.stringify({ status: fl.status });
    await tx.$executeRaw`
      INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
      VALUES (${fl.organization_id}, ${fl.client_id}, ${p.actorUserId}, 'pausa', ${fl.id}, ${before}::jsonb, ${after}::jsonb, ${motivo})`;
    return { ok: true, flowId: fl.id, status: "pausada" };
  });
}
