/**
 * GT.11 (GOV-03, 05 §5.3): adaptador único do titular. Lê só gov_assignments (nunca os campos legados) e só o
 * TITULAR: substituto e apoio não entram (o "responsável do dia" é a GT.18a). Vigência `valid_from <= em <
 * valid_until` (fim vazio = sem fim), o mesmo recorte de `titularEm` (atribuicao.ts).
 * Não filtra organização: o clientId vem de um registro já no escopo, e a FK composta da GT.7 prende a
 * atribuição à organização do cliente.
 * Os leitores legados só chegam aqui com GOV_ASSIGNMENT_READ_ENABLED=1.
 */
import type { Prisma } from "@prisma/client";

/** `GOV_ASSIGNMENT_READ_ENABLED` = "1" faz os leitores legados lerem o titular vigente. */
export function atribuicaoLeituraLigada(): boolean {
  return process.env.GOV_ASSIGNMENT_READ_ENABLED === "1";
}

/** O `prisma` da aplicação ou a transação de quem chama. */
type Leitor = Pick<Prisma.TransactionClient, "$queryRawUnsafe">;

export interface TitularVigente {
  assignmentId: string;
  clientId: string;
  userId: string;
}

/** Titular de cada cliente em `em`. Cliente sem titular fica fora do mapa. */
export async function titularesVigentes(
  clientIds: string[],
  em: Date,
  db?: Leitor,
): Promise<Map<string, TitularVigente>> {
  if (!clientIds.length) return new Map();
  // Import tardio: a chave e o caso vazio não abrem o serviço de banco (teste sem banco).
  const x = db ?? (await import("../../services/db.js")).prisma;
  const linhas = await x.$queryRawUnsafe<TitularVigente[]>(
    `SELECT id AS "assignmentId", client_id AS "clientId", user_id AS "userId" FROM gov_assignments
      WHERE client_id = ANY($1::text[]) AND role = 'TITULAR' AND ad_account_id IS NULL
        AND valid_from <= $2::timestamptz AND (valid_until IS NULL OR valid_until > $2::timestamptz)
      ORDER BY valid_from`,
    clientIds,
    em.toISOString(),
  );
  // O banco não deixa dois TITULARES sobrepostos; a ordem só fixa o mais novo se isso mudar.
  return new Map(linhas.map((l) => [l.clientId, l]));
}

/** Quem é (ou era) o titular do cliente em `em`; null = sem titular. */
export async function titularVigente(clientId: string, em: Date, db?: Leitor): Promise<TitularVigente | null> {
  return (await titularesVigentes([clientId], em, db)).get(clientId) ?? null;
}
