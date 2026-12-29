/**
 * GT.17 (ADR-05): acesso tipado a gov_holidays e gov_absences. Só dados: diaUtil, expediente e ausente são a GT.18a,
 * assim como a autorização e a trilha `calendario`. Datas são dias locais da organização, em "AAAA-MM-DD".
 * Toda leitura e escrita filtra pela organização. Cancelar preenche canceled_*; apagar, só na exclusão LGPD
 * (apagarAusenciasDoUsuario).
 */
import type { GovAbsence, GovHoliday, Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";

type Db = Prisma.TransactionClient;

/** "AAAA-MM-DD" → Date à meia-noite UTC, como o Prisma lê e grava colunas DATE. Recusa data que não existe. */
export function diaParaData(dia: string): Date {
  const d = new Date(`${dia}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== dia) {
    throw new RangeError(`Dia inválido: ${dia}`);
  }
  return d;
}

export function registrarFeriado(
  f: { organizationId: string; day: string; nome: string; createdBy: string },
  db: Db = prisma,
): Promise<GovHoliday> {
  return db.govHoliday.create({ data: { ...f, day: diaParaData(f.day) } });
}

/** Feriados ativos entre `de` e `ate`, os dois incluídos. */
export function listarFeriados(organizationId: string, de: string, ate: string, db: Db = prisma): Promise<GovHoliday[]> {
  return db.govHoliday.findMany({
    where: { organizationId, canceledAt: null, day: { gte: diaParaData(de), lte: diaParaData(ate) } },
    orderBy: { day: "asc" },
  });
}

export interface Cancelamento {
  organizationId: string;
  id: string;
  canceledBy: string;
  cancelMotivo: string;
}

/** false = não é da organização, não existe ou já estava cancelado. */
export async function cancelarFeriado({ organizationId, id, ...c }: Cancelamento, db: Db = prisma): Promise<boolean> {
  const r = await db.govHoliday.updateMany({
    where: { id, organizationId, canceledAt: null },
    data: { ...c, canceledAt: new Date() },
  });
  return r.count === 1;
}

/** Recusa usuário que não é membro da organização (o banco não amarra os dois). */
export async function registrarAusencia(
  a: { organizationId: string; userId: string; startsOn: string; endsOn: string; createdBy: string },
  db: Db = prisma,
): Promise<GovAbsence> {
  const membro = await db.organizationMember.findUnique({
    where: { organizationId_userId: { organizationId: a.organizationId, userId: a.userId } },
    select: { id: true },
  });
  if (!membro) throw new RangeError("Usuário não é membro da organização.");
  return db.govAbsence.create({
    data: { ...a, startsOn: diaParaData(a.startsOn), endsOn: diaParaData(a.endsOn), tipo: "AUSENCIA" },
  });
}

/** Ausências ativas que tocam o intervalo [de, ate], de um usuário ou de todos. */
export function listarAusencias(
  organizationId: string,
  filtro: { de: string; ate: string; userId?: string },
  db: Db = prisma,
): Promise<GovAbsence[]> {
  return db.govAbsence.findMany({
    where: {
      organizationId,
      canceledAt: null,
      ...(filtro.userId !== undefined ? { userId: filtro.userId } : {}),
      startsOn: { lte: diaParaData(filtro.ate) },
      endsOn: { gte: diaParaData(filtro.de) },
    },
    orderBy: [{ startsOn: "asc" }, { id: "asc" }],
  });
}

export async function cancelarAusencia({ organizationId, id, ...c }: Cancelamento, db: Db = prisma): Promise<boolean> {
  const r = await db.govAbsence.updateMany({
    where: { id, organizationId, canceledAt: null },
    data: { ...c, canceledAt: new Date() },
  });
  return r.count === 1;
}

/**
 * Exclusão LGPD do usuário interno, numa organização: apaga as ausências dele (inclusive as canceladas) e anula a
 * autoria que ele deixou nas ausências de outras pessoas e nos feriados. Depois disso o calendário não barra mais o
 * DELETE do usuário. Quem pertence a várias organizações precisa de uma chamada por organização. O produto não apaga
 * usuário: o procedimento manual está em docs/POLITICA_GUARDA.md (linha de gov_absences).
 */
export async function apagarAusenciasDoUsuario(tx: Db, organizationId: string, userId: string) {
  const { count: apagadas } = await tx.govAbsence.deleteMany({ where: { organizationId, userId } });
  let autorias = 0;
  for (const campo of ["createdBy", "canceledBy"] as const) {
    const where = { organizationId, [campo]: userId };
    const data = { [campo]: null };
    autorias += (await tx.govAbsence.updateMany({ where, data })).count;
    autorias += (await tx.govHoliday.updateMany({ where, data })).count;
  }
  return { apagadas, autorias };
}
