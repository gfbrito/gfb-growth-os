/**
 * 1.22b-c: CSV de contatos e fluxos do cliente. Vírgula, UTF-8 com BOM, quebra \r\n.
 */
type Db = (typeof import("../../services/db.js"))["prisma"];

export const BOM = "﻿";
export const LOTE = 1000;
export const COLUNAS_CONTATOS = ["id", "nome", "telefone", "email", "etiquetas", "etapa", "criado_em"] as const;
export const COLUNAS_FLUXOS = ["id", "nome", "situacao", "conta", "criado_em"] as const;

/** Uma célula. Começo com = + - @ tab ou CR ganha ' (o Excel não vira fórmula); depois aspas se precisar. */
export function celulaCsv(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const linha = (cels: unknown[]): string => cels.map(celulaCsv).join(",") + "\r\n";
const iso = (d: Date | null | undefined): string => (d ? d.toISOString() : "");

export interface LinhaContato {
  id: string;
  name: string;
  phone: string;
  email: string;
  tags: string[];
  stage: string;
  createdAt: Date | null;
}

export interface LinhaFluxo {
  id: string;
  name: string;
  status: string;
  channelAccountId: string | null;
  createdAt: Date;
}

export const cabecalhoContatos = (): string => linha([...COLUNAS_CONTATOS]);
export const cabecalhoFluxos = (): string => linha([...COLUNAS_FLUXOS]);

export function linhasContatos(rows: LinhaContato[]): string {
  return rows.map((r) => linha([r.id, r.name, r.phone, r.email, (r.tags ?? []).join(";"), r.stage, iso(r.createdAt)])).join("");
}

export function linhasFluxos(rows: LinhaFluxo[]): string {
  return rows.map((r) => linha([r.id, r.name, r.status, r.channelAccountId, iso(r.createdAt)])).join("");
}

/** Contatos do cliente em pedaços, de 1000 em 1000 por id (cursor). O primeiro pedaço leva o BOM e o cabeçalho. */
export async function* contatosCsv(db: Db, clientId: string): AsyncGenerator<string> {
  yield BOM + cabecalhoContatos();
  let cursor: string | undefined;
  for (;;) {
    const rows: LinhaContato[] = await db.lead.findMany({
      where: { clientId },
      orderBy: { id: "asc" },
      take: LOTE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, name: true, phone: true, email: true, tags: true, stage: true, createdAt: true },
    });
    if (rows.length === 0) return;
    yield linhasContatos(rows);
    if (rows.length < LOTE) return;
    cursor = rows[rows.length - 1].id;
  }
}

export async function* fluxosCsv(db: Db, clientId: string): AsyncGenerator<string> {
  yield BOM + cabecalhoFluxos();
  let cursor: string | undefined;
  for (;;) {
    const rows: LinhaFluxo[] = await db.automationFlow.findMany({
      where: { clientId },
      orderBy: { id: "asc" },
      take: LOTE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, name: true, status: true, channelAccountId: true, createdAt: true },
    });
    if (rows.length === 0) return;
    yield linhasFluxos(rows);
    if (rows.length < LOTE) return;
    cursor = rows[rows.length - 1].id;
  }
}
