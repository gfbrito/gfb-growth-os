/**
 * HUB.20: livro de episódios e confirmação semanal no Postgres. Parte pura em episodeLedger.ts.
 *
 * Toda consulta do livro filtra organização E cliente. Quem chama a partir de uma rota confere antes o acesso do
 * usuário ao cliente (middlewares/orgScope.ts).
 */
import { Prisma, type HubEpisodeLedger, type PrismaClient } from "@prisma/client";
import { CLASSES_RETRO, semanaSP, type EpisodeInput, type LedgerCategory, type RespostaSemanal } from "./episodeLedger.js";

type Tx = Prisma.TransactionClient;

export interface EpisodeScope {
  organizationId: string;
  clientId: string;
}

/** Folga entre as janelas de duas fontes (14.1: ±24 h). */
const FOLGA_MS = 24 * 3_600_000;

function escopo({ organizationId, clientId }: EpisodeScope): EpisodeScope {
  // O Prisma ignora filtro `undefined`: sem esta recusa a consulta sairia sem isolamento.
  if (!organizationId || !clientId) throw new Error("hub: escopo sem organização ou cliente");
  return { organizationId, clientId };
}

const objeto = (v: Prisma.JsonValue): Prisma.JsonObject => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

/**
 * Casa o episódio relatado pelo gestor com o retro do mesmo cliente (14.1): classe compatível, mesma conta quando os
 * dois dizem a conta e janelas sobrepostas com folga de 24 h. Um candidato só: mesmo matchGroupId nas duas linhas e o
 * começo do retro (dado da plataforma) vence a memória do gestor, que fica guardada na evidência. Mais de um: fica
 * para revisão. A HUB.21 pode chamar de novo depois de gravar o retro: episódio já casado não muda.
 */
export async function casarComRetro(tx: Tx, scope: EpisodeScope, episodeId: string): Promise<HubEpisodeLedger | null> {
  const s = escopo(scope);
  const ep = await tx.hubEpisodeLedger.findFirst({ where: { id: episodeId, source: "GESTOR", ...s } });
  if (!ep || ep.matchGroupId) return ep;
  const classes = CLASSES_RETRO[ep.category as LedgerCategory];
  const base = ep.startedAt ?? ep.discoveredAt;
  if (!classes || !base) return ep;

  const inicio = base.getTime();
  let fim = Math.max(inicio, (ep.endedAt ?? ep.discoveredAt ?? base).getTime());
  if (ep.startedAtPrecision === "DIA") fim = Math.max(fim, inicio + FOLGA_MS); // o dia inteiro
  const candidatos = await tx.hubEpisodeLedger.findMany({
    where: {
      ...s,
      source: "RETRO",
      category: { in: classes },
      startedAt: { not: null, lte: new Date(fim + FOLGA_MS) },
      AND: [
        ...(ep.adAccountId ? [{ OR: [{ adAccountId: ep.adAccountId }, { adAccountId: null }] }] : []),
        {
          OR: [
            { endedAt: { gte: new Date(inicio - FOLGA_MS) } },
            { endedAt: null, startedAt: { gte: new Date(inicio - FOLGA_MS) } },
          ],
        },
      ],
    },
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
  });
  // O que começou depois de o gestor dizer que já tinha corrigido é outro episódio.
  const validos = candidatos.filter((c) => !ep.endedAt || c.startedAt! <= ep.endedAt);
  if (!validos.length) return ep;

  if (validos.length > 1) {
    return tx.hubEpisodeLedger.update({
      where: { id: ep.id },
      data: { evidence: { ...objeto(ep.evidence), casamento: { ambiguo: validos.map((c) => c.id) } } },
    });
  }
  const [retro] = validos;
  const grupo = retro.matchGroupId ?? retro.id;
  if (!retro.matchGroupId) await tx.hubEpisodeLedger.update({ where: { id: retro.id }, data: { matchGroupId: grupo } });
  return tx.hubEpisodeLedger.update({
    where: { id: ep.id },
    data: {
      matchGroupId: grupo,
      startedAt: retro.startedAt,
      startedAtPrecision: "HORA",
      evidence: {
        ...objeto(ep.evidence),
        casamento: { retroId: retro.id, comecoInformado: ep.startedAt?.toISOString() ?? null, precisaoInformada: ep.startedAtPrecision },
      },
    },
  });
}

export type Registro =
  | { ok: true; episode: HubEpisodeLedger; repetido: boolean }
  | { ok: false; code: "CLIENTE" | "CANCELADO" | "CHAVE_REPETIDA" };

async function repetido(db: PrismaClient, scope: EpisodeScope, userId: string, requestKey: string): Promise<Registro | null> {
  const antes = await db.hubEpisodeLedger.findFirst({ where: { organizationId: scope.organizationId, reportedBy: userId, requestKey } });
  if (!antes) return null;
  return antes.clientId === scope.clientId ? { ok: true, episode: antes, repetido: true } : { ok: false, code: "CHAVE_REPETIDA" };
}

/** Registro do gestor: fonte, confiança e fase são fixas aqui; gravidade e valores em reais ficam vazios. */
export async function registrarEpisodio(db: PrismaClient, scope: EpisodeScope, userId: string, input: EpisodeInput): Promise<Registro> {
  const s = escopo(scope);
  if (!userId) throw new Error("hub: registro sem autor");
  if (input.requestKey) {
    const antes = await repetido(db, s, userId, input.requestKey);
    if (antes) return antes;
  }
  const { evidence, ...campos } = input;
  try {
    return await db.$transaction(async (tx): Promise<Registro> => {
      // Cliente primeiro, como no resto do repositório: espera o desligamento (FOR UPDATE) e não grava depois dele.
      const cliente = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM clients WHERE id = ${s.clientId} AND organization_id = ${s.organizationId} FOR KEY SHARE`;
      if (!cliente.length) return { ok: false, code: "CLIENTE" };
      if (cliente[0].status === "CANCELADO") return { ok: false, code: "CANCELADO" };
      const criado = await tx.hubEpisodeLedger.create({
        data: {
          ...campos,
          evidence,
          ...s,
          source: "GESTOR",
          confidence: "MEDIA",
          phase: "H0",
          reportedBy: userId,
        },
      });
      return { ok: true, episode: (await casarComRetro(tx, s, criado.id)) ?? criado, repetido: false };
    });
  } catch (e) {
    // Dois toques ao mesmo tempo: o índice único segura o segundo.
    if (input.requestKey && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const antes = await repetido(db, s, userId, input.requestKey);
      if (antes) return antes;
    }
    throw e;
  }
}

export async function listarEpisodios(db: PrismaClient | Tx, scope: EpisodeScope) {
  return db.hubEpisodeLedger.findMany({ where: escopo(scope), orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

// ---------------------------------------------------------------- confirmação semanal

export interface WeeklyScope {
  organizationId: string;
  userId: string;
}

function semana({ organizationId, userId }: WeeklyScope, agora: Date) {
  if (!organizationId || !userId) throw new Error("hub: escopo sem organização ou usuário");
  return { organizationId, userId, weekStart: new Date(`${semanaSP(agora)}T00:00:00.000Z`) };
}

export async function lerSemana(db: PrismaClient, scope: WeeklyScope, agora: Date) {
  const chave = semana(scope, agora);
  const linha = await db.hubEpisodeWeekly.findFirst({ where: chave });
  return { weekStart: chave.weekStart, answer: (linha?.answer ?? null) as RespostaSemanal | null, at: linha?.at ?? null };
}

/**
 * Um toque por semana (a de São Paulo, calculada no servidor). NADA pode virar REGISTREI; o contrário não: quem já
 * registrou não volta a "nada". Repetir a mesma resposta não muda a hora.
 */
export async function confirmarSemana(db: PrismaClient, scope: WeeklyScope, answer: RespostaSemanal, agora: Date) {
  const chave = semana(scope, agora);
  await db.hubEpisodeWeekly.createMany({ data: [{ ...chave, answer, at: agora }], skipDuplicates: true });
  if (answer === "REGISTREI") {
    await db.hubEpisodeWeekly.updateMany({ where: { ...chave, answer: "NADA" }, data: { answer, at: agora } });
  }
  return lerSemana(db, scope, agora);
}
