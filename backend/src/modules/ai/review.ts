/**
 * 6.11: revisão humana das sugestões de IA (listar pendentes, editar o texto, aprovar, rejeitar).
 * Aprovar ou rejeitar só grava a decisão (quem e quando); nada é enviado daqui. O envio é tarefa própria (6.8).
 * Transição única e atômica: só PENDING muda, e a condição vai no próprio UPDATE (duas decisões ao mesmo tempo: só uma vale).
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { TIPO_SUGESTAO, parseQualificacao, qualifyUiEnabled, validarQualificacaoEditada } from "./qualify.js";

export const TEXTO_MAX = 4000;
export const LISTA_MAX = 100;

export interface SugestaoPendente {
  id: string;
  tipo: string;
  contexto: string;
  texto: string;
  textoEditado: string | null;
  modelo: string;
  criadaEm: string;
  /** Versão do texto que a tela viu: sha256 do estado e do texto efetivo; vai de volta na edição e na aprovação. */
  versao: string;
}

export type Falha = { ok: false; status: 400 | 404 | 409; code: string; error: string; atual?: SugestaoPendente };
export type Resultado<T> = { ok: true; valor: T } | Falha;

const NAO_ENCONTRADA: Falha = { ok: false, status: 404, code: "NOT_FOUND", error: "Sugestão não encontrada" };

/** Filtro de cliente já resolvido pelo escopo do usuário (organização e clientes liberados). */
export type EscopoCliente = Prisma.ClientWhereInput;

type Db = Pick<PrismaClient, "aiSuggestion" | "$transaction">;

type Linha = { id: string; type: string; inputSummary: string; output: string; editedOutput: string | null; model: string; createdAt: Date; status?: string };
const SELECT = { id: true, type: true, inputSummary: true, output: true, editedOutput: true, model: true, createdAt: true } as const;

/** Versão = conteúdo, não relógio: duas alterações no mesmo milissegundo continuam diferentes. */
export const versaoDe = (status: string, output: string, editedOutput: string | null): string =>
  createHash("sha256").update(`${status}\0${editedOutput ?? output}`, "utf8").digest("hex");

const linha = (s: Linha): SugestaoPendente => ({
  id: s.id,
  tipo: s.type,
  contexto: s.inputSummary,
  texto: s.output,
  textoEditado: s.editedOutput,
  modelo: s.model,
  criadaEm: s.createdAt.toISOString(),
  versao: versaoDe(s.status ?? "PENDING", s.output, s.editedOutput),
});

export async function listarPendentes(db: Db, escopo: EscopoCliente, clientId: string): Promise<SugestaoPendente[]> {
  const rows = await db.aiSuggestion.findMany({
    where: { clientId, status: "PENDING", client: escopo, ...(qualifyUiEnabled() ? {} : { type: { not: TIPO_SUGESTAO } }) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: LISTA_MAX,
    select: SELECT,
  });
  return rows.map(linha);
}

export function validarTexto(v: unknown): Resultado<string> {
  if (typeof v !== "string" || !v.trim()) return { ok: false, status: 400, code: "INVALID_TEXT", error: "Escreva o texto da resposta." };
  const t = v.trim();
  if (t.length > TEXTO_MAX) return { ok: false, status: 400, code: "INVALID_TEXT", error: `O texto passa de ${TEXTO_MAX} caracteres.` };
  return { ok: true, valor: t };
}

export function lerVersao(v: unknown): Resultado<string> {
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) return { ok: false, status: 400, code: "MISSING_VERSION", error: "Recarregue a lista: falta a versão do texto que você viu." };
  return { ok: true, valor: v };
}

const dataBr = (d: Date): string => d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
const ROTULO: Record<string, string> = { APPROVED: "aprovada", EDITED: "aprovada com edição", REJECTED: "rejeitada" };

/**
 * Por que o UPDATE condicional não pegou nenhuma linha: não existe no escopo (404), já foi decidida (409 NOT_PENDING,
 * com quem e quando) ou o texto mudou depois que a pessoa abriu (409 CHANGED, com o texto atual para a tela mostrar).
 */
async function semEfeito(db: Pick<PrismaClient, "aiSuggestion">, escopo: EscopoCliente, id: string): Promise<Falha> {
  const s = await db.aiSuggestion.findFirst({
    where: { id, client: escopo },
    select: { ...SELECT, status: true, reviewedAt: true, reviewedBy: { select: { name: true } } },
  });
  if (!s) return NAO_ENCONTRADA;
  if (s.status !== "PENDING") {
    const quem = s.reviewedBy?.name ? ` por ${s.reviewedBy.name}` : "";
    const quando = s.reviewedAt ? ` em ${dataBr(s.reviewedAt)}` : "";
    return { ok: false, status: 409, code: "NOT_PENDING", error: `Esta sugestão já foi ${ROTULO[s.status] ?? "decidida"}${quem}${quando}.` };
  }
  return {
    ok: false, status: 409, code: "CHANGED", atual: linha(s),
    error: "O texto desta sugestão mudou depois que você abriu a lista. Confira o texto novo e decida de novo.",
  };
}

/**
 * Trava a linha (FOR UPDATE), confere se o texto atual ainda é o que a pessoa viu e só então grava, tudo numa transação.
 * A versão devolvida é calculada do que foi gravado, sem leitura separada depois.
 */
async function travadaNaVersao<T>(
  db: Db, escopo: EscopoCliente, id: string, versao: string,
  gravar: (tx: Prisma.TransactionClient, atual: { type: string; output: string; editedOutput: string | null }) => Promise<Resultado<T>>,
): Promise<Resultado<T>> {
  return db.$transaction(async (tx) => {
    const visivel = await tx.aiSuggestion.findFirst({ where: { id, client: escopo }, select: { id: true } });
    if (!visivel) return NAO_ENCONTRADA;
    await tx.$queryRaw`SELECT id FROM ai_suggestions WHERE id = ${id} FOR UPDATE`;
    const atual = await tx.aiSuggestion.findFirst({ where: { id, status: "PENDING", client: escopo }, select: { type: true, output: true, editedOutput: true } });
    if (!atual || versaoDe("PENDING", atual.output, atual.editedOutput) !== versao) return semEfeito(tx, escopo, id);
    return gravar(tx, atual);
  });
}

/** Edita só se o texto atual é o que a pessoa viu; a versão devolvida é a do texto gravado. */
export async function editarTexto(db: Db, escopo: EscopoCliente, id: string, texto: string, versao: string): Promise<Resultado<{ id: string; textoEditado: string; versao: string }>> {
  return travadaNaVersao(db, escopo, id, versao, async (tx, atual) => {
    // 6.5/2: nota de lead só aceita o formato nota/motivo/próxima ação; grava o JSON normalizado.
    let gravado = texto;
    if (atual.type === TIPO_SUGESTAO) {
      const v = validarQualificacaoEditada(texto);
      if (!v.ok) return { ok: false, status: 400, code: "INVALID_FORMAT", error: v.error };
      gravado = v.json;
    }
    const r = await tx.aiSuggestion.updateMany({ where: { id, status: "PENDING", client: escopo }, data: { editedOutput: gravado } });
    if (r.count === 0) return semEfeito(tx, escopo, id);
    return { ok: true, valor: { id, textoEditado: gravado, versao: versaoDe("PENDING", atual.output, gravado) } };
  });
}

/** Aprova exatamente a versão que a pessoa viu e confirmou; se o texto mudou, 409 CHANGED. */
export async function aprovar(db: Db, escopo: EscopoCliente, id: string, usuarioId: string, agora: Date, versao: string): Promise<Resultado<{ id: string; status: "APPROVED" | "EDITED" }>> {
  return travadaNaVersao(db, escopo, id, versao, async (tx, atual) => {
    if (atual.type === TIPO_SUGESTAO && !parseQualificacao(atual.editedOutput ?? atual.output)) {
      return { ok: false, status: 400, code: "INVALID_FORMAT", error: "O texto desta nota não está no formato nota, motivo e próxima ação. Edite antes de aprovar." };
    }
    const status = atual.editedOutput !== null && atual.editedOutput !== atual.output ? "EDITED" : "APPROVED";
    const r = await tx.aiSuggestion.updateMany({ where: { id, status: "PENDING", client: escopo }, data: { status, reviewedById: usuarioId, reviewedAt: agora } });
    if (r.count === 0) return semEfeito(tx, escopo, id);
    return { ok: true, valor: { id, status } };
  });
}

export async function rejeitar(db: Db, escopo: EscopoCliente, id: string, usuarioId: string, agora: Date): Promise<Resultado<{ id: string; status: "REJECTED" }>> {
  const r = await db.aiSuggestion.updateMany({
    where: { id, status: "PENDING", client: escopo },
    data: { status: "REJECTED", reviewedById: usuarioId, reviewedAt: agora },
  });
  if (r.count === 0) return semEfeito(db, escopo, id);
  return { ok: true, valor: { id, status: "REJECTED" } };
}
