/**
 * IG.poll: consulta periódica de comentários do Instagram pela API, como reserva do webhook.
 * Atrás de IG_COMMENTS_POLL_ENABLED=1 (desligada, nada é lido nem gravado) e de automations.run.
 *
 * Só lê posts MARCADOS (decisão do dono): mídias citadas em gatilho de comentário ligado de fluxo no ar e publicado
 * (automation_triggers.media_ids com all_posts falso; o post é marcado no gatilho do fluxo, `gatilho.midias`).
 * LIMITAÇÃO ACEITA: fluxo de comentário para "qualquer post" (sem post marcado) não ativa a consulta.
 * Por rodada (rodarConsultaComentarios: fase 1 confere os posts monitorados de todas as contas, a atendida há mais
 * tempo primeiro; fase 2 é uma fila de leitura única entre contas), para cada channel_accounts instagram, active,
 * CLIENT e meta_app_key 'instagram' com post monitorado:
 *   GET /{media-id} (timestamp, comments_count) de cada post monitorado, sem listagem de /media -> GET
 *   /{media-id}/comments só dos que precisam (priorizarMidias/ordenarFila): nunca lido; comments_count diferente da
 *   última contagem confirmada; continuação aberta. Sem releitura periódica: post com a mesma contagem não é lido.
 *   LIMITAÇÃO ACEITA: se um comentário for apagado e outro entrar entre duas rodadas, a contagem fica igual e o
 *   novo não é lido pela consulta (só pelo webhook, quando houver) -> gravarComentariosDaConsulta
 *   (commentPoll.ts), a mesma gravação da ponte do Orgânico: inbound_items via = 'poll', mesma
 *   dedupe_key do webhook (`comment:<id>`), mesmo dono e o corpo no formato `changes[]` que o
 *   processador de comentário lê. Webhook que chegar depois esbarra no índice único.
 *
 * Cursor por conta (ig_comment_poll_cursors): `desde` é a primeira rodada da conta e nunca anda;
 * comentário anterior a desde, ao cadastro da conta ou a LOOKBACK_MAX_MS atrás é ignorado (ligar
 * a chave não responde comentário velho em massa). Piso por mídia (pisoDaMidia): última leitura confirmada da
 * mídia menos SOBREPOSICAO_MS; o cursor da conta não é piso de mídia nenhuma. Comentário da própria conta é ignorado.
 * Trava por conta (locked_until/lock_owner) entre réplicas, renovada a cada página; perdeu a trava, a leitura
 * para sem gravar cursor. A dedupe_key é a garantia final.
 * Ordem: a Graph não promete ordem dos comentários; cada mídia escolhida é lida até o fim (sem corte antecipado
 * por data). Teto por mídia e rodada (COMENTARIOS_POR_MIDIA), orçamento de chamadas e prazo por conta: a leitura
 * interrompida guarda onde parou (pendentes) e continua na rodada seguinte; enquanto houver pendente, o cursor e a
 * contagem da mídia não andam.
 * Limite da Meta (429, 4, 17, 32, 613, 80001-80006): recua a conta e encerra a rodada sem erro.
 * Token inválido: caminho de sempre (markTokenInvalid, que pausa as automações com
 * IG_CONNECTION_PAUSE_ENABLED) e recuo de 1 h só daquela conta; as outras seguem.
 * Leitura não conta no teto do app (IG_SEND_LIMITS, só envio); divide o throttle global do Orgânico
 * e não roda com o uso da Meta em USO_ALTO_PCT ou mais.
 * Log: só ids e contagens. Nunca texto, @, IGSID, token ou mensagem da Meta.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { automationsRunOn, contasAutomacao } from "../channels/sendAllowed.js";
import { GraphError, currentUsagePct, graphGetOnce, markTokenInvalid, TOKEN_INVALID_MESSAGE } from "../organic/organic.graph.js";
import { CORTE_ANTIGO_MS, JANELA_CONSULTA_MS, gravarComentariosDaConsulta, igCommentsPollOn, type LinhaConsulta } from "./commentPoll.js";

export { igCommentsPollOn };

type Db = typeof prisma;

const MIN = 60_000;

/** Mídia mais velha que isso não é lida (janela da resposta privada). */
export const JANELA_MIDIA_MS = JANELA_CONSULTA_MS;
/**
 * Margem antes da última leitura confirmada da mídia (comentário que a Graph mostra atrasado). rev5 R5-P1-01: o piso
 * é por mídia (`contagens[id].lido - SOBREPOSICAO_MS`), nunca o cursor da conta, que anda em rodadas que não leram a mídia.
 */
export const SOBREPOSICAO_MS = 15 * MIN;
/** Cursor parado há mais que isso (chave desligada, automations.run fora, recuo longo) não volta além daqui. */
export const LOOKBACK_MAX_MS = CORTE_ANTIGO_MS;
/** Trava de uma conta numa rodada. */
export const LEASE_MS = 10 * MIN;
/** A rodada não faz chamada nova depois disso (o runTick corta em MAX_RUN_MS). */
export const PRAZO_RODADA_MS = 8 * MIN;
/**
 * rev6 R6-P1-01: a fase 1 (contagem dos posts monitorados de todas as contas) não começa conta nova depois disso, para sobrar
 * rodada para a fila global de leitura; a conta que ficou de fora é a primeira da rodada seguinte (atendida_em).
 */
export const PRAZO_LISTAGEM_MS = 4 * MIN;
export const MAX_RUN_MS = 10 * MIN;
export const COMENTARIOS_POR_PAGINA = 50;
/**
 * Teto por mídia e rodada. A Graph não promete a ordem dos comentários: a mídia é lida até o fim; passou do teto,
 * a leitura fica pendente e continua na rodada seguinte.
 */
export const COMENTARIOS_POR_MIDIA = 2_000;
/** Orçamento de chamadas à Graph por conta e rodada (lista de mídias e páginas). */
export const CHAMADAS_POR_CONTA = 60;
/** Tempo de chamadas à Graph por conta numa rodada (soma das chamadas dela); passou, a leitura fica pendente. */
export const PRAZO_CONTA_MS = 2 * MIN;
/** Recuo depois de limite da Meta, por falhas seguidas da conta. */
export const RECUO_LIMITE_MS = [5 * MIN, 10 * MIN, 20 * MIN, 30 * MIN] as const;
export const RECUO_TOKEN_MS = 60 * MIN;
export const RECUO_ERRO_MS = 10 * MIN;
/** Uso da Meta (x-app-usage) a partir do qual a rodada não começa. */
export const USO_ALTO_PCT = 75;

export const INTERVALO_PADRAO_MIN = 3;

function inteiro(v: string | undefined, padrao: number, min: number, max: number): number {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isInteger(n) && n >= min && n <= max ? n : padrao;
}

/** Intervalo entre rodadas (1 a 60 min, padrão 3). Fora da faixa vale o padrão. */
export function configConsulta(env: NodeJS.ProcessEnv = process.env): { intervaloMs: number } {
  return { intervaloMs: inteiro(env.IG_COMMENTS_POLL_INTERVAL_MIN, INTERVALO_PADRAO_MIN, 1, 60) * MIN };
}

/** Contagem de comentários por mídia, quando ela mudou e quando a mídia foi lida até o fim pela última vez (ms). */
export type Contagens = Record<string, { n: number; em: number; lido?: number }>;

export interface ContaConsulta {
  id: string;
  externalId: string;
  clientId: string;
  createdAt: Date;
  /** Posts monitorados: mídias marcadas em gatilho de comentário de fluxo no ar (automation_triggers.media_ids). */
  midias: string[];
}

/** Leitura de mídia interrompida: cursor `after` da Graph e a contagem do começo da leitura. */
export type Pendentes = Record<string, { after: string; n: number }>;

interface Cursor {
  desde: Date;
  cursorAt: Date;
  contagens: Contagens;
  pendentes: Pendentes;
  falhas: number;
}

export interface ConsultaDeps {
  db: Db;
  /** GET na Graph, 1 tentativa (o recuo é daqui). */
  graphGet: (path: string, token: string, params?: Record<string, string | number>) => Promise<any>;
  token: (clientId: string) => Promise<string | null>;
  tokenInvalido: (clientId: string) => Promise<void>;
  usoPct: () => number;
  gravar: typeof gravarComentariosDaConsulta;
  agora: () => Date;
  dono: string;
  log: Pick<typeof logger, "info" | "warn">;
}

export type ResultadoRodada =
  | { parada: "desligada" | "automations.run" | "uso alto" }
  | {
      contas: number;
      lidas: number;
      ocupadas: number;
      gravados: number;
      jaExistiam: number;
      ignoradosPropria: number;
      ignoradosAntigos: number;
      limite: boolean;
      falhas: number;
      parciais: number;
      trava: number;
    };

/** Piso da conta: nada antes da primeira rodada (início da coleta), do cadastro e do teto de volta. */
export function pisoDaConta(conta: Pick<ContaConsulta, "createdAt">, cur: Pick<Cursor, "desde">, agora: Date): Date {
  return new Date(Math.max(cur.desde.getTime(), conta.createdAt.getTime(), agora.getTime() - LOOKBACK_MAX_MS));
}

/**
 * rev5 R5-P1-01: piso de uma mídia. Lida antes: última leitura confirmada menos SOBREPOSICAO_MS; nunca lida: o piso
 * da conta (cadastro/início/teto). O cursor da conta não entra: ele anda em rodadas que deixaram a mídia para depois.
 */
export function pisoDaMidia(base: Date, anterior: Contagens[string] | undefined): Date {
  const lido = anterior?.lido;
  if (typeof lido !== "number" || !Number.isFinite(lido)) return base;
  return new Date(Math.max(base.getTime(), lido - SOBREPOSICAO_MS));
}

/** Post monitorado com timestamp e contagem (GET /{media-id}), já normalizado. */
export type MidiaListada = { id: string; at: number; n: number };

export function normalizarMidia(m: { id?: unknown; timestamp?: unknown; comments_count?: unknown }): MidiaListada | null {
  const id = typeof m?.id === "string" || typeof m?.id === "number" ? String(m.id) : "";
  const at = typeof m?.timestamp === "string" ? Date.parse(m.timestamp) : NaN;
  if (!id || !Number.isFinite(at)) return null;
  return { id, at, n: Number.isFinite(Number(m.comments_count)) ? Number(m.comments_count) : 0 };
}

/**
 * Mídias da janela (até 7 dias) a ler nesta rodada, em ordem. Pura. Só entram:
 *   1. mídia com comentário nunca lida, ou com comments_count diferente da última contagem confirmada;
 *   2. mídia com continuação aberta (pendentes: paginação ou leitura interrompida).
 * As demais não são lidas (sem releitura periódica; a contagem igual é tomada como "nada mudou").
 */
export function priorizarMidias(lista: MidiaListada[], antes: Contagens, pendentes: Pendentes, agora: Date): string[] {
  return ordenarFila(classificarMidias(lista, antes, pendentes, agora).map((x) => ({ ...x, conta: 0 }))).map((x) => x.id);
}

/** Mídia na fila de leitura: classe 1 (mudada ou nunca lida) ou 2 (continuação); lido em ms (-Infinity: nunca). */
export type ItemFila = { id: string; classe: 1 | 2; lido: number };

/** Classes de priorizarMidias, sem ordenar (a rodada junta as de todas as contas numa fila só). Pura. */
export function classificarMidias(lista: MidiaListada[], antes: Contagens, pendentes: Pendentes, agora: Date): ItemFila[] {
  const t = agora.getTime();
  const out: ItemFila[] = [];
  const vistos = new Set<string>();
  for (const m of lista) {
    if (vistos.has(m.id) || t - m.at > JANELA_MIDIA_MS) continue;
    vistos.add(m.id);
    const ant = antes[m.id];
    const lido = ant?.lido ?? Number.NEGATIVE_INFINITY;
    const nuncaLida = !ant || ant.lido === undefined;
    if (m.n > 0 && (nuncaLida || ant.n !== m.n)) out.push({ id: m.id, classe: 1, lido });
    else if (pendentes[m.id]) out.push({ id: m.id, classe: 2, lido });
  }
  return out;
}

/**
 * Fila global entre contas. Pura. Classe 1 antes da 2; dentro da classe, as contas se alternam (a 1ª mídia de cada
 * conta, depois a 2ª de cada, ...), cada conta com as suas pelo `lido` mais antigo; na mesma volta, `lido` mais
 * antigo, depois a ordem da conta na rodada (a atendida há mais tempo), depois o id. Assim nenhuma conta com muitas
 * mídias mudadas toma a rodada das outras.
 */
export function ordenarFila<T extends ItemFila & { conta: number }>(itens: T[]): T[] {
  const porId = (a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const volta = new Map<T, number>();
  const grupos = new Map<string, T[]>();
  for (const x of itens) {
    const k = `${x.classe}:${x.conta}`;
    grupos.set(k, [...(grupos.get(k) ?? []), x]);
  }
  for (const g of grupos.values()) g.sort((a, b) => a.lido - b.lido || porId(a, b)).forEach((x, i) => volta.set(x, i));
  return [...itens].sort((a, b) => a.classe - b.classe || volta.get(a)! - volta.get(b)! || a.lido - b.lido || a.conta - b.conta || porId(a, b));
}

const ehLimite = (e: unknown) => e instanceof GraphError && (e.kind === "rate_limit" || e.httpStatus === 429);
const ehToken = (e: unknown) => e instanceof GraphError && e.kind === "token";

/** Perdeu a trava da conta no meio da leitura (outra réplica pegou depois do vencimento). */
class TravaPerdida extends Error {}

/** Orçamento e prazo de uma conta numa rodada; renova a trava a cada chamada. */
interface Leitura {
  conta: ContaConsulta;
  token: string;
  chamadas: number;
  /** Tempo gasto em chamadas desta conta (ms), contra PRAZO_CONTA_MS. */
  gasto: number;
  fimRodada: number;
}

/** Motivo para não fazer mais chamadas nesta conta, ou null. */
function semFolego(deps: ConsultaDeps, l: Leitura): string | null {
  if (l.chamadas >= CHAMADAS_POR_CONTA) return "orcamento";
  if (l.gasto >= PRAZO_CONTA_MS) return "prazo_conta";
  if (deps.agora().getTime() >= l.fimRodada) return "prazo_rodada";
  return null;
}

async function chamar(deps: ConsultaDeps, l: Leitura, path: string, params: Record<string, string | number>): Promise<any> {
  if (l.chamadas > 0 && !(await renovarTrava(deps, l.conta.id))) throw new TravaPerdida();
  l.chamadas++;
  const t = deps.agora().getTime();
  try {
    return await deps.graphGet(path, l.token, params);
  } finally {
    l.gasto += Math.max(0, deps.agora().getTime() - t);
  }
}

/** Cursor `after` da próxima página: paging.cursors.after, ou o parâmetro after do paging.next. */
function proximoAfter(page: any): string | null {
  const next = typeof page?.paging?.next === "string" ? page.paging.next : null;
  if (!next) return null;
  const a = page?.paging?.cursors?.after;
  if (typeof a === "string" && a) return a;
  try {
    return new URL(next, "https://graph.invalid/").searchParams.get("after");
  } catch {
    return null;
  }
}

type LeituraMidia = { comentarios: any[]; after: string | null; motivo: string | null };

/**
 * Comentários de topo de uma mídia, do `after` dado (continuação) até o fim. Sem corte antecipado por data: a Graph
 * não promete ordem. Para no teto por mídia, no orçamento ou no prazo, devolvendo o `after` de onde continuar.
 */
async function lerComentarios(deps: ConsultaDeps, l: Leitura, mediaId: string, desde: string | null): Promise<LeituraMidia> {
  const out: any[] = [];
  let after = desde;
  for (;;) {
    const motivo = out.length >= COMENTARIOS_POR_MIDIA ? "teto_midia" : semFolego(deps, l);
    if (motivo) return { comentarios: out, after: after ?? "", motivo };
    const params: Record<string, string | number> = { fields: "id,text,timestamp,from{id}", limit: COMENTARIOS_POR_PAGINA };
    if (after) params.after = after;
    const page = await chamar(deps, l, `${mediaId}/comments`, params);
    out.push(...(Array.isArray(page?.data) ? page.data : []));
    const prox = proximoAfter(page);
    if (!prox) return { comentarios: out, after: null, motivo: null };
    after = prox;
  }
}

interface ResultadoConta {
  contagens: Contagens;
  pendentes: Pendentes;
  completa: boolean;
  motivo: string | null;
  gravados: number;
  jaExistiam: number;
  propria: number;
  antigos: number;
}

/** Conta pega nesta rodada (fase 1 feita), à espera da fila global de leitura. */
interface ContaNaRodada {
  conta: ContaConsulta;
  cur: Cursor;
  inicio: Date;
  l: Leitura;
  r: ResultadoConta;
  naJanela: Map<string, MidiaListada>;
  /** Mídias desta conta ainda na fila. */
  restantes: number;
  /** Parou nesta rodada (orçamento, prazo da conta, gravação suspensa). */
  parada: boolean;
  /** Saiu por erro (já em recuo ou sem trava): não é concluída. */
  erro: boolean;
}

function novoResultado(cur: Cursor): ResultadoConta {
  return {
    contagens: cur.contagens, pendentes: cur.pendentes, completa: false, motivo: null,
    gravados: 0, jaExistiam: 0, propria: 0, antigos: 0,
  };
}

/**
 * Fase 1 de uma conta (decisão do dono: só os posts marcados em automação): para cada post monitorado, um GET da
 * mídia (timestamp e comments_count), primeiro os nunca lidos e depois pela leitura mais antiga, dentro do orçamento.
 * Sem listagem de /media. Post apagado ou inacessível (erro da Meta que não é limite nem token) fica de fora da rodada
 * sem derrubar a conta. Post de mais de 7 dias não é lido (janela da resposta privada). Poda contagens e pendentes
 * para os posts monitorados e confirma os que estão sem comentário.
 */
async function listarConta(deps: ConsultaDeps, l: Leitura, cur: Cursor, agora: Date, r: ResultadoConta): Promise<Map<string, MidiaListada>> {
  const { conta } = l;
  const limiteJanela = agora.getTime() - JANELA_MIDIA_MS;
  const lidoEm = (id: string) => cur.contagens[id]?.lido ?? Number.NEGATIVE_INFINITY;
  const ordem = [...new Set(conta.midias)].sort((a, b) => lidoEm(a) - lidoEm(b) || (a < b ? -1 : a > b ? 1 : 0));
  const lista: MidiaListada[] = [];
  for (const mediaId of ordem) {
    const motivo = semFolego(deps, l);
    if (motivo) {
      r.motivo = `midias:${motivo}`;
      break;
    }
    let resp: any;
    try {
      resp = await chamar(deps, l, mediaId, { fields: "id,timestamp,comments_count" });
    } catch (err) {
      if (err instanceof TravaPerdida || ehLimite(err) || ehToken(err) || !(err instanceof GraphError)) throw err;
      deps.log.warn({ tipo: "ig_poll_midia", conta: conta.id, midia: mediaId, codigo: err.code }, "Consulta de comentários: post monitorado inacessível, fica de fora da rodada");
      continue;
    }
    const m = normalizarMidia({ ...resp, id: resp?.id ?? mediaId });
    if (m && m.at >= limiteJanela) lista.push(m);
  }

  // Só ficam contagem e continuação dos posts monitorados (post desmarcado volta como nunca lido se for marcado de novo).
  const monitorados = new Set(conta.midias);
  const naJanela = new Map(lista.map((m) => [m.id, m]));
  const contagens: Contagens = {};
  for (const [id, v] of Object.entries(cur.contagens)) if (monitorados.has(id)) contagens[id] = v;
  // Mídia sem comentário é confirmada sem leitura.
  for (const m of naJanela.values()) if (m.n <= 0) contagens[m.id] = { n: 0, em: contagens[m.id]?.n === 0 ? contagens[m.id].em : agora.getTime(), lido: agora.getTime() };
  const pendentes: Pendentes = {};
  for (const [id, p] of Object.entries(cur.pendentes)) if (monitorados.has(id)) pendentes[id] = p;
  r.contagens = contagens;
  r.pendentes = pendentes;
  return naJanela;
}

/**
 * Fase 2, uma mídia da fila global, com o orçamento da conta. "segue": próxima da fila; "conta": esta conta para
 * nesta rodada; "rodada": a rodada para (prazo). Leitura confirmada grava `lido` (rodízio nas rodadas seguintes).
 */
async function lerMidia(deps: ConsultaDeps, e: ContaNaRodada, mediaId: string): Promise<"segue" | "conta" | "rodada"> {
  const { conta, cur, r, l, inicio: agora } = e;
  const { contagens, pendentes } = r;
  const pisoBase = pisoDaConta(conta, cur, agora);
  {
    const m = e.naJanela.get(mediaId)!;
    const pend = pendentes[mediaId];
    // Continuação vale para a contagem do começo da leitura; contagem mudada desde então relê do começo.
    const continua = pend && pend.n === m.n ? pend : null;
    const nInicio = m.n;
    const piso = pisoDaMidia(pisoBase, cur.contagens[mediaId]);
    const lido = await lerComentarios(deps, l, mediaId, continua?.after ?? null);
    const rows: LinhaConsulta[] = [];
    for (const c of lido.comentarios) {
      const id = typeof c?.id === "string" || typeof c?.id === "number" ? String(c.id) : "";
      const postedAt = new Date(String(c?.timestamp ?? ""));
      if (!id || Number.isNaN(postedAt.getTime())) continue;
      const userId = c?.from?.id !== undefined && c?.from?.id !== null ? String(c.from.id) : null;
      if (userId === conta.externalId) {
        r.propria++;
        continue;
      }
      if (postedAt.getTime() < piso.getTime()) {
        r.antigos++;
        continue;
      }
      rows.push({ id, mediaId, parentId: null, text: typeof c?.text === "string" ? c.text : "", userId, postedAt, fromProfile: false });
    }
    if (rows.length) {
      const g = await deps.gravar({ db: deps.db, clientId: conta.clientId, igUserId: conta.externalId, mediaId, rows, agora });
      // rev2 R2-P1-02: gravação suspensa (motor parado no meio da rodada, conta fora) não confirma nada.
      if (g.suspensa) {
        r.motivo = `gravacao_suspensa:${g.suspensa}`;
        return "conta";
      }
      r.gravados += g.gravados;
      r.jaExistiam += g.jaExistiam;
    }
    if (lido.motivo) {
      r.motivo = lido.motivo;
      // Sem página lida (orçamento ou prazo antes da 1ª chamada): segue sem pendência, escolhida de novo na próxima.
      if (lido.after) pendentes[mediaId] = { after: lido.after, n: continua ? continua.n : nInicio };
      if (lido.motivo === "teto_midia") return "segue";
      return lido.motivo === "prazo_rodada" ? "rodada" : "conta";
    }
    delete pendentes[mediaId];
    const ant = cur.contagens[mediaId];
    contagens[mediaId] = { n: continua ? continua.n : nInicio, em: ant && ant.n === nInicio ? ant.em : agora.getTime(), lido: agora.getTime() };
  }
  return "segue";
}

async function renovarTrava(deps: ConsultaDeps, contaId: string): Promise<boolean> {
  const agora = deps.agora();
  const n = await deps.db.$executeRaw`
    UPDATE ig_comment_poll_cursors SET locked_until = ${new Date(agora.getTime() + LEASE_MS)}, updated_at = ${agora}
    WHERE channel_account_id = ${contaId} AND lock_owner = ${deps.dono} AND locked_until > ${agora}`;
  return n > 0;
}

/** Cria o cursor da conta em "agora" (primeira rodada) e tenta pegar a trava. Null: outra réplica ou em recuo. */
async function pegarConta(deps: ConsultaDeps, conta: ContaConsulta, agora: Date): Promise<Cursor | null> {
  await deps.db.$executeRaw`
    INSERT INTO ig_comment_poll_cursors (channel_account_id, desde, cursor_at, updated_at)
    VALUES (${conta.id}, ${agora}, ${agora}, ${agora})
    ON CONFLICT (channel_account_id) DO NOTHING`;
  const [row] = await deps.db.$queryRaw<Array<{ desde: Date; cursor_at: Date; contagens: unknown; pendentes: unknown; falhas: number }>>`
    UPDATE ig_comment_poll_cursors
    SET locked_until = ${new Date(agora.getTime() + LEASE_MS)}, lock_owner = ${deps.dono}, updated_at = ${agora}
    WHERE channel_account_id = ${conta.id}
      AND (locked_until IS NULL OR locked_until <= ${agora})
      AND (backoff_until IS NULL OR backoff_until <= ${agora})
    RETURNING desde, cursor_at, contagens, pendentes, falhas`;
  if (!row) return null;
  const obj = <T>(v: unknown): T => (v && typeof v === "object" && !Array.isArray(v) ? (v as T) : ({} as T));
  return { desde: row.desde, cursorAt: row.cursor_at, contagens: obj<Contagens>(row.contagens), pendentes: obj<Pendentes>(row.pendentes), falhas: row.falhas };
}

/**
 * Fecha a rodada da conta. Completa: o cursor anda até o início da rodada. Parcial (teto, orçamento ou prazo): o
 * cursor fica onde estava e a pendência é gravada para continuar. Grava atendida_em (ordem da fase 1 na rodada
 * seguinte). Só com a trava ainda desta réplica.
 */
async function concluir(deps: ConsultaDeps, contaId: string, inicio: Date, r: ResultadoConta): Promise<boolean> {
  const ate = r.completa ? inicio : new Date(0);
  const n = await deps.db.$executeRaw`
    UPDATE ig_comment_poll_cursors
    SET cursor_at = GREATEST(cursor_at, ${ate}), contagens = ${JSON.stringify(r.contagens)}::jsonb,
        pendentes = ${JSON.stringify(r.pendentes)}::jsonb,
        falhas = 0, backoff_until = NULL, atendida_em = ${inicio},
        last_error = ${r.completa ? null : `leitura parcial (${r.motivo ?? "pendente"})`},
        locked_until = NULL, lock_owner = NULL, updated_at = ${deps.agora()}
    WHERE channel_account_id = ${contaId} AND lock_owner = ${deps.dono} AND locked_until > ${deps.agora()}`;
  return n > 0;
}

async function recuar(deps: ConsultaDeps, contaId: string, ms: number, motivo: string): Promise<void> {
  const agora = deps.agora();
  await deps.db.$executeRaw`
    UPDATE ig_comment_poll_cursors
    SET backoff_until = ${new Date(agora.getTime() + ms)}, falhas = falhas + 1, last_error = ${motivo},
        locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
    WHERE channel_account_id = ${contaId} AND lock_owner = ${deps.dono}`;
}

async function lerToken(clientId: string): Promise<string | null> {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { metaToken: true } });
  return c?.metaToken?.trim() || null;
}

export function depsPadrao(): ConsultaDeps {
  return {
    db: prisma,
    graphGet: (path, token, params) => graphGetOnce(path, token, params ?? {}),
    token: lerToken,
    tokenInvalido: (clientId) => markTokenInvalid(clientId, TOKEN_INVALID_MESSAGE),
    usoPct: currentUsagePct,
    gravar: gravarComentariosDaConsulta,
    agora: () => new Date(),
    dono: `ig-poll:${randomUUID()}`,
    log: logger,
  };
}

type Res = Extract<ResultadoRodada, { contas: number }>;

/**
 * Erro de uma conta (fase 1 ou 2): recuo e log. "rodada": limite da Meta, a rodada para. A trava perdida não recua
 * (lock_owner já é outro).
 */
async function tratarErro(deps: ConsultaDeps, conta: ContaConsulta, cur: Cursor, err: unknown, res: Res): Promise<"segue" | "rodada"> {
  if (err instanceof TravaPerdida) {
    res.trava++;
    deps.log.warn({ tipo: "ig_poll_trava", conta: conta.id }, "Consulta de comentários: trava perdida, leitura interrompida");
    return "segue";
  }
  res.falhas++;
  if (ehLimite(err)) {
    const ms = RECUO_LIMITE_MS[Math.min(cur.falhas, RECUO_LIMITE_MS.length - 1)];
    await recuar(deps, conta.id, ms, "limite de uso da Meta");
    deps.log.warn({ tipo: "ig_poll_limite", conta: conta.id, recuoS: ms / 1000 }, "Consulta de comentários: limite da Meta, rodada encerrada");
    res.limite = true;
    return "rodada";
  }
  if (ehToken(err)) {
    await recuar(deps, conta.id, RECUO_TOKEN_MS, "token inválido");
    try {
      await deps.tokenInvalido(conta.clientId);
    } catch {
      /* o recuo já foi gravado; o aviso tenta de novo na próxima */
    }
    deps.log.warn({ tipo: "ig_poll_token", conta: conta.id, clientId: conta.clientId }, "Consulta de comentários: token inválido, conta em recuo");
    return "segue";
  }
  await recuar(deps, conta.id, RECUO_ERRO_MS, err instanceof GraphError ? `erro da Meta (${err.kind})` : "erro na consulta");
  deps.log.warn(
    { tipo: "ig_poll_erro", conta: conta.id, codigo: err instanceof GraphError ? err.code : undefined, erro: err instanceof Error ? err.name : "erro" },
    "Consulta de comentários: falha na conta, segue para a próxima",
  );
  return "segue";
}

async function fecharConta(deps: ConsultaDeps, conta: ContaConsulta, inicio: Date, l: Leitura, r: ResultadoConta, res: Res): Promise<void> {
  if (!(await concluir(deps, conta.id, inicio, r))) {
    res.trava++;
    deps.log.warn({ tipo: "ig_poll_trava", conta: conta.id }, "Consulta de comentários: trava perdida, leitura interrompida");
    return;
  }
  if (r.completa) res.lidas++;
  else {
    res.parciais++;
    deps.log.warn({ tipo: "ig_poll_parcial", conta: conta.id, motivo: r.motivo, chamadas: l.chamadas, pendentes: Object.keys(r.pendentes).length }, "Consulta de comentários: leitura parcial, continua na próxima rodada");
  }
  res.gravados += r.gravados;
  res.jaExistiam += r.jaExistiam;
  res.ignoradosPropria += r.propria;
  res.ignoradosAntigos += r.antigos;
}

/**
 * Uma rodada, em duas fases (rev6 R6-P1-01, justiça entre contas). Nunca lança por erro de uma conta; erro de banco
 * sobe para o runTick.
 * 1) Pega as contas com post monitorado e confere a contagem de cada post, a conta atendida há mais tempo primeiro
 *    (atendida_em, nunca atendida antes), até PRAZO_LISTAGEM_MS; a que ficou de fora abre a rodada seguinte.
 * 2) Fila global de leitura entre as contas listadas (ordenarFila): contagem mudada ou nunca lida; continuação;
 *    contas alternadas. Post com a mesma contagem e sem continuação não é lido.
 *    Orçamento (CHAMADAS_POR_CONTA, PRAZO_CONTA_MS) por conta e
 *    PRAZO_RODADA_MS para a rodada. Conta que estoura o orçamento sai da fila; as outras seguem.
 * 3) Conclui cada conta (completa só com a fila dela esvaziada, sem pendência).
 */
export async function rodarConsultaComentarios(parcial: Partial<ConsultaDeps> = {}): Promise<ResultadoRodada> {
  if (!igCommentsPollOn()) return { parada: "desligada" };
  const deps: ConsultaDeps = { ...depsPadrao(), ...parcial };
  if (!(await automationsRunOn(deps.db))) return { parada: "automations.run" };
  if (deps.usoPct() >= USO_ALTO_PCT) {
    deps.log.info({ tipo: "ig_poll_uso_alto" }, "Consulta de comentários: uso da Meta alto, rodada adiada");
    return { parada: "uso alto" };
  }
  const t0 = deps.agora().getTime();
  // Só contas com post monitorado: mídia marcada (media_ids, all_posts falso) em gatilho de comentário ligado de fluxo
  // no ar e publicado, do mesmo cliente e organização, sem conta escolhida ou com esta conta (o mesmo filtro que o
  // processador de comentário usa). Gatilho de "qualquer post" não entra (limitação aceita).
  // AUTOMATIONS_ACCOUNTS: com a lista preenchida, só as contas listadas; as outras nem são consultadas.
  const liberadas = contasAutomacao();
  const contas = await deps.db.$queryRaw<ContaConsulta[]>`
    SELECT ca.id, ca.external_id AS "externalId", ca.client_id AS "clientId", ca.created_at AS "createdAt",
      array_agg(DISTINCT m.media_id ORDER BY m.media_id) AS midias
    FROM channel_accounts ca
    JOIN automation_flows f ON f.client_id = ca.client_id AND f.organization_id = ca.organization_id
      AND f.status = 'no_ar' AND f.current_version_id IS NOT NULL
      AND (f.channel_account_id IS NULL OR f.channel_account_id = ca.id)
    JOIN automation_triggers t ON t.flow_id = f.id AND t.client_id = f.client_id AND t.organization_id = f.organization_id
      AND t.kind = 'comentario' AND t.enabled AND NOT t.all_posts
    CROSS JOIN LATERAL unnest(t.media_ids) AS m(media_id)
    LEFT JOIN ig_comment_poll_cursors k ON k.channel_account_id = ca.id
    WHERE ca.channel = 'instagram' AND ca.status = 'active' AND ca.scope = 'CLIENT' AND ca.meta_app_key = 'instagram'
      AND ca.client_id IS NOT NULL AND m.media_id <> ''
      AND (${liberadas === null} OR ca.id = ANY(${liberadas ?? []}::text[]))
    GROUP BY ca.id, ca.external_id, ca.client_id, ca.created_at, k.atendida_em
    ORDER BY k.atendida_em ASC NULLS FIRST, ca.id`;
  const res: Res = {
    contas: contas.length, lidas: 0, ocupadas: 0, gravados: 0, jaExistiam: 0, ignoradosPropria: 0, ignoradosAntigos: 0,
    limite: false, falhas: 0, parciais: 0, trava: 0,
  };

  // 1) Contagem dos posts monitorados de todas as contas.
  const naRodada: ContaNaRodada[] = [];
  let encerrada = false;
  for (const conta of contas) {
    if (deps.agora().getTime() - t0 >= PRAZO_LISTAGEM_MS) break;
    const inicio = deps.agora();
    const cur = await pegarConta(deps, conta, inicio);
    if (!cur) {
      res.ocupadas++;
      continue;
    }
    const token = await deps.token(conta.clientId).catch(() => null);
    if (!token) {
      res.falhas++;
      await recuar(deps, conta.id, RECUO_TOKEN_MS, "sem token");
      continue;
    }
    const l: Leitura = { conta, token, chamadas: 0, gasto: 0, fimRodada: t0 + PRAZO_RODADA_MS };
    const r = novoResultado(cur);
    try {
      const naJanela = await listarConta(deps, l, cur, inicio, r);
      naRodada.push({ conta, cur, inicio, l, r, naJanela, restantes: 0, parada: false, erro: false });
    } catch (err) {
      if ((await tratarErro(deps, conta, cur, err, res)) === "rodada") {
        encerrada = true;
        break;
      }
    }
  }

  // 2) Fila global de leitura.
  const fila = ordenarFila(
    naRodada.flatMap((e, conta) => {
      const itens = classificarMidias([...e.naJanela.values()], e.cur.contagens, e.r.pendentes, e.inicio);
      e.restantes = itens.length;
      return itens.map((x) => ({ ...x, conta, e }));
    }),
  );
  for (const item of encerrada ? [] : fila) {
    const { e } = item;
    if (e.parada || e.erro) continue;
    if (deps.agora().getTime() >= t0 + PRAZO_RODADA_MS) break;
    try {
      const passo = await lerMidia(deps, e, item.id);
      e.restantes--;
      if (passo === "conta") e.parada = true;
      if (passo === "rodada") break;
    } catch (err) {
      e.erro = true;
      if ((await tratarErro(deps, e.conta, e.cur, err, res)) === "rodada") break;
    }
  }

  // 3) Conclusão das contas listadas.
  for (const e of naRodada) {
    if (e.erro) continue;
    if (e.restantes > 0 && !e.r.motivo) e.r.motivo = res.limite ? "rodada_encerrada" : "prazo_rodada";
    e.r.completa = e.r.motivo === null && Object.keys(e.r.pendentes).length === 0;
    await fecharConta(deps, e.conta, e.inicio, e.l, e.r, res);
  }
  if (res.gravados || res.falhas || res.parciais || res.trava) {
    deps.log.info({ tipo: "ig_poll_rodada", ...res, ms: deps.agora().getTime() - t0 }, "Consulta de comentários do Instagram");
  }
  return res;
}
