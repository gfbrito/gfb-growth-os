/**
 * GT.8 (GOV-01, expand da GOV-03; 05 §4.2.1, §5.3, §6.3, ADR-10): serviço de atribuição de gestor ao cliente.
 *
 * Operações: atribuir titular, transferir titular, designar substituto (com fim obrigatório, D-17 A), encerrar
 * atribuição, e as consultas "titular em D" e "vigentes em D". Nenhuma rota chama este módulo nesta tarefa (as rotas
 * são a GT.27a, atrás de GOV_API_ENABLED); o backfill (GT.10b) grava pelo próprio script.
 *
 * Regras da escrita (tudo numa transação READ COMMITTED, exigida pelo gatilho de sobreposição da GT.7):
 *   1. `pg_advisory_xact_lock(hashtext('gov:assign:'||client_id))`, a MESMA chave do gatilho da GT.7, antes de
 *      qualquer leitura: duas trocas no mesmo cliente se enfileiram na trava (sem ciclo de travas, sem 40P01) e a
 *      segunda, em READ COMMITTED, enxerga o que a primeira gravou.
 *   2. CAS na linha TITULAR aberta (`expectedTitularId`, ADR-10): `UPDATE … WHERE id = $esperado AND valid_until
 *      IS NULL AND ended_at IS NULL`; 0 linhas = 409 VERSAO_DESATUALIZADA com o titular atual. Sem esperado e com
 *      titular aberto = 409 TITULAR_JA_EXISTE. O índice único parcial da GT.7 é a garantia dura (23505 = 409).
 *   3. Escrita dupla nos campos legados `clients.manager_id` e `clients.assigned_gestor_id`: os dois passam a ser
 *      o usuário do titular aberto (ou NULL sem titular). Substituto e apoio não mexem no legado.
 *   4. Evento `atribuicao` em governance_events por `registrarEvento` (GT.6a), com motivo da lista fechada
 *      MOTIVOS_ATRIBUICAO (o mesmo código vai para gov_assignments.motivo/end_motivo: nenhum texto livre).
 *   5. **Não toca em `client_members`** (A-02): o acesso que vem da atribuição é a GT.9.
 *
 * Chaves: a escrita só roda com GOV_ASSIGNMENT_WRITE_ENABLED=1 (a mesma que faz o PUT /api/clients/:id recusar
 * mudar o titular legado; sem ela, o legado é escrito pela tela de cadastro e a paridade não se sustenta) E com
 * GOV_AUDIT_PERSIST_ENABLED=1 (atribuição sem prova não acontece). Desligadas = 503, nada é gravado.
 * As consultas não dependem de chave (só leem).
 *
 * O relógio é o do banco (clock_timestamp() truncado no ms, lido DEPOIS da trava): o gatilho da GT.7 compara
 * valid_until com now(), e trocas enfileiradas na trava ficam em ordem.
 */
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { sanitizeModules, isAccessKey, MODULE_KEYS } from "../../middlewares/access.js";
import {
  registrarEvento,
  trilhaPersistenteLigada,
  alvoAtribuicao,
  MOTIVOS_ATRIBUICAO,
  type MotivoAtribuicao,
} from "./eventos.js";

/** `GOV_ASSIGNMENT_WRITE_ENABLED` = "1" liga a escrita da atribuição (e a recusa no PUT legado). */
export function atribuicaoEscritaLigada(): boolean {
  return process.env.GOV_ASSIGNMENT_WRITE_ENABLED === "1";
}

export type PapelAtribuicao = "TITULAR" | "SUBSTITUTO" | "APOIO";

/** Quem executa (vem da sessão na rota da GT.27a). */
export interface Ator {
  userId: string;
  /** Papel do usuário na organização (UserRole). */
  role: string;
  organizationId: string;
  requestId?: string | null;
}

export interface Atribuicao {
  id: string;
  organizationId: string;
  clientId: string;
  userId: string;
  role: PapelAtribuicao;
  validFrom: Date;
  validUntil: Date | null;
  modules: string[];
  motivo: string;
  createdBy: string;
  createdAt: Date;
  endedBy: string | null;
  endedAt: Date | null;
  endMotivo: string | null;
}

export type CodigoAtribuicao =
  | "ATRIBUICAO_DESLIGADA"
  | "TRILHA_DESLIGADA"
  | "PAPEL_NAO_PERMITIDO"
  | "CLIENTE_NAO_ENCONTRADO"
  | "ATRIBUICAO_NAO_ENCONTRADA"
  | "VERSAO_DESATUALIZADA"
  | "TITULAR_JA_EXISTE"
  | "SOBREPOSICAO"
  | "EM_PROCESSAMENTO"
  | "REGRA_VIOLADA"
  | "SUBSTITUTO_SEM_FIM";

/** Erro com status HTTP e código do 05 §6.2; `extra` vai no corpo (ex.: `atual`). */
export class AtribuicaoErro extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422 | 503,
    readonly code: CodigoAtribuicao,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "AtribuicaoErro";
  }
}

/** D-17 A: só OWNER e ADMIN atribuem e designam (SUPER_ADMIN = OWNER, 05 §7). */
const PAPEIS_ATOR = new Set(["SUPER_ADMIN", "OWNER", "ADMIN"]);
/** Quem pode receber atribuição: equipe da agência na mesma organização (CLIENT e COLLABORATOR não). */
const PAPEIS_ALVO = new Set(["OWNER", "ADMIN", "GESTOR"]);
/** Tolerância de relógio para `validFrom` "agora" vindo da tela (retroatribuição não é permitida, 05 §6.3). */
export const TOLERANCIA_RELOGIO_MS = 60_000;
const LOCK_TIMEOUT = "5s";
const TX_OPCOES = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5_000,
  timeout: 15_000,
} as const;

type Tx = Prisma.TransactionClient;
type Leitor = Pick<Tx, "$queryRawUnsafe">;
/** O `prisma` da aplicação (com extensão) ou um PrismaClient simples. */
export type Db = Pick<PrismaClient, "$transaction" | "$queryRawUnsafe">;

// ---------------------------------------------------------------------------
// Validação de entrada
// ---------------------------------------------------------------------------
function exigirLigado(): void {
  if (!atribuicaoEscritaLigada()) {
    throw new AtribuicaoErro(503, "ATRIBUICAO_DESLIGADA", "A atribuição de gestor ainda não está ligada.");
  }
  if (!trilhaPersistenteLigada()) {
    throw new AtribuicaoErro(503, "TRILHA_DESLIGADA", "A trilha de auditoria está desligada; a atribuição não foi feita.");
  }
}

function exigirAtor(ator: Ator): void {
  if (!ator?.userId || !ator.organizationId || !PAPEIS_ATOR.has(ator.role)) {
    throw new AtribuicaoErro(403, "PAPEL_NAO_PERMITIDO", "Só o dono ou um administrador pode mudar a atribuição.");
  }
}

function exigirMotivo(motivo: unknown): MotivoAtribuicao {
  const m = typeof motivo === "string" ? motivo.trim() : "";
  if (!(MOTIVOS_ATRIBUICAO as readonly string[]).includes(m)) {
    throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Escolha um motivo da lista.", { campo: "motivo" });
  }
  return m as MotivoAtribuicao;
}

/** Módulos do AccessMap (módulo inteiro ou aba). Desconhecido = 422; lista vazia = 422. */
function exigirModulos(lista: unknown): string[] {
  if (!Array.isArray(lista) || lista.length === 0) {
    throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Escolha pelo menos um módulo.", { campo: "modules" });
  }
  const limpa = sanitizeModules(lista);
  if (lista.some((k) => !isAccessKey(k)) || limpa.length === 0) {
    throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Módulo desconhecido.", { campo: "modules" });
  }
  return limpa;
}

function exigirData(v: unknown, campo: string): Date {
  const d = v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) {
    throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Data inválida.", { campo });
  }
  return d;
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------
const COLUNAS = `id, organization_id AS "organizationId", client_id AS "clientId", user_id AS "userId", role,
  valid_from AS "validFrom", valid_until AS "validUntil", modules, motivo, created_by AS "createdBy",
  created_at AS "createdAt", ended_by AS "endedBy", ended_at AS "endedAt", end_motivo AS "endMotivo"`;

/** Código SQLSTATE de um erro do Prisma (raw: meta.code; senão, o código no texto). */
export function codigoPg(e: unknown): string | null {
  const meta = (e as { meta?: { code?: unknown } })?.meta;
  if (meta && typeof meta.code === "string" && /^[0-9A-Z]{5}$/.test(meta.code)) return meta.code;
  const m = /\b(23505|23P01|23514|55P03|40P01|40001)\b/.exec(String((e as Error)?.message ?? ""));
  return m ? m[1] : null;
}

async function prepararTx(tx: Tx, clientId: string): Promise<Date> {
  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
  // Mesma chave do gatilho de sobreposição da GT.7 (reentrante na mesma transação).
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('gov:assign:' || $1))`, clientId);
  const [{ t }] = await tx.$queryRawUnsafe<Array<{ t: Date }>>(
    `SELECT date_trunc('milliseconds', clock_timestamp()) AS t`,
  );
  return t;
}

async function travarCliente(
  tx: Tx,
  organizationId: string,
  clientId: string,
): Promise<{ managerId: string | null; assignedGestorId: string | null }> {
  const r = await tx.$queryRawUnsafe<Array<{ managerId: string | null; assignedGestorId: string | null }>>(
    `SELECT manager_id AS "managerId", assigned_gestor_id AS "assignedGestorId"
       FROM clients WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
    clientId,
    organizationId,
  );
  if (!r[0]) throw new AtribuicaoErro(404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
  return r[0];
}

/** Usuário ativo da MESMA organização, com papel da equipe da agência. */
async function exigirUsuarioAlvo(tx: Tx, organizationId: string, userId: string): Promise<void> {
  const r = await tx.$queryRawUnsafe<Array<{ role: string; ativo: boolean }>>(
    `SELECT om.role::text AS role, u.is_active AS ativo
       FROM organization_members om JOIN users u ON u.id = om.user_id
      WHERE om.organization_id = $1 AND om.user_id = $2`,
    organizationId,
    userId,
  );
  if (!r[0] || !r[0].ativo || !PAPEIS_ALVO.has(r[0].role)) {
    throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Esse usuário não pode receber a atribuição.", { campo: "userId" });
  }
}

async function titularAberto(tx: Leitor, clientId: string): Promise<Atribuicao | null> {
  const r = await tx.$queryRawUnsafe<Atribuicao[]>(
    `SELECT ${COLUNAS} FROM gov_assignments
      WHERE client_id = $1 AND role = 'TITULAR' AND valid_until IS NULL AND ad_account_id IS NULL`,
    clientId,
  );
  return r[0] ?? null;
}

async function inserir(
  tx: Tx,
  a: Omit<Atribuicao, "id" | "createdAt" | "endedBy" | "endedAt" | "endMotivo">,
): Promise<Atribuicao> {
  const r = await tx.$queryRawUnsafe<Atribuicao[]>(
    `INSERT INTO gov_assignments
       (id, organization_id, client_id, user_id, role, valid_from, valid_until, modules, motivo, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8::text[], $9, $10)
     RETURNING ${COLUNAS}`,
    `ga_${randomUUID()}`,
    a.organizationId,
    a.clientId,
    a.userId,
    a.role,
    a.validFrom.toISOString(),
    a.validUntil ? a.validUntil.toISOString() : null,
    a.modules,
    a.motivo,
    a.createdBy,
  );
  return r[0];
}

/** Escrita dupla: os dois campos legados = usuário do titular aberto (ou NULL). */
async function escreverLegado(tx: Tx, organizationId: string, clientId: string, userId: string | null): Promise<void> {
  await tx.$executeRawUnsafe(
    `UPDATE clients SET manager_id = $3, assigned_gestor_id = $3, updated_at = now()
      WHERE id = $1 AND organization_id = $2`,
    clientId,
    organizationId,
    userId,
  );
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const fotoEvento = (a: Atribuicao): Record<string, unknown> => ({
  assignmentId: a.id,
  role: a.role,
  userId: a.userId,
  validFrom: iso(a.validFrom),
  validUntil: iso(a.validUntil),
  modules: a.modules,
});

async function evento(
  tx: Tx,
  ator: Ator,
  clientId: string,
  motivo: MotivoAtribuicao,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): Promise<void> {
  const id = await registrarEvento(tx, {
    kind: "atribuicao",
    organizationId: ator.organizationId,
    clientId,
    actorUserId: ator.userId,
    actorRole: ator.role,
    target: alvoAtribuicao(clientId),
    before,
    after,
    motivo,
    result: "ok",
    requestId: ator.requestId ?? null,
  });
  // A chave foi conferida antes da transação; se ela caiu no meio, nada é gravado (fail-closed).
  if (id === null) throw new AtribuicaoErro(503, "TRILHA_DESLIGADA", "A trilha de auditoria está desligada; a atribuição não foi feita.");
}

/** Roda a transação e traduz conflito do banco em 409 (unicidade, sobreposição, espera da trava). */
async function emTransacao<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db.$transaction(fn, TX_OPCOES);
  } catch (e) {
    if (e instanceof AtribuicaoErro) throw e;
    const c = codigoPg(e);
    if (c === "23505") throw new AtribuicaoErro(409, "TITULAR_JA_EXISTE", "O cliente já tem titular.");
    if (c === "23P01") throw new AtribuicaoErro(409, "SOBREPOSICAO", "Há outra atribuição no mesmo período.");
    if (c === "55P03") throw new AtribuicaoErro(409, "EM_PROCESSAMENTO", "Outra mudança de atribuição deste cliente está em andamento.");
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------
export interface TrocaTitular {
  clientId: string;
  userId: string;
  /** Id da linha TITULAR aberta que a tela viu (null = cliente sem titular). */
  expectedTitularId: string | null;
  motivo: string;
  /** Padrão: todos os módulos. */
  modules?: string[] | null;
}

export interface ResultadoTroca {
  atribuicao: Atribuicao;
  encerrada: Atribuicao | null;
}

/**
 * Atribui (sem titular) ou transfere (com `expectedTitularId`) o titular do cliente, a partir de agora.
 * 409 VERSAO_DESATUALIZADA se a linha aberta não é mais a esperada; 409 TITULAR_JA_EXISTE se já há titular e a
 * tela achava que não.
 */
export async function trocarTitular(db: Db, ator: Ator, p: TrocaTitular): Promise<ResultadoTroca> {
  exigirLigado();
  exigirAtor(ator);
  const motivo = exigirMotivo(p.motivo);
  const modules = p.modules == null ? [...MODULE_KEYS] : exigirModulos(p.modules);
  if (!p.clientId || !p.userId) throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Cliente e usuário são obrigatórios.");
  const esperado = p.expectedTitularId ?? null;
  const org = ator.organizationId;

  return emTransacao(db, async (tx) => {
    const t = await prepararTx(tx, p.clientId);
    await travarCliente(tx, org, p.clientId);
    await exigirUsuarioAlvo(tx, org, p.userId);
    const aberto = await titularAberto(tx, p.clientId);

    let encerrada: Atribuicao | null = null;
    if (esperado === null) {
      if (aberto) {
        throw new AtribuicaoErro(409, "TITULAR_JA_EXISTE", "O cliente já tem titular.", { atual: aberto.id });
      }
    } else {
      if (aberto && aberto.id === esperado && aberto.userId === p.userId) {
        throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Esse usuário já é o titular.", { campo: "userId" });
      }
      // Mesmo ms do início da linha aberta (troca logo depois de outra): fecha 1 ms depois, sem intervalo vazio.
      const fim = aberto && aberto.validFrom.getTime() >= t.getTime() ? new Date(aberto.validFrom.getTime() + 1) : t;
      const r = await tx.$queryRawUnsafe<Atribuicao[]>(
        `UPDATE gov_assignments
            SET valid_until = $4::timestamptz, ended_at = $4::timestamptz, ended_by = $5, end_motivo = $6
          WHERE id = $1 AND client_id = $2 AND organization_id = $3
            AND role = 'TITULAR' AND valid_until IS NULL AND ended_at IS NULL
          RETURNING ${COLUNAS}`,
        esperado,
        p.clientId,
        org,
        fim.toISOString(),
        ator.userId,
        motivo,
      );
      if (!r[0]) {
        throw new AtribuicaoErro(409, "VERSAO_DESATUALIZADA", "A atribuição mudou desde que a tela foi aberta.", {
          atual: aberto?.id ?? null,
        });
      }
      encerrada = r[0];
    }

    const inicio = encerrada?.validUntil ?? t;
    const atribuicao = await inserir(tx, {
      organizationId: org,
      clientId: p.clientId,
      userId: p.userId,
      role: "TITULAR",
      validFrom: inicio,
      validUntil: null,
      modules,
      motivo,
      createdBy: ator.userId,
    });
    await escreverLegado(tx, org, p.clientId, p.userId);
    await evento(
      tx,
      ator,
      p.clientId,
      motivo,
      encerrada ? fotoEvento(encerrada) : null,
      { operacao: encerrada ? "transferir" : "atribuir", encerradaId: encerrada?.id ?? null, ...fotoEvento(atribuicao) },
    );
    return { atribuicao, encerrada };
  });
}

/** Atribui o primeiro titular (o cliente não tem titular aberto). */
export function atribuirTitular(
  db: Db,
  ator: Ator,
  p: Omit<TrocaTitular, "expectedTitularId">,
): Promise<ResultadoTroca> {
  return trocarTitular(db, ator, { ...p, expectedTitularId: null });
}

/** Transfere: encerra a linha aberta `expectedTitularId` agora e abre a do novo titular no mesmo instante. */
export function transferirTitular(
  db: Db,
  ator: Ator,
  p: TrocaTitular & { expectedTitularId: string },
): Promise<ResultadoTroca> {
  if (!p.expectedTitularId) {
    return Promise.reject(new AtribuicaoErro(422, "REGRA_VIOLADA", "Informe o titular atual.", { campo: "expectedTitularId" }));
  }
  return trocarTitular(db, ator, p);
}

export interface NovoSubstituto {
  clientId: string;
  userId: string;
  /** Padrão: agora. Futuro é aceito; passado só dentro da tolerância de relógio. */
  validFrom?: Date | string | null;
  /** Obrigatório (D-17 A): substituto sem fim = 422 SUBSTITUTO_SEM_FIM. */
  validUntil: Date | string | null;
  motivo: string;
  /** Padrão: os módulos do titular aberto (D-17 A). */
  modules?: string[] | null;
}

/** Designa substituto com fim. Não mexe no titular nem no legado. */
export async function designarSubstituto(db: Db, ator: Ator, p: NovoSubstituto): Promise<Atribuicao> {
  exigirLigado();
  exigirAtor(ator);
  const motivo = exigirMotivo(p.motivo);
  if (p.validUntil == null) {
    throw new AtribuicaoErro(422, "SUBSTITUTO_SEM_FIM", "O substituto precisa de data de fim.", { campo: "validUntil" });
  }
  const fim = exigirData(p.validUntil, "validUntil");
  const pedidoInicio = p.validFrom == null ? null : exigirData(p.validFrom, "validFrom");
  const modulesPedidos = p.modules == null ? null : exigirModulos(p.modules);
  if (!p.clientId || !p.userId) throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Cliente e usuário são obrigatórios.");
  const org = ator.organizationId;

  return emTransacao(db, async (tx) => {
    const t = await prepararTx(tx, p.clientId);
    await travarCliente(tx, org, p.clientId);
    await exigirUsuarioAlvo(tx, org, p.userId);
    if (pedidoInicio && pedidoInicio.getTime() < t.getTime() - TOLERANCIA_RELOGIO_MS) {
      throw new AtribuicaoErro(422, "REGRA_VIOLADA", "A vigência não pode começar no passado.", { campo: "validFrom" });
    }
    const inicio = pedidoInicio && pedidoInicio.getTime() > t.getTime() ? pedidoInicio : t;
    if (fim.getTime() <= inicio.getTime()) {
      throw new AtribuicaoErro(422, "REGRA_VIOLADA", "O fim precisa ser depois do início.", { campo: "validUntil" });
    }
    const titular = await titularAberto(tx, p.clientId);
    if (titular && titular.userId === p.userId) {
      throw new AtribuicaoErro(422, "REGRA_VIOLADA", "O titular não pode ser o próprio substituto.", { campo: "userId" });
    }
    const modules = modulesPedidos ?? titular?.modules ?? null;
    if (!modules || modules.length === 0) {
      throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Escolha pelo menos um módulo.", { campo: "modules" });
    }
    const sobre = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM gov_assignments
        WHERE client_id = $1 AND user_id = $2 AND role = 'SUBSTITUTO'
          AND tstzrange(valid_from, valid_until, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')
        LIMIT 1`,
      p.clientId,
      p.userId,
      inicio.toISOString(),
      fim.toISOString(),
    );
    if (sobre[0]) {
      throw new AtribuicaoErro(409, "SOBREPOSICAO", "Esse usuário já é substituto neste período.", { atual: sobre[0].id });
    }
    const atribuicao = await inserir(tx, {
      organizationId: org,
      clientId: p.clientId,
      userId: p.userId,
      role: "SUBSTITUTO",
      validFrom: inicio,
      validUntil: fim,
      modules,
      motivo,
      createdBy: ator.userId,
    });
    await evento(tx, ator, p.clientId, motivo, null, { operacao: "substituto", ...fotoEvento(atribuicao) });
    return atribuicao;
  });
}

export interface Encerramento {
  assignmentId: string;
  motivo: string;
  /** Fim pedido (só SUBSTITUTO/APOIO; padrão agora). TITULAR encerra sempre agora. Nunca no passado. */
  em?: Date | string | null;
}

/**
 * Encerra uma atribuição: só encurta a vigência (o gatilho da GT.7 garante) e grava quem, quando e por quê.
 * CAS na própria linha (`ended_at IS NULL`): encerrar duas vezes = 409. TITULAR encerrado deixa o cliente sem
 * titular e zera os dois campos legados.
 */
export async function encerrarAtribuicao(db: Db, ator: Ator, p: Encerramento): Promise<Atribuicao> {
  exigirLigado();
  exigirAtor(ator);
  const motivo = exigirMotivo(p.motivo);
  const pedidoFim = p.em == null ? null : exigirData(p.em, "em");
  const org = ator.organizationId;

  // A organização entra no WHERE: atribuição de outra organização = 404 (não revela existência).
  const ler = async (x: Leitor): Promise<Atribuicao> => {
    const r = await x.$queryRawUnsafe<Atribuicao[]>(
      `SELECT ${COLUNAS} FROM gov_assignments WHERE id = $1 AND organization_id = $2`,
      p.assignmentId,
      org,
    );
    if (!r[0]) throw new AtribuicaoErro(404, "ATRIBUICAO_NAO_ENCONTRADA", "Atribuição não encontrada.");
    return r[0];
  };
  const previa = await ler(db);
  if (previa.role === "TITULAR" && pedidoFim) {
    throw new AtribuicaoErro(422, "REGRA_VIOLADA", "O titular é encerrado na hora; use a transferência para trocar.", { campo: "em" });
  }

  return emTransacao(db, async (tx) => {
    const t = await prepararTx(tx, previa.clientId);
    await travarCliente(tx, org, previa.clientId);
    const linha = await ler(tx); // relida sob a trava do cliente
    if (pedidoFim && pedidoFim.getTime() < t.getTime()) {
      throw new AtribuicaoErro(422, "REGRA_VIOLADA", "O fim não pode ficar no passado.", { campo: "em" });
    }
    let fim = pedidoFim ?? t;
    if (linha.validFrom.getTime() > t.getTime()) {
      // Começa no futuro: o CHECK exige fim > início e não há intervalo vazio; cancelar antes de começar fica
      // para decisão (ver relatório da GT.8).
      throw new AtribuicaoErro(422, "REGRA_VIOLADA", "Essa atribuição ainda não começou.", { campo: "assignmentId" });
    }
    if (fim.getTime() <= linha.validFrom.getTime()) fim = new Date(linha.validFrom.getTime() + 1);
    // Só encurta: fim já passado (substituto vencido) ou anterior ao pedido fica como está.
    const novoFim = linha.validUntil && linha.validUntil.getTime() <= fim.getTime() ? linha.validUntil : fim;
    const r = await tx.$queryRawUnsafe<Atribuicao[]>(
      `UPDATE gov_assignments
          SET valid_until = $3::timestamptz, ended_at = $4::timestamptz, ended_by = $5, end_motivo = $6
        WHERE id = $1 AND organization_id = $2 AND ended_at IS NULL
          AND (valid_until IS NULL OR valid_until >= $3::timestamptz)
        RETURNING ${COLUNAS}`,
      linha.id,
      org,
      novoFim.toISOString(),
      t.toISOString(),
      ator.userId,
      motivo,
    );
    if (!r[0]) {
      throw new AtribuicaoErro(409, "VERSAO_DESATUALIZADA", "A atribuição já foi encerrada ou mudou.", { atual: linha.id });
    }
    const encerrada = r[0];
    if (encerrada.role === "TITULAR") await escreverLegado(tx, org, encerrada.clientId, null);
    await evento(
      tx,
      ator,
      encerrada.clientId,
      motivo,
      fotoEvento(linha),
      { operacao: "encerrar", ...fotoEvento(encerrada) },
    );
    return encerrada;
  });
}

// ---------------------------------------------------------------------------
// Consulta (sem chave: só leitura)
// ---------------------------------------------------------------------------
/** "Quem era titular em D": `valid_from <= D < valid_until` (fim aberto = sem fim). */
export async function titularEm(
  db: Leitor,
  organizationId: string,
  clientId: string,
  em: Date,
): Promise<Atribuicao | null> {
  const r = await db.$queryRawUnsafe<Atribuicao[]>(
    `SELECT ${COLUNAS} FROM gov_assignments
      WHERE organization_id = $1 AND client_id = $2 AND role = 'TITULAR' AND ad_account_id IS NULL
        AND valid_from <= $3::timestamptz AND (valid_until IS NULL OR valid_until > $3::timestamptz)
      ORDER BY valid_from DESC LIMIT 1`,
    organizationId,
    clientId,
    em.toISOString(),
  );
  return r[0] ?? null;
}

/** Todas as atribuições vigentes em D (titular, substitutos e apoio). Substituto vencido não entra. */
export async function vigentesEm(
  db: Leitor,
  organizationId: string,
  clientId: string,
  em: Date,
): Promise<Atribuicao[]> {
  return db.$queryRawUnsafe<Atribuicao[]>(
    `SELECT ${COLUNAS} FROM gov_assignments
      WHERE organization_id = $1 AND client_id = $2
        AND valid_from <= $3::timestamptz AND (valid_until IS NULL OR valid_until > $3::timestamptz)
      ORDER BY CASE role WHEN 'TITULAR' THEN 0 WHEN 'SUBSTITUTO' THEN 1 ELSE 2 END, valid_from, id`,
    organizationId,
    clientId,
    em.toISOString(),
  );
}

/** Paridade do legado: os dois campos legados = usuário do titular aberto (ou NULL). */
export async function paridadeLegado(
  db: Leitor,
  organizationId: string,
  clientId: string,
): Promise<{ titular: string | null; managerId: string | null; assignedGestorId: string | null; ok: boolean }> {
  const r = await db.$queryRawUnsafe<Array<{ titular: string | null; managerId: string | null; assignedGestorId: string | null }>>(
    `SELECT (SELECT a.user_id FROM gov_assignments a
              WHERE a.client_id = c.id AND a.role = 'TITULAR' AND a.valid_until IS NULL AND a.ad_account_id IS NULL) AS titular,
            c.manager_id AS "managerId", c.assigned_gestor_id AS "assignedGestorId"
       FROM clients c WHERE c.id = $1 AND c.organization_id = $2`,
    clientId,
    organizationId,
  );
  const x = r[0] ?? { titular: null, managerId: null, assignedGestorId: null };
  return { ...x, ok: x.managerId === x.titular && x.assignedGestorId === x.titular };
}

// ---------------------------------------------------------------------------
// PUT /api/clients/:id legado (05 §5.3)
// ---------------------------------------------------------------------------
export const CAMPOS_TITULAR_LEGADO = ["managerId", "assignedGestorId"] as const;

/**
 * Com GOV_ASSIGNMENT_WRITE_ENABLED=1, o PUT legado não muda mais o titular: devolve os campos que MUDARIAM
 * (o chamador responde 422 USE_ATRIBUICAO) e tira do update os que chegaram iguais ("" = null, o formulário
 * manda sempre), para não regravar por cima da escrita dupla. Desligada: não mexe em nada e devolve [].
 */
export function recusaTitularLegado(
  update: Record<string, unknown>,
  atual: { managerId: string | null; assignedGestorId: string | null },
): string[] {
  if (!atribuicaoEscritaLigada()) return [];
  const mudam: string[] = [];
  for (const k of CAMPOS_TITULAR_LEGADO) {
    if (!Object.prototype.hasOwnProperty.call(update, k) || update[k] === undefined) continue;
    const novo = update[k] == null ? "" : String(update[k]);
    if (novo === (atual[k] ?? "")) delete update[k];
    else mudam.push(k);
  }
  return mudam;
}
