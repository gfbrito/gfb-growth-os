/**
 * Aceite dos termos de uso: uma linha por (cliente, versão) em terms_acceptances.
 * SQL cru porque o cliente Prisma compartilhado ainda não conhece a tabela.
 */
import { randomUUID } from "node:crypto";
import { hashIpKeyed } from "../../utils/ipHash.js";

/** Igual à "Última atualização" de frontend/public/termos/index.html (um teste confere). */
export const TERMS_VERSION = "2026-12-17";

export interface TermsRow {
  accepted_at: Date;
}

/** Parte do cliente Prisma que o serviço usa (permite db falso nos testes). */
export interface TermsDb {
  $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<any>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<any>;
  $transaction<T>(fn: (tx: TermsDb) => Promise<T>): Promise<T>;
}

export async function termsStatus(db: TermsDb, clientId: string): Promise<{ versao: string; aceito: boolean; aceitoEm: Date | null }> {
  const rows: TermsRow[] = await db.$queryRaw`SELECT accepted_at FROM terms_acceptances WHERE client_id = ${clientId} AND terms_version = ${TERMS_VERSION} ORDER BY accepted_at ASC LIMIT 1`;
  return { versao: TERMS_VERSION, aceito: rows.length > 0, aceitoEm: rows[0]?.accepted_at ?? null };
}

export interface AcceptInput {
  clientId: string;
  userId: string;
  userRole: string;
  ip: string | null | undefined;
  versao: string;
}

/** Grava o aceite. Repetido (mesmo cliente e versão) devolve o que já existe. */
export async function acceptTerms(db: TermsDb, input: AcceptInput): Promise<{ versao: string; aceitoEm: Date }> {
  if (input.versao !== TERMS_VERSION) throw new Error("VERSAO_ANTIGA");
  const ipHash = hashIpKeyed(input.ip) ?? (hashIpKeyed("sem-ip") as string);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('terms:' || ${input.clientId}))::text`;
    const found: TermsRow[] = await tx.$queryRaw`SELECT accepted_at FROM terms_acceptances WHERE client_id = ${input.clientId} AND terms_version = ${TERMS_VERSION} ORDER BY accepted_at ASC LIMIT 1`;
    if (found.length > 0) return { versao: TERMS_VERSION, aceitoEm: found[0].accepted_at };
    const id = randomUUID();
    await tx.$executeRaw`INSERT INTO terms_acceptances (id, client_id, user_id, user_role, terms_version, ip_hash) VALUES (${id}, ${input.clientId}, ${input.userId}, ${input.userRole}::"UserRole", ${TERMS_VERSION}, ${ipHash})`;
    const row: TermsRow[] = await tx.$queryRaw`SELECT accepted_at FROM terms_acceptances WHERE id = ${id}`;
    return { versao: TERMS_VERSION, aceitoEm: row[0].accepted_at };
  });
}
