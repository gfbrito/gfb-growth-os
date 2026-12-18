/**
 * IG.8/a: publicação com hash estável do grafo normalizado, simulador em modo `simulacao`
 * (sem efeito real, com contato fictício ou escolhido) e trava de ativação por hash simulado.
 *
 * Sem migração nova: o comprovante de simulação bem-sucedida fica no campo JSON `after` da
 * tabela `governance_events` (`kind = 'fluxo'`, `target = flowId`, sem dados pessoais).
 * Sem relógio próprio: `agora` é sempre recebido por parâmetro.
 */
import { genId } from "../../services/db.js";
import { contatoDescadastrado } from "../channels/sendAllowed.js";
import { variaveisDoContato, type Efeito, type Evento, type StatusExecucao } from "./engine.js";
import { condicoesV2On, ETAPAS_CONDICAO, grafoUsaLead, ORIGENS_CONDICAO } from "./condicao.js";
import { lerContaOficial, lerLeadCondicao, lerUltimaEntrada } from "./contatoDados.js";
import { modelosDoGrafo, modelosMotorOn } from "./modeloMotor.js";
import { porta } from "./portas.js";
import { validarGrafo, type Grafo } from "./graph.js";
import { bytesPiorCaso, errosPassosSoInstagram, errosPassosV1, passosV1On, TEXTO_DIRECT_UTIL_BYTES } from "./passosV1.js";
import { errosPassosV1b, LINK_SIMULADO, MARCA_LINK, passosV1bOn } from "./passosV1b.js";
import { errosLinksDaPublicacao, publicBaseUrl, gravarLinksDaVersao } from "./linkRastreado.js";
import { alvosCobertura, hashGrafo, normalizarGrafo } from "./hash.js";
import { politicaInstagramSimulada, politicaWhatsApp, type ContaCanal, type ContatoCanal, type PoliticaCanal } from "./policy.js";
import { simular, type EntradaSimulador } from "./simulador.js";
import { gravarTetoFluxo, lerTetoSimulado, tetosDiariosOn, type TetoSimulado } from "./tetoDiario.js";

export interface SqlSimulacao {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
  $transaction?<T>(fn: (tx: SqlSimulacao) => Promise<T>): Promise<T>;
}

async function emTransacao<T>(db: SqlSimulacao, fn: (tx: SqlSimulacao) => Promise<T>): Promise<T> {
  return db.$transaction ? db.$transaction(fn) : fn(db);
}

export interface EscopoFluxo {
  organizationId?: string;
  clientIds?: string[];
}

export interface SimulacaoContatoInput {
  nome?: string;
  /** 4.12: usuário fictício, para {{username}} dos modelos no WhatsApp. */
  username?: string;
  etiquetas?: string[];
  campos?: Record<string, string>;
  saiu?: boolean;
  ultimaMensagemEm?: string | null;
  /** 4.9: etapa e origem do lead do contato fictício (só valem com AUTOMATION_CONDITIONS_V2_ENABLED). */
  etapa?: string;
  origem?: string;
  /** IG.7b/2: ref do ig.me de origem do contato fictício (só vale com IG_FLOW_STEPS_V1B_ENABLED). */
  ref?: string;
}

export interface SimulacaoEventoInput {
  id?: string;
  tipo: "comentario" | "mensagem" | "tempo";
  texto?: string;
  em?: string;
  avancarHoras?: number;
}

export interface PassoSimulado {
  ordem: number;
  nodeId: string;
  passagem: number;
  tipo: Efeito["tipo"];
  simulado: true;
  descricao: string;
  detalhe: Record<string, unknown>;
}

export interface CoberturaSimulacao {
  completa: boolean;
  nosEnvioTotal: string[];
  nosEnvioCobertos: string[];
  nosEnvioFaltantes: string[];
  ramosBotoesTotal: string[];
  ramosBotoesCobertos: string[];
  ramosBotoesFaltantes: string[];
}

export interface RelatoSimulacao {
  modo: "simulacao";
  aviso: string;
  flowId: string;
  versionId: string;
  version: number;
  graphHash: string;
  contatoTipo: "ficticio" | "escolhido";
  descadastroConferido: boolean;
  sucesso: boolean;
  motivoFalha: string | null;
  gatilhoCasou: boolean;
  statusFinal: StatusExecucao | null;
  motivoParada: string | null;
  passos: PassoSimulado[];
  envios: Array<{ nodeId: string; passagem: number; texto: string; opcoes?: string[]; estilo?: "botoes" | "respostas_rapidas"; imagem?: string }>;
  relato: string[];
  cobertura: CoberturaSimulacao;
  liberadoParaAtivar: boolean;
  /** 4.6: teto do dia do fluxo e do chip, quanto já foi usado e se a próxima mensagem seria segurada. Só com AUTOMATION_DAILY_CAPS_ENABLED=1; ausente com a chave desligada. */
  tetoEstimado?: TetoSimulado;
}

export type ErroOperacao = {
  ok: false;
  status: number;
  code: string;
  error: string;
  erros?: string[];
  faltantes?: { nosEnvio: string[]; ramosBotoes: string[] };
};

export type ResultadoPublicacao =
  | { ok: true; flowId: string; versionId: string; version: number; graphHash: string; publishedAt: string; tetoDiario?: number }
  | ErroOperacao;

export type ResultadoSimulacaoFluxo = { ok: true; resultado: RelatoSimulacao } | ErroOperacao;

export type ResultadoAtivacao =
  | {
      ok: true;
      flowId: string;
      status: "no_ar" | "em_teste";
      versionId: string;
      version: number;
      graphHash: string;
      exigiuSimulacao: boolean;
    }
  | ErroOperacao;

export const AVISO_SIMULACAO = "Simulação: nada foi enviado ao Instagram.";
export const AVISO_DESCADASTRO_NAO_CONFERIDO = "Aviso: descadastro não conferido (chave de hash ausente).";

interface FlowRow {
  id: string;
  client_id: string;
  organization_id: string;
  channel_account_id: string | null;
  name: string;
  status: string;
  draft_version_id: string | null;
  current_version_id: string | null;
}

interface VersionRow {
  id: string;
  flow_id: string;
  client_id: string;
  organization_id: string;
  version: number;
  schema_version: number;
  graph: Grafo;
  graph_hash: string;
  published_at: Date | null;
  published_by_user_id: string | null;
}

interface ContactRow {
  id: string;
  client_id: string;
  organization_id: string;
  channel: string;
  external_id: string;
  tags: string[] | null;
  custom_fields: unknown;
  last_inbound_at: Date | null;
  lead_ref: string | null;
  channel_account_id: string;
  origin_kind: string | null;
  origin_ref: string | null;
}

interface SimulacaoGovRow {
  after: {
    nosEnvioCobertos?: unknown;
    ramosBotoesCobertos?: unknown;
  } | null;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

async function buscarFluxoNoEscopo(
  db: SqlSimulacao,
  flowId: string,
  scope: EscopoFluxo,
  forUpdate = false,
): Promise<FlowRow | null> {
  const orgId = scope.organizationId ?? null;
  const clientIds = scope.clientIds ?? null;
  const rows = forUpdate
    ? await db.$queryRaw<FlowRow[]>`
        SELECT id, client_id, organization_id, channel_account_id, name, status, draft_version_id, current_version_id
        FROM automation_flows f
        WHERE f.id = ${flowId}
          AND (${orgId}::text IS NULL OR f.organization_id = ${orgId}::text)
          AND (${clientIds}::text[] IS NULL OR f.client_id = ANY(${clientIds}::text[]))
        FOR UPDATE`
    : await db.$queryRaw<FlowRow[]>`
        SELECT id, client_id, organization_id, channel_account_id, name, status, draft_version_id, current_version_id
        FROM automation_flows f
        WHERE f.id = ${flowId}
          AND (${orgId}::text IS NULL OR f.organization_id = ${orgId}::text)
          AND (${clientIds}::text[] IS NULL OR f.client_id = ANY(${clientIds}::text[]))`;
  return rows[0] ?? null;
}

/** `paraExecucao`: versão já publicada (simular, ativar); não revalida a condição, como antes da 4.9. Só a publicação confere a condição. */
function validarGrafoSeguro(raw: unknown, paraExecucao = false): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["grafo ausente ou inválido"];
  const g = raw as Record<string, unknown>;
  const erros: string[] = [];
  if (typeof g.id !== "string" || g.id.trim() === "") erros.push("id do grafo obrigatório");
  if (typeof g.inicio !== "string" || g.inicio.trim() === "") erros.push("nó de início obrigatório");
  const gat = g.gatilho as Record<string, unknown> | undefined;
  if (!gat || typeof gat !== "object" || !Array.isArray(gat.palavras) || gat.palavras.some((p) => typeof p !== "string" || p.trim() === "")) {
    erros.push("gatilho sem palavra válida");
  }
  if (!Array.isArray(g.nos)) {
    erros.push("lista de nós obrigatória");
  } else {
    for (let i = 0; i < g.nos.length; i++) {
      const no = g.nos[i] as Record<string, unknown> | null;
      if (!no || typeof no !== "object" || Array.isArray(no) || typeof no.id !== "string" || no.id.trim() === "") {
        erros.push(`nó ${i + 1} inválido`);
        continue;
      }
      if (no.tipo === "botoes" && (!Array.isArray(no.opcoes) || no.opcoes.some((o) => typeof o !== "string"))) {
        erros.push(`nó de botões ${no.id} sem lista válida de opções`);
      }
      if ((no.tipo === "mensagem" || no.tipo === "botoes" || no.tipo === "pedir_dado") && typeof no.texto !== "string") {
        erros.push(`nó ${no.id} sem texto`);
      }
    }
  }
  if (!Array.isArray(g.arestas)) {
    erros.push("lista de arestas obrigatória");
  } else {
    for (let i = 0; i < g.arestas.length; i++) {
      const a = g.arestas[i] as Record<string, unknown> | null;
      if (!a || typeof a !== "object" || typeof a.de !== "string" || typeof a.rotulo !== "string" || typeof a.para !== "string") {
        erros.push(`aresta ${i + 1} inválida`);
      }
    }
  }
  if (erros.length > 0) return erros;
  return validarGrafo(raw as Grafo, { paraExecucao });
}

async function buscarVersao(db: SqlSimulacao, flowId: string, versionId: string): Promise<VersionRow | null> {
  const rows = await db.$queryRaw<VersionRow[]>`
    SELECT id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at, published_by_user_id
    FROM automation_flow_versions
    WHERE id = ${versionId} AND flow_id = ${flowId}`;
  return rows[0] ?? null;
}

async function gravarEventoGovernanca(
  db: SqlSimulacao,
  e: {
    organizationId: string;
    clientId: string;
    actorUserId: string;
    kind: "fluxo";
    target: string;
    before: unknown;
    after: unknown;
    motivo: string;
  },
): Promise<void> {
  const beforeJson = e.before === null || e.before === undefined ? null : JSON.stringify(e.before);
  const afterJson = JSON.stringify(e.after);
  await db.$executeRaw`
    INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
    VALUES (${e.organizationId}, ${e.clientId}, ${e.actorUserId}, ${e.kind}, ${e.target},
      ${beforeJson}::jsonb, ${afterJson}::jsonb, ${e.motivo})`;
}

async function listarSimulacoesOk(
  db: SqlSimulacao,
  clientId: string,
  flowId: string,
  graphHash: string,
  exigirAposPausa = false,
): Promise<SimulacaoGovRow[]> {
  if (!exigirAposPausa) {
    return db.$queryRaw<SimulacaoGovRow[]>`
      SELECT after
      FROM governance_events
      WHERE client_id = ${clientId}
        AND kind = 'fluxo'
        AND target = ${flowId}
        AND after->>'acao' = 'simulacao_ok'
        AND after->>'graphHash' = ${graphHash}
      ORDER BY id DESC`;
  }
  return db.$queryRaw<SimulacaoGovRow[]>`
    SELECT after
    FROM governance_events
    WHERE client_id = ${clientId}
      AND kind = 'fluxo'
      AND target = ${flowId}
      AND after->>'acao' = 'simulacao_ok'
      AND after->>'graphHash' = ${graphHash}
      AND id > COALESCE(
        (SELECT MAX(id) FROM governance_events
         WHERE client_id = ${clientId}
           AND target = ${flowId}
           AND (kind = 'pausa' OR (kind = 'fluxo' AND after->>'acao' = 'fluxo_ativado'))),
        0
      )
    ORDER BY id DESC`;
}

function listaStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function montarCobertura(
  grafo: Grafo,
  previos: SimulacaoGovRow[],
  extraNos: string[] = [],
  extraRamos: string[] = [],
): CoberturaSimulacao {
  const alvos = alvosCobertura(grafo);
  const enviosSet = new Set<string>(extraNos);
  const ramosSet = new Set<string>(extraRamos);
  for (const row of previos) {
    for (const n of listaStrings(row.after?.nosEnvioCobertos)) enviosSet.add(n);
    for (const r of listaStrings(row.after?.ramosBotoesCobertos)) ramosSet.add(r);
  }
  const nosEnvioCobertos = alvos.nosEnvio.filter((n) => enviosSet.has(n));
  const nosEnvioFaltantes = alvos.nosEnvio.filter((n) => !enviosSet.has(n));
  const ramosBotoesCobertos = alvos.ramosBotoes.filter((r) => ramosSet.has(r));
  const ramosBotoesFaltantes = alvos.ramosBotoes.filter((r) => !ramosSet.has(r));
  return {
    completa: nosEnvioFaltantes.length === 0 && ramosBotoesFaltantes.length === 0,
    nosEnvioTotal: alvos.nosEnvio,
    nosEnvioCobertos,
    nosEnvioFaltantes,
    ramosBotoesTotal: alvos.ramosBotoes,
    ramosBotoesCobertos,
    ramosBotoesFaltantes,
  };
}

function descreverPasso(ef: Efeito): { descricao: string; detalhe: Record<string, unknown> } {
  switch (ef.tipo) {
    case "enviar":
      if (ef.modelo) {
        return {
          descricao: `Modelo aprovado simulado: "${ef.modelo.nome}" (${ef.modelo.idioma})` + (ef.modelo.valores.length ? ` [variáveis: ${ef.modelo.valores.join(" | ")}]` : ""),
          detalhe: { modelo: ef.modelo.nome, idioma: ef.modelo.idioma, valores: [...ef.modelo.valores] },
        };
      }
      // IG.7b/1: imagem e respostas rápidas só existem com IG_FLOW_STEPS_V1_ENABLED.
      if (ef.imagem !== undefined) return { descricao: `Direct simulado: imagem ${ef.imagem}`, detalhe: { texto: ef.texto, imagem: ef.imagem } };
      // IG.7b/2: a URL rastreada só existe na hora de enfileirar; a simulação mostra o lugar dela.
      if (ef.link) {
        const texto = ef.texto.split(MARCA_LINK).join(LINK_SIMULADO);
        return { descricao: `Direct simulado: "${texto}"`, detalhe: { texto, link: true } };
      }
      return {
        descricao: `Direct simulado: "${ef.texto}"` + (ef.opcoes ? ` [${ef.estilo === "respostas_rapidas" ? "respostas rápidas" : "botões"}: ${ef.opcoes.join(" | ")}]` : ""),
        detalhe: ef.opcoes ? { texto: ef.texto, opcoes: [...ef.opcoes], ...(ef.estilo ? { estilo: ef.estilo } : {}) } : { texto: ef.texto },
      };
    case "etiqueta":
      return {
        descricao: ef.acao === "adicionar" ? `Adicionar etiqueta "${ef.etiqueta}"` : `Remover etiqueta "${ef.etiqueta}"`,
        detalhe: { etiqueta: ef.etiqueta, acao: ef.acao },
      };
    case "campo":
      return {
        descricao: ef.dadoDaPessoa ? `Gravar no campo ${ef.campo} a resposta da pessoa: "${ef.valor}"` : `Gravar campo ${ef.campo} = "${ef.valor}"`,
        detalhe: { campo: ef.campo, valor: ef.valor },
      };
    case "humano":
      return {
        descricao: `Passar conversa para a equipe: "${ef.nota}"`,
        detalhe: { nota: ef.nota },
      };
    case "iniciar_lead":
      return {
        descricao: "Criar lead no CRM (simulado)",
        detalhe: { campos: { ...ef.campos } },
      };
    case "mover_etapa":
      return {
        descricao: `Mudar a etapa do lead para ${ef.etapa} (simulado)`,
        detalhe: { etapa: ef.etapa },
      };
    case "criar_tarefa":
      return {
        descricao: `Criar tarefa para a equipe: "${ef.titulo}" (simulado)`,
        detalhe: { titulo: ef.titulo },
      };
    case "responder_publico":
      return {
        descricao: `Resposta pública simulada no comentário: "${ef.texto}"`,
        detalhe: { texto: ef.texto },
      };
    case "pular":
      return {
        descricao: `Passo pulado: ${ef.motivo}. A automação segue.`,
        detalhe: { motivo: ef.motivo },
      };
  }
}

/**
 * 4.10 (chave ligada): todo modelo do grafo precisa existir aprovado no número oficial do fluxo, com as variáveis
 * certas. Fluxo sem número escolhido ou com chip não oficial não publica modelo.
 */
async function errosDosModelos(tx: SqlSimulacao, flow: FlowRow, grafo: Grafo): Promise<string[]> {
  if (!modelosMotorOn()) return [];
  const usados = modelosDoGrafo(grafo.nos as unknown as Array<{ id: string; tipo: string } & Record<string, unknown>>);
  if (usados.length === 0) return [];
  if (!flow.channel_account_id) return ["modelo exige um número oficial escolhido no fluxo"];
  const erros: string[] = [];
  const conferir = porta("conferirModeloWhatsApp");
  for (const u of usados) {
    const r = await conferir(tx as unknown as Parameters<typeof conferir>[0], {
      clientId: flow.client_id,
      organizationId: flow.organization_id,
      channelAccountId: flow.channel_account_id,
      nome: u.modelo.nome,
      idioma: u.modelo.idioma,
      valores: [...u.modelo.valores],
    });
    if (!r.ok) erros.push(`modelo "${u.modelo.nome}" (${u.modelo.idioma}) em ${u.nodeId}: ${r.motivo}`);
  }
  return erros;
}

/**
 * IG.7b/1 (chave ligada), só na publicação, como a condição da 4.9 (versão já publicada não revalida).
 * Os passos v1 são do Instagram: no fluxo de número do WhatsApp, imagem e estilo de botões são
 * recusados e as regras da janela do Instagram não valem (lá a 4.10 manda modelo com a janela fechada).
 */
async function errosPassosV1DoCanal(tx: SqlSimulacao, flow: FlowRow, grafo: Grafo): Promise<string[]> {
  if (!passosV1On()) return errosPassosV1bDoCanal(tx, flow, grafo);
  if (!flow.channel_account_id) return [...errosPassosV1(grafo), ...(await errosPassosV1bDoCanal(tx, flow, grafo))];
  const [conta] = await tx.$queryRaw<Array<{ channel: string }>>`
    SELECT channel FROM channel_accounts
    WHERE id = ${flow.channel_account_id} AND client_id = ${flow.client_id} AND organization_id = ${flow.organization_id}`;
  // Falha fechada: conta do fluxo fora do cliente ou da organização não publica.
  if (!conta) return ["conta do fluxo não encontrada neste cliente"];
  // Revisão IG.7b/2 (F7): com a /2 ligada, o link no fluxo do WhatsApp também é recusado aqui.
  if (conta.channel === "whatsapp") return [...errosPassosSoInstagram(grafo), ...(await errosPassosV1bDoCanal(tx, flow, grafo))];
  return [...errosPassosV1(grafo), ...(await errosPassosV1bDoCanal(tx, flow, grafo))];
}

/**
 * IG.7b/2 (chave ligada), só na publicação: pedir dado com 2 tentativas, formato do link e domínio na lista do
 * ADMIN da agência. Link é do Instagram: no fluxo de número do WhatsApp é recusado.
 */
async function errosPassosV1bDoCanal(tx: SqlSimulacao, flow: FlowRow, grafo: Grafo): Promise<string[]> {
  if (!passosV1bOn()) return [];
  if (flow.channel_account_id) {
    const [conta] = await tx.$queryRaw<Array<{ channel: string }>>`
      SELECT channel FROM channel_accounts
      WHERE id = ${flow.channel_account_id} AND client_id = ${flow.client_id} AND organization_id = ${flow.organization_id}`;
    if (!conta) return ["conta do fluxo não encontrada neste cliente"];
    if (conta.channel === "whatsapp") {
      return grafo.nos.filter((n) => n.tipo === "mensagem" && (n as { link?: unknown }).link !== undefined).map((n) => `${n.id}: link rastreado só existe no Instagram`);
    }
  }
  const erros = errosPassosV1b(grafo, { bytesPiorCaso, utilBytes: TEXTO_DIRECT_UTIL_BYTES, baseUrl: publicBaseUrl() });
  if (erros.length) return erros;
  return errosLinksDaPublicacao(tx, { organizationId: flow.organization_id, grafo });
}

function montarEntradas(
  params: { texto?: string; tipoEvento?: "comentario" | "mensagem"; eventos?: SimulacaoEventoInput[] },
  agora: Date,
): { ok: true; entradas: EntradaSimulador[] } | ErroOperacao {
  const brutos: SimulacaoEventoInput[] = [];
  if (Array.isArray(params.eventos) && params.eventos.length > 0) {
    brutos.push(...params.eventos);
  } else if (typeof params.texto === "string" && params.texto.trim().length > 0) {
    brutos.push({ tipo: params.tipoEvento ?? "comentario", texto: params.texto });
  } else {
    return {
      ok: false,
      status: 400,
      code: "MISSING_SIMULATION_INPUT",
      error: "Informe um texto ou uma lista de eventos para simular.",
    };
  }

  const entradas: EntradaSimulador[] = [];
  let cursorMs = agora.getTime();
  for (let i = 0; i < brutos.length; i++) {
    const item = brutos[i];
    if (!item || (item.tipo !== "comentario" && item.tipo !== "mensagem" && item.tipo !== "tempo")) {
      return { ok: false, status: 400, code: "INVALID_EVENT", error: `Evento ${i + 1} com tipo inválido.` };
    }
    let em: Date;
    if (typeof item.em === "string" && item.em.trim() !== "") {
      em = new Date(item.em);
      if (Number.isNaN(em.getTime())) {
        return { ok: false, status: 400, code: "INVALID_EVENT_TIME", error: `Data inválida no evento ${i + 1}.` };
      }
      cursorMs = em.getTime();
    } else if (typeof item.avancarHoras === "number" && Number.isFinite(item.avancarHoras) && item.avancarHoras >= 0) {
      cursorMs += Math.round(item.avancarHoras * 3_600_000);
      em = new Date(cursorMs);
    } else {
      if (i > 0) cursorMs += 60_000;
      em = new Date(cursorMs);
    }

    const id = typeof item.id === "string" && item.id.trim() !== "" ? item.id.trim() : `sim-ev-${i + 1}`;
    let evento: Evento;
    if (item.tipo === "tempo") {
      evento = { id, tipo: "tempo", em };
    } else {
      if (typeof item.texto !== "string") {
        return { ok: false, status: 400, code: "INVALID_EVENT_TEXT", error: `Texto obrigatório no evento ${i + 1}.` };
      }
      evento = { id, tipo: item.tipo, texto: item.texto, em };
    }
    entradas.push({ evento });
  }
  return { ok: true, entradas };
}

function normalizarCampos(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

async function checarDescadastroSeguro(
  db: SqlSimulacao,
  q: { channel: "instagram" | "whatsapp"; clientId: string; organizationId: string; contactKey: string },
): Promise<{ conferido: boolean; saiu: boolean }> {
  try {
    return { conferido: true, saiu: await contatoDescadastrado(db, q) };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("APP_ENCRYPTION_KEY ausente")) return { conferido: false, saiu: false };
    throw err;
  }
}

export interface ParamsPublicarVersao {
  flowId: string;
  grafo: Grafo;
  actorUserId: string;
  agora: Date;
  scope: EscopoFluxo;
  /** 4.8: teto por dia do fluxo (1 a 1000, já validado pela rota). Só grava com AUTOMATION_DAILY_CAPS_ENABLED=1. */
  tetoDiario?: number;
}

/**
 * Valida o grafo, calcula o hash canônico e grava uma nova versão publicada do fluxo.
 * Atualiza `draft_version_id` (nunca troca `current_version_id` direto em fluxo no ar;
 * a promoção para `current_version_id` acontece somente em `ativarFluxo`).
 */
export async function publicarVersaoFluxo(db: SqlSimulacao, p: ParamsPublicarVersao): Promise<ResultadoPublicacao> {
  return emTransacao(db, async (tx) => {
    const flow = await buscarFluxoNoEscopo(tx, p.flowId, p.scope, true);
    if (!flow) return { ok: false, status: 404, code: "FLOW_NOT_FOUND", error: "Fluxo não encontrado." };

    const erros = validarGrafoSeguro(p.grafo);
    if (erros.length === 0) erros.push(...(await errosDosModelos(tx, flow, p.grafo)));
    if (erros.length === 0) erros.push(...(await errosPassosV1DoCanal(tx, flow, p.grafo)));
    if (erros.length > 0) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_GRAPH",
        error: `Grafo inválido: ${erros.join("; ")}.`,
        erros,
      };
    }

    const grafoNormalizado = normalizarGrafo(p.grafo);
    const graphHash = hashGrafo(grafoNormalizado);
    const [maxRow] = await tx.$queryRaw<Array<{ max_ver: number }>>`
      SELECT COALESCE(MAX(version), 0)::int AS max_ver FROM automation_flow_versions WHERE flow_id = ${flow.id}`;
    const version = (maxRow?.max_ver ?? 0) + 1;
    const versionId = genId("afv");

    await tx.$executeRaw`
      INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at, published_by_user_id)
      VALUES (${versionId}, ${flow.id}, ${flow.client_id}, ${flow.organization_id}, ${version}, ${grafoNormalizado.schemaVersion},
        ${JSON.stringify(grafoNormalizado)}::jsonb, ${graphHash}, ${p.agora}, ${p.actorUserId})`;

    await tx.$executeRaw`
      UPDATE automation_flows SET draft_version_id = ${versionId}, updated_at = ${p.agora} WHERE id = ${flow.id}`;

    // IG.7b/2: destino de cada link da versão, gravado no servidor (a URL só leva o token).
    if (passosV1bOn()) {
      await gravarLinksDaVersao(tx, { clientId: flow.client_id, organizationId: flow.organization_id, flowId: flow.id, versionId, grafo: grafoNormalizado });
    }

    // 4.8: o teto do dia é de quem publica; fica fora do hash do grafo e vale na hora do envio.
    const tetoDiario = tetosDiariosOn() && p.tetoDiario !== undefined ? p.tetoDiario : undefined;
    if (tetoDiario !== undefined) {
      await gravarTetoFluxo(tx, { organizationId: flow.organization_id, flowId: flow.id, teto: tetoDiario, agora: p.agora, por: p.actorUserId });
    }

    const after = { acao: "versao_publicada", flowId: flow.id, versionId, version, graphHash, ...(tetoDiario !== undefined ? { tetoDiario } : {}) };
    await gravarEventoGovernanca(tx, {
      organizationId: flow.organization_id,
      clientId: flow.client_id,
      actorUserId: p.actorUserId,
      kind: "fluxo",
      target: flow.id,
      before: { draftVersionId: flow.draft_version_id, currentVersionId: flow.current_version_id },
      after,
      motivo: "Versão do fluxo publicada com hash normalizado",
    });

    return { ok: true, flowId: flow.id, versionId, version, graphHash, publishedAt: p.agora.toISOString(), ...(tetoDiario !== undefined ? { tetoDiario } : {}) };
  });
}

export interface ParamsSimularFluxo {
  flowId: string;
  versionId?: string;
  channelContactId?: string;
  /** 4.9: lead da execução (lead_ref), como o executor; sem ele vale o do contato. Só com AUTOMATION_CONDITIONS_V2_ENABLED. */
  leadRef?: string;
  contato?: SimulacaoContatoInput;
  texto?: string;
  tipoEvento?: "comentario" | "mensagem";
  eventos?: SimulacaoEventoInput[];
  actorUserId: string;
  agora: Date;
  scope: EscopoFluxo;
}

/**
 * Executa o grafo do fluxo em modo `simulacao`, sem efeito real em filas, contatos ou CRM.
 * Quando a simulação é bem-sucedida, grava o comprovante (com `graphHash` e cobertura, sem PII)
 * em `governance_events`.
 */
export async function simularFluxo(db: SqlSimulacao, p: ParamsSimularFluxo): Promise<ResultadoSimulacaoFluxo> {
  const flow = await buscarFluxoNoEscopo(db, p.flowId, p.scope);
  if (!flow) return { ok: false, status: 404, code: "FLOW_NOT_FOUND", error: "Fluxo não encontrado." };

  const targetVersionId = p.versionId ?? flow.draft_version_id ?? flow.current_version_id;
  if (!targetVersionId) {
    return { ok: false, status: 409, code: "NO_VERSION", error: "O fluxo não possui uma versão para simular." };
  }

  const version = await buscarVersao(db, flow.id, targetVersionId);
  if (!version) {
    return { ok: false, status: 404, code: "VERSION_NOT_FOUND", error: "Versão do fluxo não encontrada." };
  }

  const grafo = version.graph;
  const erros = validarGrafoSeguro(grafo, true);
  if (erros.length > 0) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_GRAPH",
      error: `Grafo inválido: ${erros.join("; ")}.`,
      erros,
    };
  }

  const entradasRes = montarEntradas(p, p.agora);
  if (!entradasRes.ok) return entradasRes;

  let contato: ContatoCanal;
  let contatoTipo: "ficticio" | "escolhido";
  let descadastroConferido = true;
  if (p.channelContactId) {
    const [ct] = await db.$queryRaw<ContactRow[]>`
      SELECT id, client_id, organization_id, channel, external_id, tags, custom_fields, last_inbound_at, lead_ref, channel_account_id,
        origin_kind, origin_ref
      FROM channel_contacts
      WHERE id = ${p.channelContactId} AND client_id = ${flow.client_id} AND organization_id = ${flow.organization_id}`;
    if (!ct) {
      return { ok: false, status: 404, code: "CONTACT_NOT_FOUND", error: "Contato não encontrado para este cliente." };
    }
    const channel: "instagram" | "whatsapp" = ct.channel === "whatsapp" ? "whatsapp" : "instagram";
    const desc = await checarDescadastroSeguro(db, {
      channel,
      clientId: flow.client_id,
      organizationId: flow.organization_id,
      contactKey: ct.external_id,
    });
    descadastroConferido = desc.conferido;
    contato = {
      id: ct.id,
      // Mesma função do executor (contatoDados.ts).
      // Com a chave 4.9 ligada. Desligada, segue o campo do contato como antes.
      ultimaMensagemEm: condicoesV2On()
        ? await lerUltimaEntrada(db, { clientId: flow.client_id, contactId: ct.id, accountId: ct.channel_account_id })
        : ct.last_inbound_at ? new Date(ct.last_inbound_at) : null,
      saiu: desc.saiu,
      etiquetas: Array.isArray(ct.tags) ? [...ct.tags] : [],
      campos: normalizarCampos(ct.custom_fields),
      ...(passosV1bOn() ? { origemRef: ct.origin_kind === "ref" ? ct.origin_ref : null } : {}),
    };
    // 4.9: lead do contato escolhido, sempre pelo cliente do fluxo; não achado = sem lead (condição falha fechada).
    if (condicoesV2On() && grafoUsaLead(grafo)) {
      contato.lead = await lerLeadCondicao(db, { clientId: flow.client_id, accountId: ct.channel_account_id, leadRef: typeof p.leadRef === "string" && p.leadRef ? p.leadRef : null, contatoLead: ct.lead_ref ?? null, externalId: ct.external_id });
    }
    contatoTipo = "escolhido";
  } else {
    let ultimaMensagemEm: Date | null = null;
    if (typeof p.contato?.ultimaMensagemEm === "string" && p.contato.ultimaMensagemEm.trim() !== "") {
      const d = new Date(p.contato.ultimaMensagemEm);
      if (Number.isNaN(d.getTime())) {
        return { ok: false, status: 400, code: "INVALID_CONTACT_TIME", error: "Data de última mensagem do contato inválida." };
      }
      ultimaMensagemEm = d;
    }
    // 4.10 (ressalva da 4.9): etapa e origem do contato fictício são conferidas, para o simulador não mentir.
    if (modelosMotorOn() && condicoesV2On()) {
      if (p.contato?.etapa && !(ETAPAS_CONDICAO as readonly string[]).includes(p.contato.etapa)) {
        return { ok: false, status: 400, code: "INVALID_CONTACT_STAGE", error: "Etapa do contato fictício inválida." };
      }
      if (p.contato?.origem && !(ORIGENS_CONDICAO as readonly string[]).includes(p.contato.origem)) {
        return { ok: false, status: 400, code: "INVALID_CONTACT_ORIGIN", error: "Origem do contato fictício inválida." };
      }
    }
    const campos = normalizarCampos(p.contato?.campos);
    if (p.contato?.nome && !campos.nome) campos.nome = p.contato.nome;
    contato = {
      id: "contato-ficticio",
      ultimaMensagemEm,
      saiu: Boolean(p.contato?.saiu),
      etiquetas: Array.isArray(p.contato?.etiquetas) ? p.contato.etiquetas.filter((x): x is string => typeof x === "string") : [],
      campos,
      ...(condicoesV2On() && (p.contato?.etapa || p.contato?.origem)
        ? { lead: { etapa: p.contato?.etapa ?? null, origem: p.contato?.origem ?? null } }
        : {}),
      ...(passosV1bOn() && typeof p.contato?.ref === "string" && p.contato.ref.trim() ? { origemRef: p.contato.ref.trim() } : {}),
    };
    contatoTipo = "ficticio";
  }

  let conta: ContaCanal = {
    id: flow.channel_account_id ?? "conta-simulada",
    provider: "instagram",
    scope: "instagram_manage_messages",
  };
  let politica: PoliticaCanal = politicaInstagramSimulada;
  // Fluxo de número do WhatsApp simula com a regra do WhatsApp, como o executor (que decide pelo canal da conta,
  // com ou sem a 4.10). Só a 4.10 (chave ligada) lê se o número é oficial (janela, modelo, não oficial).
  if (flow.channel_account_id) {
    const [a] = await db.$queryRaw<Array<{ channel: string; scope: string }>>`
      SELECT channel, scope FROM channel_accounts
      WHERE id = ${flow.channel_account_id} AND client_id = ${flow.client_id} AND organization_id = ${flow.organization_id}`;
    if (a?.channel === "whatsapp") {
      conta = {
        id: flow.channel_account_id, provider: "whatsapp", scope: a.scope,
        ...(modelosMotorOn() ? { oficial: await lerContaOficial(db, { clientId: flow.client_id, accountId: flow.channel_account_id }) } : {}),
      };
      politica = politicaWhatsApp;
    }
  }

  // 4.12: no WhatsApp com modelos, {{first_name}} do contato de teste vem do nome informado; sem isso o passo de modelo
  // pararia com "variável do modelo ficou sem valor" e a cobertura nunca fecharia.
  const variaveis = conta.provider === "whatsapp" && modelosMotorOn() && contatoTipo === "ficticio" && (p.contato?.nome || p.contato?.username)
    ? variaveisDoContato({ display_name: p.contato.nome ?? null, username: typeof p.contato.username === "string" ? p.contato.username : null })
    : undefined;
  const sim = simular(
    { grafo, clientId: flow.client_id, conta, contato, politica, ...(variaveis ? { variaveis } : {}) },
    entradasRes.entradas,
  );

  const graphHash = hashGrafo(grafo);
  const ultimaExec = sim.execucoes[sim.execucoes.length - 1] ?? null;
  const gatilhoCasou = sim.execucoes.some((e) => e.noAtual !== null || e.status !== "nova");
  const statusFinal = ultimaExec?.status ?? null;
  const motivoParada = ultimaExec?.motivo ?? null;
  const sucesso = gatilhoCasou && statusFinal !== "parada";

  let motivoFalha: string | null = null;
  if (!gatilhoCasou) {
    motivoFalha = "O gatilho não casou com o texto informado.";
  } else if (statusFinal === "parada") {
    motivoFalha = `A simulação parou antes de concluir (motivo: ${motivoParada ?? "parada"}).`;
  }

  const passos: PassoSimulado[] = sim.efeitos.map((ef, idx) => {
    const { descricao, detalhe } = descreverPasso(ef);
    return {
      ordem: idx + 1,
      nodeId: ef.nodeId,
      passagem: ef.passagem,
      tipo: ef.tipo,
      simulado: true,
      descricao,
      detalhe,
    };
  });

  const envios = sim.envios.map((e) => ({
    nodeId: e.nodeId,
    passagem: e.passagem,
    texto: e.texto,
    ...(e.opcoes ? { opcoes: [...e.opcoes] } : {}),
    ...(e.estilo ? { estilo: e.estilo } : {}),
    ...(e.imagem !== undefined ? { imagem: e.imagem } : {}),
  }));

  const nosEnvioDestaRun = [...new Set(sim.envios.map((e) => e.nodeId))].sort(cmp);
  const ramosDestaRun = [...sim.ramosBotoes].sort(cmp);

  const exigirAposPausa = flow.status === "pausada" || flow.status === "pausado_por_sinal";
  const previas = await listarSimulacoesOk(db, flow.client_id, flow.id, graphHash, exigirAposPausa);
  const cobertura = montarCobertura(
    grafo,
    previas,
    sucesso ? nosEnvioDestaRun : [],
    sucesso ? ramosDestaRun : [],
  );

  if (sucesso) {
    const after = {
      acao: "simulacao_ok",
      flowId: flow.id,
      versionId: version.id,
      version: version.version,
      graphHash,
      modo: "simulacao",
      contatoTipo,
      descadastroConferido,
      passos: passos.length,
      envios: envios.length,
      nosEnvioCobertos: nosEnvioDestaRun,
      ramosBotoesCobertos: ramosDestaRun,
    };
    await gravarEventoGovernanca(db, {
      organizationId: flow.organization_id,
      clientId: flow.client_id,
      actorUserId: p.actorUserId,
      kind: "fluxo",
      target: flow.id,
      before: null,
      after,
      motivo: "Simulação concluída com sucesso",
    });
  }

  const hashConfere = version.graph_hash === graphHash;
  const temSimulacaoOk = sucesso || previas.length > 0;
  const liberadoParaAtivar = hashConfere && temSimulacaoOk && cobertura.completa;
  const tetoEstimado = tetosDiariosOn()
    ? await lerTetoSimulado(db, { organizationId: flow.organization_id, flowId: flow.id, channelAccountId: flow.channel_account_id, agora: p.agora })
    : undefined;
  const relatoBase = descadastroConferido ? sim.linhas : [AVISO_DESCADASTRO_NAO_CONFERIDO, ...sim.linhas];
  const relato = tetoEstimado ? [...relatoBase, tetoEstimado.resumo] : relatoBase;

  return {
    ok: true,
    resultado: {
      modo: "simulacao",
      aviso: AVISO_SIMULACAO,
      flowId: flow.id,
      versionId: version.id,
      version: version.version,
      graphHash,
      contatoTipo,
      descadastroConferido,
      sucesso,
      motivoFalha,
      gatilhoCasou,
      statusFinal,
      motivoParada,
      passos,
      envios,
      relato,
      cobertura,
      liberadoParaAtivar,
      ...(tetoEstimado ? { tetoEstimado } : {}),
    },
  };
}

export interface ParamsAtivarFluxo {
  flowId: string;
  versionId?: string;
  targetStatus?: "no_ar" | "em_teste";
  actorUserId: string;
  motivo?: string;
  exigirSimulacao: boolean;
  agora: Date;
  scope: EscopoFluxo;
  /** IG.9a: roda na MESMA transação da ativação, depois do UPDATE (falhou, nada é ativado). */
  aoAtivar?: (tx: SqlSimulacao, ctx: { flowId: string; clientId: string; organizationId: string; graph: Grafo }) => Promise<void>;
}

/**
 * Ativa o fluxo. Quando `exigirSimulacao` está ligado (chave AUTOMATIONS_SIMULATOR_ENABLED=1),
 * recusa (409) se o hash da versão não bater com o grafo normalizado ou se essa versão (hash)
 * não tiver sido simulada com sucesso cobrindo todos os passos de envio e ramos de botão.
 * Quando desligado, ativa direto sem exigir simulação.
 */
export async function ativarFluxo(db: SqlSimulacao, p: ParamsAtivarFluxo): Promise<ResultadoAtivacao> {
  const targetStatus = p.targetStatus ?? "no_ar";
  if (targetStatus !== "no_ar" && targetStatus !== "em_teste") {
    return { ok: false, status: 400, code: "INVALID_STATUS", error: "Situação de ativação inválida. Use no_ar ou em_teste." };
  }

  return emTransacao(db, async (tx) => {
    const flow = await buscarFluxoNoEscopo(tx, p.flowId, p.scope, true);
    if (!flow) return { ok: false, status: 404, code: "FLOW_NOT_FOUND", error: "Fluxo não encontrado." };

    const targetVersionId = p.versionId ?? flow.draft_version_id ?? flow.current_version_id;
    if (!targetVersionId) {
      return { ok: false, status: 409, code: "NO_VERSION", error: "O fluxo não possui uma versão para ativar." };
    }

    const version = await buscarVersao(tx, flow.id, targetVersionId);
    if (!version) {
      return { ok: false, status: 404, code: "VERSION_NOT_FOUND", error: "Versão do fluxo não encontrada." };
    }

    const erros = validarGrafoSeguro(version.graph, true);
    if (erros.length > 0) {
      return {
        ok: false,
        status: 409,
        code: "INVALID_GRAPH",
        error: `Ativação recusada: o grafo da versão tem erros (${erros.join("; ")}).`,
        erros,
      };
    }

    if (p.exigirSimulacao) {
      const hashAtual = hashGrafo(version.graph);
      if (version.graph_hash !== hashAtual) {
        return {
          ok: false,
          status: 409,
          code: "VERSION_HASH_MISMATCH",
          error: "Ativação recusada: o hash da versão não confere com o grafo atual. Republique e simule antes de ativar.",
        };
      }

      const exigirAposPausa = flow.status === "pausada" || flow.status === "pausado_por_sinal";
      const simulacoes = await listarSimulacoesOk(tx, flow.client_id, flow.id, hashAtual, exigirAposPausa);
      if (simulacoes.length === 0) {
        return {
          ok: false,
          status: 409,
          code: "SIMULATION_REQUIRED",
          error: "Ativação recusada: esta versão do fluxo ainda não foi simulada com sucesso. Simule antes de ativar.",
        };
      }

      const cobertura = montarCobertura(version.graph, simulacoes);
      if (!cobertura.completa) {
        return {
          ok: false,
          status: 409,
          code: "SIMULATION_INCOMPLETE",
          error: "Ativação recusada: simule todos os passos de envio e opções de botão desta versão antes de ativar.",
          faltantes: {
            nosEnvio: cobertura.nosEnvioFaltantes,
            ramosBotoes: cobertura.ramosBotoesFaltantes,
          },
        };
      }
    }

    await tx.$executeRaw`
      UPDATE automation_flows
      SET status = ${targetStatus},
          current_version_id = ${version.id},
          draft_version_id = CASE WHEN draft_version_id = ${version.id} THEN NULL ELSE draft_version_id END,
          updated_at = ${p.agora}
      WHERE id = ${flow.id}`;

    await p.aoAtivar?.(tx, { flowId: flow.id, clientId: flow.client_id, organizationId: flow.organization_id, graph: version.graph });

    const motivo = typeof p.motivo === "string" && p.motivo.trim().length > 0 ? p.motivo.trim().slice(0, 200) : "Fluxo ativado";
    const before = { status: flow.status, currentVersionId: flow.current_version_id, draftVersionId: flow.draft_version_id };
    const after = {
      acao: "fluxo_ativado",
      status: targetStatus,
      versionId: version.id,
      version: version.version,
      graphHash: version.graph_hash,
      exigiuSimulacao: p.exigirSimulacao,
    };
    await gravarEventoGovernanca(tx, {
      organizationId: flow.organization_id,
      clientId: flow.client_id,
      actorUserId: p.actorUserId,
      kind: "fluxo",
      target: flow.id,
      before,
      after,
      motivo,
    });

    return {
      ok: true,
      flowId: flow.id,
      status: targetStatus,
      versionId: version.id,
      version: version.version,
      graphHash: version.graph_hash,
      exigiuSimulacao: p.exigirSimulacao,
    };
  });
}

/**
 * IG.9a: a versão alvo do fluxo (rascunho, senão a publicada) já foi simulada com sucesso e com
 * cobertura completa? Mesma regra do `ativarFluxo` (hash do grafo atual, e só depois da última
 * pausa ou ativação quando o fluxo está pausado). Só leitura; a trava de verdade continua na ativação.
 */
export async function versaoFoiSimulada(
  db: SqlSimulacao,
  f: { clientId: string; flowId: string; status: string; grafo: unknown },
): Promise<boolean> {
  if (validarGrafoSeguro(f.grafo, true).length > 0) return false;
  const grafo = f.grafo as Grafo;
  const hash = hashGrafo(grafo);
  const exigirAposPausa = f.status === "pausada" || f.status === "pausado_por_sinal";
  const sims = await listarSimulacoesOk(db, f.clientId, f.flowId, hash, exigirAposPausa);
  return sims.length > 0 && montarCobertura(grafo, sims).completa;
}
