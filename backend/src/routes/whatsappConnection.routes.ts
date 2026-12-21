/**
 * 1C.3: código de uso único da conexão do WhatsApp oficial.
 *   POST /api/whatsapp/connection/start     { clientId }                                        201 { codigo, expiraEm, validadeMin }
 *   POST /api/whatsapp/connection/complete  { codigo, codigoMeta, wabaId, phoneNumberId, clientId? }  200 { ok, clientId, wabaId, phoneNumberId }
 *
 * Chave WHATSAPP_CONNECTION_START_ENABLED (desligada por padrão): desligada, as duas respondem 404 antes de qualquer
 * checagem (porta em app.ts). Papéis: OWNER, ADMIN e SUPER_ADMIN (D13 provisória); o resto 403. O cliente da conclusão
 * sai da linha do código; `clientId` no corpo só serve para recusar código de outro cliente (409), nunca para escolher.
 * Limites em memória do processo (middlewares/rateLimit.ts), nessa ordem: por usuário, por organização e por IP.
 * O código e o token da Meta nunca vão para resposta de erro, log ou banco (só o hash do código).
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import { requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import {
  CODIGO_VALIDADE_MIN, auditar, conferirAutorizacao, consumirCodigo, criarCodigo, hashCodigo, lerCodigo, lerCodigoMeta,
  lerIdMeta, numeroDeOutroCliente, podeConectar, type RecusaAutorizacao, type RecusaCodigo,
} from "../modules/whatsapp/connectionStart.js";
import { MetaNaoConfigurada, portaMeta, type TrocaMeta } from "../modules/whatsapp/conexaoMeta.porta.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";

const ID_MAX = 64;
const JANELA_MS = 10 * 60_000;

export interface LimitesConexao {
  startPorUsuario: number;
  startPorOrganizacao: number;
  startPorIp: number;
  completePorUsuario: number;
  completePorOrganizacao: number;
  completePorIp: number;
}

/** Por janela de 10 min. Gerar é raro (um por conexão); concluir tem folga para repetir depois de um erro da Meta. */
export const LIMITES_PADRAO: LimitesConexao = {
  startPorUsuario: 10,
  startPorOrganizacao: 30,
  startPorIp: 60,
  completePorUsuario: 20,
  completePorOrganizacao: 40,
  completePorIp: 60,
};

const MSG_LIMITE = "Muitas tentativas de conexão. Espere alguns minutos e tente de novo.";

function limitadores(prefixo: string, porUsuario: number, porOrg: number, porIp: number): RequestHandler[] {
  const org = (req: Request) => (req.user?.organizationId ? `org:${req.user.organizationId}` : `sem-org:${req.user?.id ?? ""}`);
  // Ordem usuário, organização, IP: cada balde soma antes de recusar, então o pedido recusado pelo balde do usuário não
  // chega aos de fora. Um admin sozinho repetindo não gasta a cota da organização nem a do escritório.
  return [
    rateLimit({ windowMs: JANELA_MS, max: porUsuario, key: (req) => `${prefixo}:user:${req.user?.id ?? ""}`, code: "RATE_LIMIT", message: MSG_LIMITE }),
    rateLimit({ windowMs: JANELA_MS, max: porOrg, key: (req) => `${prefixo}:${org(req)}`, code: "RATE_LIMIT", message: MSG_LIMITE }),
    rateLimit({ windowMs: JANELA_MS, max: porIp, key: (req) => `${prefixo}:ip:${req.ip ?? "?"}`, code: "RATE_LIMIT", message: MSG_LIMITE }),
  ];
}

/** Papel antes do limite: quem não pode conectar não gasta a cota da organização. */
const exigirPapel: RequestHandler = (req, res, next) => {
  if (!requireOrganization(req, res)) return;
  if (!podeConectar(req.user)) {
    res.status(403).json({ error: "Só a agência conecta o WhatsApp do cliente.", code: "FORBIDDEN_ROLE" });
    return;
  }
  next();
};

const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const RESPOSTA_RECUSA: Record<RecusaCodigo, { status: number; code: string; error: string }> = {
  INVALIDO: { status: 404, code: "CODIGO_INVALIDO", error: "Código de conexão inválido. Comece a conexão de novo." },
  OUTRA_ORGANIZACAO: { status: 404, code: "CODIGO_INVALIDO", error: "Código de conexão inválido. Comece a conexão de novo." },
  OUTRO_USUARIO: { status: 404, code: "CODIGO_INVALIDO", error: "Código de conexão inválido. Comece a conexão de novo." },
  USADO: { status: 409, code: "CODIGO_USADO", error: "Este código de conexão já foi usado. Comece a conexão de novo." },
  VENCIDO: { status: 410, code: "CODIGO_VENCIDO", error: `O código de conexão vale ${CODIGO_VALIDADE_MIN} minutos e venceu. Comece a conexão de novo.` },
  OUTRO_CLIENTE: { status: 409, code: "CODIGO_OUTRO_CLIENTE", error: "Este código de conexão é de outro cliente." },
};

const RESPOSTA_AUTORIZACAO: Record<RecusaAutorizacao, { code: string; error: string }> = {
  TOKEN_INVALIDO: { code: "TOKEN_INVALIDO", error: "A autorização da Meta não é válida. Comece a conexão de novo." },
  APP_DIFERENTE: { code: "APP_DIFERENTE", error: "A autorização veio de outro aplicativo da Meta. Comece a conexão de novo." },
  ESCOPO_SEM_WABA: { code: "AUTORIZACAO_SEM_WABA", error: "A autorização da Meta não cobre esta conta do WhatsApp. Comece a conexão de novo." },
};

export function startHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    res.setHeader("Cache-Control", "no-store");
    const clientId = texto((req.body as { clientId?: unknown } | undefined)?.clientId);
    if (!clientId || clientId.length > ID_MAX) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    const cli = await scopedClient(req, clientId);
    if (!cli) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    if (cli.status === "CANCELADO") {
      res.status(409).json({ error: "Cliente cancelado: não conecta número.", code: "CLIENTE_CANCELADO" });
      return;
    }
    const r = await criarCodigo(prisma, { organizationId: cli.organizationId, clientId: cli.id, userId: req.user!.id });
    req.log.info({ clientId: cli.id, codigoId: r.id }, "1C.3 código de conexão gerado");
    res.status(201).json({ codigo: r.codigo, expiraEm: r.expiraEm.toISOString(), validadeMin: CODIGO_VALIDADE_MIN });
  };
}

export function completeHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    res.setHeader("Cache-Control", "no-store");
    const corpo = (req.body ?? {}) as Record<string, unknown>;
    const codigo = lerCodigo(corpo.codigo);
    const codigoMeta = lerCodigoMeta(corpo.codigoMeta);
    const wabaId = lerIdMeta(corpo.wabaId);
    const phoneNumberId = lerIdMeta(corpo.phoneNumberId);
    const esperadoBruto = corpo.clientId === undefined || corpo.clientId === null ? "" : texto(corpo.clientId);
    if (!codigo) { res.status(400).json({ error: "Código de conexão inválido. Comece a conexão de novo.", code: "CODIGO_INVALIDO" }); return; }
    if (!codigoMeta || !wabaId || !phoneNumberId || esperadoBruto.length > ID_MAX) {
      res.status(400).json({ error: "A Meta não devolveu os dados da conexão. Tente de novo.", code: "DADOS_INVALIDOS" });
      return;
    }
    const user = req.user!;
    const organizationId = user.role === "SUPER_ADMIN" && !user.organizationId ? null : (user.organizationId ?? null);

    const consumo = await consumirCodigo(prisma, {
      hash: hashCodigo(codigo), userId: user.id, organizationId, clientIdEsperado: esperadoBruto || null,
    });
    if (!consumo.ok) {
      // Tentativa com código que existe vira trilha do cliente dono do código; código desconhecido só vai ao log.
      if (consumo.codigo) {
        await auditar(prisma, {
          organizationId: consumo.codigo.organizationId, clientId: consumo.codigo.clientId, userId: user.id,
          etapa: "conexao_recusada", codigoId: consumo.codigo.id, motivo: `codigo_${consumo.recusa.toLowerCase()}`,
        });
      }
      req.log.warn({ recusa: consumo.recusa, codigoId: consumo.codigo?.id }, "1C.3 código de conexão recusado");
      const r = RESPOSTA_RECUSA[consumo.recusa];
      res.status(r.status).json({ error: r.error, code: r.code });
      return;
    }

    const base = { organizationId: consumo.organizationId, clientId: consumo.clientId, userId: user.id, codigoId: consumo.id, wabaId, phoneNumberId };
    const recusar = async (status: number, code: string, error: string, motivo: string) => {
      await auditar(prisma, { ...base, etapa: "conexao_recusada", motivo });
      req.log.warn({ clientId: consumo.clientId, codigoId: consumo.id, motivo }, "1C.3 conexão recusada");
      res.status(status).json({ error, code });
    };

    // O código já foi gasto: daqui em diante, qualquer recusa pede começar de novo.
    const cli = await scopedClient(req, consumo.clientId);
    if (!cli) return recusar(404, "NOT_FOUND", "Cliente não encontrado", "cliente_fora_do_escopo");
    if (cli.status === "CANCELADO") return recusar(409, "CLIENTE_CANCELADO", "Cliente cancelado: não conecta número.", "cliente_cancelado");

    const porta = portaMeta();
    let troca: TrocaMeta;
    try {
      troca = await porta.trocarCodigo(codigoMeta);
    } catch (e) {
      if (e instanceof MetaNaoConfigurada) {
        return recusar(503, "META_NAO_CONFIGURADA", "A conexão com a Meta ainda não está pronta.", "meta_nao_configurada");
      }
      return recusar(502, "META_RECUSOU", "A Meta recusou a autorização. Comece a conexão de novo.", "meta_recusou_codigo");
    }
    const recusaAut = conferirAutorizacao(troca, porta.appId, wabaId);
    if (recusaAut) {
      const r = RESPOSTA_AUTORIZACAO[recusaAut];
      return recusar(403, r.code, r.error, recusaAut.toLowerCase());
    }
    let numeros: string[];
    try {
      numeros = await porta.numerosDaWaba(troca.accessToken, wabaId);
    } catch (e) {
      if (e instanceof MetaNaoConfigurada) {
        return recusar(503, "META_NAO_CONFIGURADA", "A conexão com a Meta ainda não está pronta.", "meta_nao_configurada");
      }
      return recusar(502, "META_RECUSOU", "A Meta não devolveu os números da conta. Comece a conexão de novo.", "meta_recusou_numeros");
    }
    if (!numeros.includes(phoneNumberId)) {
      return recusar(403, "NUMERO_FORA_DA_WABA", "Este número não é da conta do WhatsApp autorizada.", "numero_fora_da_waba");
    }
    if (await numeroDeOutroCliente(prisma, phoneNumberId, consumo.clientId)) {
      return recusar(409, "NUMERO_DE_OUTRO_CLIENTE", "Este número já está conectado a outro cliente.", "numero_de_outro_cliente");
    }

    await auditar(prisma, { ...base, etapa: "conexao_conferida" });
    req.log.info({ clientId: consumo.clientId, codigoId: consumo.id }, "1C.3 conexão conferida");
    // A gravação da conta (channel_accounts, whatsapp_cloud_accounts com o token cifrado) é da 1C.1.
    res.json({ ok: true, clientId: consumo.clientId, wabaId, phoneNumberId });
  };
}

export function whatsappConnectionRouter(limites: LimitesConexao = LIMITES_PADRAO): Router {
  const router = wrapAsyncRouter(Router({ caseSensitive: true }));
  router.post(
    "/api/whatsapp/connection/start",
    exigirPapel,
    ...limitadores("wconn-start", limites.startPorUsuario, limites.startPorOrganizacao, limites.startPorIp),
    startHandler(),
  );
  router.post(
    "/api/whatsapp/connection/complete",
    exigirPapel,
    ...limitadores("wconn-complete", limites.completePorUsuario, limites.completePorOrganizacao, limites.completePorIp),
    completeHandler(),
  );
  return router;
}

export const whatsappConnectionRoutes = whatsappConnectionRouter();
