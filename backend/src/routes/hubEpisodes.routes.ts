/**
 * HUB.20: registro rápido de episódio e confirmação semanal.
 *   POST /api/hub/episodes          { clientId, categoria, quando?, hora?, descobertoEm?, comoDescobri, faixaValor?,
 *                                     corrigido, corrigidoEm?, texto?, link?, adAccountId?, tempoMs?, chaveEnvio? }
 *   GET  /api/hub/episodes/weekly   semana atual do usuário e a resposta dele
 *   POST /api/hub/episodes/weekly   { answer: "NADA" | "REGISTREI" }
 *
 * Chave HUB_BASELINE_ENABLED (desligada por padrão) e freio HUB_DISABLED: fora disso tudo responde 404 antes do
 * login (porta em app.ts). Papéis: OWNER, ADMIN, GESTOR (só nos clientes dele, com o módulo de tráfego) e
 * SUPER_ADMIN. CLIENT e COLLABORATOR não.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { flag } from "../config/flags.js";
import { requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { RESPOSTAS_SEMANAIS, normalizarEpisodio, type RespostaSemanal } from "../modules/hub/baseline/episodeLedger.js";
import { confirmarSemana, lerSemana, registrarEpisodio } from "../modules/hub/baseline/episodeLedger.store.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";

/**
 * A porta. app.ts a põe antes do login; o router repete, porque Router() não diferencia maiúsculas e um caminho
 * como /api/Hub/episodes passaria por fora da primeira.
 */
export function chaveDoHubEpisodios(_req: Request, res: Response, next: NextFunction): void {
  if (process.env.HUB_BASELINE_ENABLED === "1" && !flag("HUB_DISABLED")) return next();
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
}

const RECUSAS = {
  CLIENTE: { status: 404, code: "NOT_FOUND", error: "Cliente não encontrado." },
  CANCELADO: { status: 409, code: "CANCELADO", error: "Cliente cancelado: não dá para registrar episódio." },
  CHAVE_REPETIDA: { status: 409, code: "CHAVE_REPETIDA", error: "Este envio já foi usado em outro cliente." },
} as const;

async function registrar(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const corpo = (req.body ?? {}) as { clientId?: unknown };
  const clientId = typeof corpo.clientId === "string" ? corpo.clientId : "";
  if (!clientId || clientId.length > 64) { res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" }); return; }
  const cliente = await scopedClient(req, clientId);
  if (!cliente) { res.status(404).json({ error: "Cliente não encontrado.", code: "NOT_FOUND" }); return; }
  const v = normalizarEpisodio(corpo, new Date());
  if (!v.ok) { res.status(400).json({ error: v.error, code: v.code }); return; }
  const { adAccountId } = v.valor;
  if (adAccountId && !(await prisma.adsAccount.findFirst({ where: { clientId, adAccountId }, select: { clientId: true } }))) {
    res.status(400).json({ error: "Conta de anúncio não é deste cliente.", code: "INVALID_AD_ACCOUNT" });
    return;
  }
  const r = await registrarEpisodio(prisma, { organizationId: cliente.organizationId, clientId }, req.user!.id, v.valor);
  if (!r.ok) {
    const { status, ...json } = RECUSAS[r.code];
    res.status(status).json(json);
    return;
  }
  const e = r.episode;
  res.status(r.repetido ? 200 : 201).json({
    episode: {
      id: e.id, clientId: e.clientId, category: e.category, formCategory: e.formCategory, startedAt: e.startedAt,
      startedAtPrecision: e.startedAtPrecision, discoveredAt: e.discoveredAt, endedAt: e.endedAt, createdAt: e.createdAt,
    },
    repetido: r.repetido,
  });
}

/** A confirmação é do usuário na organização dele. */
function donoDaSemana(req: Request, res: Response): { organizationId: string; userId: string } | null {
  const organizationId = req.user?.organizationId;
  if (!organizationId) { res.status(401).json({ error: "Organização necessária", code: "UNAUTHORIZED" }); return null; }
  return { organizationId, userId: req.user!.id };
}

async function verSemana(req: Request, res: Response): Promise<void> {
  const dono = donoDaSemana(req, res);
  if (!dono) return;
  res.json(await lerSemana(prisma, dono, new Date()));
}

async function responderSemana(req: Request, res: Response): Promise<void> {
  const dono = donoDaSemana(req, res);
  if (!dono) return;
  const answer = (req.body ?? {}).answer as unknown;
  if (typeof answer !== "string" || !(RESPOSTAS_SEMANAIS as readonly string[]).includes(answer)) {
    res.status(400).json({ error: "Responda se houve algum problema não registrado.", code: "INVALID_ANSWER" });
    return;
  }
  res.json(await confirmarSemana(prisma, dono, answer as RespostaSemanal, new Date()));
}

const router = wrapAsyncRouter(Router());
const papeis = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);
router.post("/api/hub/episodes", chaveDoHubEpisodios, papeis, registrar);
router.get("/api/hub/episodes/weekly", chaveDoHubEpisodios, papeis, verSemana);
router.post("/api/hub/episodes/weekly", chaveDoHubEpisodios, papeis, responderSemana);

export const hubEpisodesRoutes = router;
