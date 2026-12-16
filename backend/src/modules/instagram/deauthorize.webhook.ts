/**
 * IG.6b-c: a Meta avisa que o cliente removeu o app (POST com signed_request em formulário).
 *
 * Confere o HMAC-SHA256 do payload com o segredo do app do Instagram (atual ou `_PREV`), acha as
 * contas por (meta_app_key, meta_user_id) e, numa transação por conta, marca o token do cliente
 * como inválido e cancela as linhas abertas da fila. Depois do commit pausa os fluxos e avisa o
 * OWNER (os dois atrás de IG_CONNECTION_PAUSE_ENABLED). channel_accounts.status não muda.
 *
 * Fechada por padrão: sem `meta_webhooks` em PUBLIC_INGEST_ENABLED o portão dá 401; sem
 * IG_DEAUTHORIZE_ENABLED=1 a rota inteira dá 404 antes de qualquer conferência; sem o segredo
 * atual a rota dá 401. user_id sem conta responde 200 e não grava nada.
 * Log: só contagens e ids de cliente. Nunca user_id, corpo ou segredo.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { META_APP_KEY_INSTAGRAM } from "./instagram.webhook.js";
import { cancelOpenInstagramOutboxForAccount } from "./instagram.send.js";
import { notifyOwnersDisconnect, pauseIgAutomationsForDisconnect } from "./igConnection.js";

export const DEAUTHORIZE_PATH = "/api/webhooks/meta/deauthorize";
export const MOTIVO_APP_REMOVIDO = "app removido pelo cliente";
/** Motivo gravado na linha da fila e no passo do motor. */
export const MOTIVO_FILA = "conta desconectada";

const B64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const USER_ID_RE = /^\d{1,30}$/;
const MAX_SIGNED_REQUEST = 8192;
export const MAX_FUTURE_SKEW_S = 5 * 60;
export const MAX_ISSUED_AT_AGE_S = 7 * 24 * 60 * 60;

export type ErroSignedRequest =
  | "sem_segredo"
  | "formato"
  | "assinatura"
  | "payload"
  | "algoritmo"
  | "issued_at"
  | "user_id";
export type SignedRequestLido = { ok: true; userId: string } | { ok: false; erro: ErroSignedRequest };

const b64url = (s: string) => Buffer.from(s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** Lê `<assinatura>.<payload>`; o primeiro segredo é o atual e precisa existir. Sem rede. */
export function lerSignedRequest(
  valor: unknown,
  segredos: Array<string | null | undefined>,
  agora: Date = new Date(),
): SignedRequestLido {
  const atual = segredos[0];
  if (typeof atual !== "string" || !atual.trim()) return { ok: false, erro: "sem_segredo" };
  const validos = segredos.filter((s): s is string => typeof s === "string" && s.trim().length > 0);

  if (typeof valor !== "string" || valor.length > MAX_SIGNED_REQUEST) return { ok: false, erro: "formato" };
  const partes = valor.split(".");
  if (partes.length !== 2 || !B64URL_RE.test(partes[0]) || !B64URL_RE.test(partes[1])) return { ok: false, erro: "formato" };
  const [sigTxt, payloadTxt] = partes;

  const sig = b64url(sigTxt);
  if (sig.length !== 32) return { ok: false, erro: "assinatura" };
  const confere = validos.some((s) => timingSafeEqual(createHmac("sha256", s).update(payloadTxt).digest(), sig));
  if (!confere) return { ok: false, erro: "assinatura" };

  let dados: unknown;
  try {
    dados = JSON.parse(b64url(payloadTxt).toString("utf8"));
  } catch {
    return { ok: false, erro: "payload" };
  }
  if (typeof dados !== "object" || dados === null || Array.isArray(dados)) return { ok: false, erro: "payload" };
  const d = dados as Record<string, unknown>;
  if (d.algorithm !== "HMAC-SHA256") return { ok: false, erro: "algoritmo" };
  const agoraSec = Math.floor(agora.getTime() / 1000);
  if (
    typeof d.issued_at !== "number" ||
    !Number.isFinite(d.issued_at) ||
    d.issued_at > agoraSec + MAX_FUTURE_SKEW_S ||
    d.issued_at < agoraSec - MAX_ISSUED_AT_AGE_S
  ) {
    return { ok: false, erro: "issued_at" };
  }
  const uid = typeof d.user_id === "string" ? d.user_id : Number.isSafeInteger(d.user_id) ? String(d.user_id) : "";
  if (!USER_ID_RE.test(uid)) return { ok: false, erro: "user_id" };
  return { ok: true, userId: uid };
}

export interface ContaDeauth {
  id: string;
  client_id: string;
}

export interface DeauthorizeDeps {
  enabled: () => boolean;
  getSecrets: () => Array<string | null | undefined>;
  findAccounts: (metaUserId: string) => Promise<ContaDeauth[]>;
  /** Token inválido e fila cancelada numa transação; devolve as linhas canceladas. */
  desconectar: (conta: ContaDeauth, agora: Date) => Promise<number>;
  pausar: (clientId: string, agora: Date) => Promise<number>;
  avisar: (clientId: string, pausados: number) => Promise<void>;
  log: Pick<typeof logger, "info" | "warn" | "error">;
  agora?: () => Date;
}

export function createDeauthorizeRouter(deps: DeauthorizeDeps): Router {
  const router = wrapAsyncRouter(Router());

  router.post(DEAUTHORIZE_PATH, async (req: Request, res: Response) => {
    if (!deps.enabled()) {
      res.sendStatus(404);
      return;
    }
    if (!req.is("application/x-www-form-urlencoded")) {
      res.status(415).json({ error: "Envie como formulário.", code: "UNSUPPORTED_MEDIA_TYPE" });
      return;
    }
    const agora = deps.agora?.() ?? new Date();
    const lido = lerSignedRequest(req.body?.signed_request, deps.getSecrets(), agora);
    if (!lido.ok) {
      deps.log.warn({ tipo: "meta_deauthorize_recusado", erro: lido.erro }, "Deauthorize da Meta recusado");
      const status =
        lido.erro === "sem_segredo" || lido.erro === "assinatura" || lido.erro === "issued_at" ? 401 : 400;
      res.status(status).json({ error: "Pedido recusado.", code: "INVALID_SIGNED_REQUEST" });
      return;
    }
    const conta = { contas: 0, linhas_canceladas: 0, fluxos_pausados: 0, clientes: [] as string[] };
    try {
      const contas = await deps.findAccounts(lido.userId);
      conta.contas = contas.length;
      for (const c of contas) {
        conta.linhas_canceladas += await deps.desconectar(c, agora);
        if (!conta.clientes.includes(c.client_id)) conta.clientes.push(c.client_id);
      }
      for (const clientId of conta.clientes) {
        const n = await deps.pausar(clientId, agora);
        conta.fluxos_pausados += n;
        await deps.avisar(clientId, n);
      }
    } catch (err) {
      const codigo = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : undefined;
      deps.log.error({ tipo: "meta_deauthorize_falha", ...conta, codigo }, "Deauthorize da Meta: falha ao gravar");
      res.status(500).json({ error: "Falha ao gravar. Tente de novo.", code: "STORE_FAILED" });
      return;
    }
    deps.log.info({ tipo: "meta_deauthorize", ...conta }, "Deauthorize da Meta recebido");
    res.status(200).json({ ok: true });
  });

  return router;
}

async function findAccounts(metaUserId: string): Promise<ContaDeauth[]> {
  return prisma.$queryRaw<ContaDeauth[]>`
    SELECT id, client_id FROM channel_accounts
    WHERE channel = 'instagram' AND meta_app_key = ${META_APP_KEY_INSTAGRAM} AND meta_user_id = ${metaUserId}
      AND status = 'active' AND scope = 'CLIENT' AND client_id IS NOT NULL
    ORDER BY id`;
}

async function desconectar(conta: ContaDeauth, agora: Date): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      UPDATE organic_stores SET token_is_valid = false, token_error = ${MOTIVO_APP_REMOVIDO}, token_checked_at = ${agora}
      WHERE client_id = ${conta.client_id}`;
    return cancelOpenInstagramOutboxForAccount(tx, conta.id, MOTIVO_FILA, agora);
  });
}

/** Deps reais: banco, variáveis de ambiente e o caminho da IG.6b-a. */
export function deauthorizeDeps(): DeauthorizeDeps {
  return {
    enabled: () => process.env.IG_DEAUTHORIZE_ENABLED === "1",
    getSecrets: () => [process.env.META_APP_SECRET_INSTAGRAM, process.env.META_APP_SECRET_INSTAGRAM_PREV],
    findAccounts,
    desconectar,
    pausar: (clientId, agora) => pauseIgAutomationsForDisconnect(prisma, { clientId, motivo: MOTIVO_APP_REMOVIDO, agora }),
    avisar: (clientId, n) => notifyOwnersDisconnect(clientId, n),
    log: logger,
  };
}
