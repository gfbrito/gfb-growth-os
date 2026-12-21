/**
 * 1C.3: código de uso único da conexão do WhatsApp oficial (Embedded Signup), atrás de WHATSAPP_CONNECTION_START_ENABLED.
 *
 * - start: a agência (OWNER, ADMIN ou SUPER_ADMIN; D13 provisória) gera um código aleatório de 256 bits para um cliente.
 *   O texto vai uma vez ao navegador; o banco guarda só o SHA-256 (whatsapp_connection_codes.code_hash). Vale 10 min.
 * - complete: consome o código num UPDATE ... WHERE used_at IS NULL RETURNING (dois pedidos juntos: um passa). O cliente
 *   vem da linha do código, nunca do cookie nem do corpo. Só quem gerou consome. Depois confere o debug_token
 *   (app, validade, granular_scopes com a WABA) e que o phone_number_id é da WABA e não é de outro cliente.
 * - Auditoria em governance_events (kind 'aprovacao', target 'whatsapp_conexao:<clientId>'), sem o código nem o token.
 * A troca do código da Meta fica na porta (conexaoMeta.porta.ts); a gravação da conta é da 1C.1.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { TrocaMeta } from "./conexaoMeta.porta.js";

export const conexaoLigada = (): boolean => process.env.WHATSAPP_CONNECTION_START_ENABLED === "1";

export const CODIGO_VALIDADE_MIN = 10;
/** base64url de 32 bytes, sem preenchimento. */
const FORMATO_CODIGO = /^[A-Za-z0-9_-]{43}$/;
/** ids da Meta (WABA e phone_number_id) são só dígitos. */
const FORMATO_ID_META = /^\d{1,32}$/;
/** Permissões que a conexão precisa, cada uma com a WABA em target_ids. */
export const ESCOPOS_EXIGIDOS = ["whatsapp_business_management", "whatsapp_business_messaging"] as const;

export function gerarCodigo(): { codigo: string; hash: string } {
  const codigo = randomBytes(32).toString("base64url");
  return { codigo, hash: hashCodigo(codigo) };
}

/** SHA-256 em hex. Sem sal nem segredo: o código tem 256 bits aleatórios, não dá para adivinhar pelo hash. */
export function hashCodigo(codigo: string): string {
  return createHash("sha256").update(codigo, "utf8").digest("hex");
}

export function lerCodigo(v: unknown): string | null {
  return typeof v === "string" && FORMATO_CODIGO.test(v) ? v : null;
}

export function lerIdMeta(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : "";
  return FORMATO_ID_META.test(s) ? s : null;
}

export function lerCodigoMeta(v: unknown): string | null {
  return typeof v === "string" && v.length >= 1 && v.length <= 2048 && !/\s/.test(v) ? v : null;
}

/** D13 provisória: só a agência com papel irrestrito gera e conclui (GESTOR, CLIENT e COLLABORATOR não). */
export function podeConectar(user: { role?: string; access?: unknown } | undefined | null): boolean {
  if (!user) return false;
  if (user.access !== null && user.access !== undefined) return false;
  return user.role === "OWNER" || user.role === "ADMIN" || user.role === "SUPER_ADMIN";
}

export type RecusaAutorizacao = "TOKEN_INVALIDO" | "APP_DIFERENTE" | "ESCOPO_SEM_WABA";

/** Confere o debug_token contra a WABA que o navegador disse: token válido, do nosso app e com a WABA nos dois escopos. */
export function conferirAutorizacao(troca: TrocaMeta, appId: string, wabaId: string): RecusaAutorizacao | null {
  if (!troca.debug.isValid || !troca.accessToken) return "TOKEN_INVALIDO";
  if (!appId || troca.debug.appId !== appId) return "APP_DIFERENTE";
  for (const escopo of ESCOPOS_EXIGIDOS) {
    const item = troca.debug.granularScopes.find((g) => g.scope === escopo);
    if (!item || !item.targetIds.includes(wabaId)) return "ESCOPO_SEM_WABA";
  }
  return null;
}

type Sql = Pick<PrismaClient, "$queryRaw" | "$executeRaw"> | Prisma.TransactionClient;
type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw" | "$transaction">;

const alvo = (clientId: string) => `whatsapp_conexao:${clientId}`;

export interface Auditoria {
  organizationId: string;
  clientId: string;
  userId: string;
  etapa: "codigo_gerado" | "conexao_conferida" | "conexao_recusada";
  codigoId?: string;
  motivo?: string;
  wabaId?: string;
  phoneNumberId?: string;
}

const MOTIVOS: Record<Auditoria["etapa"], string> = {
  codigo_gerado: "Código de conexão do WhatsApp gerado",
  conexao_conferida: "Conexão do WhatsApp conferida com o código de uso único",
  conexao_recusada: "Conexão do WhatsApp recusada",
};

/** Uma linha em governance_events; só ids e o motivo curto, nunca o código nem o token. */
export async function auditar(db: Sql, a: Auditoria): Promise<void> {
  const after = JSON.stringify({
    etapa: a.etapa,
    ...(a.codigoId ? { codigoId: a.codigoId } : {}),
    ...(a.motivo ? { motivo: a.motivo } : {}),
    ...(a.wabaId ? { wabaId: a.wabaId } : {}),
    ...(a.phoneNumberId ? { phoneNumberId: a.phoneNumberId } : {}),
  });
  await db.$executeRaw`
    INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, after, motivo)
    VALUES (${a.organizationId}, ${a.clientId}, ${a.userId}, 'aprovacao', ${alvo(a.clientId)}, ${after}::jsonb, ${MOTIVOS[a.etapa]})`;
}

/** Grava o hash e a auditoria na mesma transação; a validade é pela hora do banco. Devolve o texto uma vez. */
export async function criarCodigo(
  db: Db,
  p: { organizationId: string; clientId: string; userId: string },
): Promise<{ codigo: string; id: string; expiraEm: Date }> {
  const { codigo, hash } = gerarCodigo();
  const id = `wcc_${randomBytes(12).toString("hex")}`;
  const linha = await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ expires_at: Date }>>`
      INSERT INTO whatsapp_connection_codes (id, organization_id, client_id, code_hash, created_by_user_id, created_at, expires_at)
      VALUES (${id}, ${p.organizationId}, ${p.clientId}, ${hash}, ${p.userId}, now(), now() + make_interval(mins => ${CODIGO_VALIDADE_MIN}::int))
      RETURNING expires_at`;
    await auditar(tx, { ...p, etapa: "codigo_gerado", codigoId: id });
    return rows[0];
  });
  return { codigo, id, expiraEm: linha.expires_at };
}

export type RecusaCodigo = "INVALIDO" | "OUTRA_ORGANIZACAO" | "OUTRO_USUARIO" | "USADO" | "VENCIDO" | "OUTRO_CLIENTE";

export type Consumo =
  | { ok: true; id: string; organizationId: string; clientId: string }
  | { ok: false; recusa: RecusaCodigo; codigo?: { id: string; organizationId: string; clientId: string } };

/**
 * Consome o código de uma vez. O WHERE leva tudo o que liga o código (quem gerou, organização, cliente esperado,
 * validade e uso): pedido que não casa não queima o código de ninguém. Se nada foi consumido, lê a linha só para
 * dizer o motivo (a resposta da rota junta INVALIDO, OUTRA_ORGANIZACAO e OUTRO_USUARIO num 404 só).
 */
export async function consumirCodigo(
  db: Sql,
  p: { hash: string; userId: string; organizationId: string | null; clientIdEsperado: string | null },
): Promise<Consumo> {
  const rows = await db.$queryRaw<Array<{ id: string; organization_id: string; client_id: string }>>`
    UPDATE whatsapp_connection_codes
       SET used_at = now(), used_by_user_id = ${p.userId}
     WHERE code_hash = ${p.hash}
       AND used_at IS NULL
       AND expires_at > now()
       AND created_by_user_id = ${p.userId}
       AND (${p.organizationId}::text IS NULL OR organization_id = ${p.organizationId})
       AND (${p.clientIdEsperado}::text IS NULL OR client_id = ${p.clientIdEsperado})
     RETURNING id, organization_id, client_id`;
  if (rows[0]) return { ok: true, id: rows[0].id, organizationId: rows[0].organization_id, clientId: rows[0].client_id };

  const achado = await db.$queryRaw<Array<{
    id: string; organization_id: string; client_id: string; created_by_user_id: string; usado: boolean; vigente: boolean;
  }>>`
    SELECT id, organization_id, client_id, created_by_user_id, used_at IS NOT NULL AS usado, expires_at > now() AS vigente
      FROM whatsapp_connection_codes WHERE code_hash = ${p.hash}`;
  const c = achado[0];
  if (!c) return { ok: false, recusa: "INVALIDO" };
  const codigo = { id: c.id, organizationId: c.organization_id, clientId: c.client_id };
  if (p.organizationId !== null && c.organization_id !== p.organizationId) return { ok: false, recusa: "OUTRA_ORGANIZACAO", codigo };
  if (c.created_by_user_id !== p.userId) return { ok: false, recusa: "OUTRO_USUARIO", codigo };
  if (c.usado) return { ok: false, recusa: "USADO", codigo };
  if (!c.vigente) return { ok: false, recusa: "VENCIDO", codigo };
  if (p.clientIdEsperado !== null && c.client_id !== p.clientIdEsperado) return { ok: false, recusa: "OUTRO_CLIENTE", codigo };
  // Corrida: outro pedido consumiu entre o UPDATE e esta leitura não acontece (o UPDATE espera a trava da linha);
  // sobra só o caso de o relógio virar a validade no meio. Trata como vencido.
  return { ok: false, recusa: "VENCIDO", codigo };
}

/** O phone_number_id já está ativo em conta de outro cliente (de qualquer organização)? */
export async function numeroDeOutroCliente(db: Sql, phoneNumberId: string, clientId: string): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM channel_accounts
     WHERE channel = 'whatsapp' AND external_id = ${phoneNumberId} AND status = 'active'
       AND client_id IS DISTINCT FROM ${clientId}
     LIMIT 1`;
  return rows.length > 0;
}
