/**
 * 1.9/3 (plano 1.9c): item sem dono, retenção de 14 dias e contador da entrada do WhatsApp.
 * Tudo atrás de WHATSAPP_INBOUND_RETENTION_ENABLED=1; desligada, a limpeza diária não chama nada daqui
 * e GET /api/admin/whatsapp/entrada responde 404.
 *
 * - Sem dono: o webhook já grava o item 'ignorado' com scope UNKNOWN (conta não achada ou chip sem
 *   cliente) e o processador da 1.9/1 fecha como 'sem_dono' o item sem cliente. Aqui ele é contado e,
 *   como todo item fechado, sai depois de 14 dias. Só metadados: o corpo do evento é limpo pela regra da
 *   D90 (cleanupInboundBodies), chamada também pela limpeza diária, porque o ciclo pode estar parado.
 *   Essa limpeza vale para os eventos de todos os canais, inclusive do Instagram (mesma regra do ciclo).
 * - Retenção: apaga em lotes itens do WhatsApp 'feito' ou 'ignorado' criados há mais de 14 dias.
 *   Nunca sai: recebido, processando, falhou (pede atenção) e pedido de descadastro ainda não tratado
 *   (optout_candidate fora de 'feito', ou last_error 'adiado:optout'), que espera a 1.10b.
 * - Contador: por organização, o que entrou na janela, por estado, ignorados por motivo, adiados por
 *   tratamento, sem dono e falhas. Só números; nunca telefone, texto ou nome.
 *   1.10b-2: `descadastros` conta, pela hora em que aconteceu (updated_at na janela, inclusive itens do caminho
 *   antigo), o SAIR que fechou sem nada (pedido_antigo, chave da 1.10b-2 desligada), o SAIR velho descadastrado
 *   direto (atrasado), o SAIR sem SIM em 24 h descadastrado pelo varredor (sem_resposta) e o botão "Parar
 *   promoções" da Meta (botao_meta), o SAIR desfeito por ENTRAR antes do varredor (desistiu) e o SAIR que o
 *   varredor largou depois de 5 falhas (falha_final, item 'falhou'). A marca fica em last_error do item.
 *
 * Status de entrega (Entregue/Lida, Receipt): o plano põe na 1.8a ("Receipt da EvoGo e status da Meta
 * mudam a mensagem"), não na 1.9c. Não é feito aqui; 'adiado:status' segue fora de devolverAdiados.
 * SQL cru: o cliente Prisma gerado pode não ter as tabelas inbound_*.
 */
import type { Request, Response } from "express";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { orgScope } from "../../middlewares/orgScope.js";
import { cleanupInboundBodies, MOTIVO_IGNORADO_RE } from "../channels/inbound.cycle.js";

export const entradaRetencaoLigada = () => process.env.WHATSAPP_INBOUND_RETENTION_ENABLED === "1";

const DIA_MS = 24 * 3600_000;
/** Plano 1.9 (rodada redonda 1) e IG.2p: 14 dias, no mínimo a janela de reenvio do provedor. */
export const RETENCAO_DIAS = 14;
/** Itens por lote; INFERÊNCIA (igual à IG.2p). */
export const RETENCAO_LOTE = 1000;
/** Lotes por chamada (até 50 mil itens por dia); o resto fica para o dia seguinte. */
export const RETENCAO_MAX_LOTES = 50;

export interface RetencaoResultado {
  apagados: number;
  lotes: number;
  parouNoTeto: boolean;
  corposLimpos: number;
  eventosApagados: number;
}

export interface RetencaoOpcoes {
  agora?: Date;
  lote?: number;
  maxLotes?: number;
  db?: typeof prisma;
  /** Padrão: limpa o corpo dos eventos (D90) depois da purga. */
  limparCorpos?: boolean;
}

/** Só sai item criado antes deste instante (14 dias exatos ficam). */
export function corteRetencao(agora: Date): Date {
  return new Date(agora.getTime() - RETENCAO_DIAS * DIA_MS);
}

export async function purgarEntradaWhatsapp(o: RetencaoOpcoes = {}): Promise<RetencaoResultado> {
  const db = o.db ?? prisma;
  const lote = o.lote ?? RETENCAO_LOTE;
  const maxLotes = o.maxLotes ?? RETENCAO_MAX_LOTES;
  if (!Number.isInteger(lote) || lote < 1 || !Number.isInteger(maxLotes) || maxLotes < 1) {
    throw new Error("lote e maxLotes precisam ser inteiros positivos");
  }
  const agora = o.agora ?? new Date();
  const corte = corteRetencao(agora);
  const out: RetencaoResultado = { apagados: 0, lotes: 0, parouNoTeto: false, corposLimpos: 0, eventosApagados: 0 };

  while (!stopClaiming()) {
    if (out.lotes >= maxLotes) {
      out.parouNoTeto = true;
      break;
    }
    // MATERIALIZED: o LIMIT não é reexecutado por linha. SKIP LOCKED: o que o ciclo ou o devolverAdiados
    // está usando fica para o próximo dia.
    const n = await db.$executeRaw`
      WITH lote AS MATERIALIZED (
        SELECT id FROM inbound_items
        WHERE channel = 'whatsapp' AND state IN ('feito', 'ignorado') AND created_at < ${corte}
          AND NOT (optout_candidate AND state <> 'feito')
          AND last_error IS DISTINCT FROM 'adiado:optout'
        ORDER BY id LIMIT ${lote} FOR UPDATE SKIP LOCKED)
      DELETE FROM inbound_items WHERE id IN (SELECT id FROM lote)`;
    if (n === 0) break;
    out.lotes++;
    out.apagados += n;
    if (n < lote) break;
  }

  if (o.limparCorpos !== false && !stopClaiming()) {
    const c = await cleanupInboundBodies(agora, db);
    out.corposLimpos = c.corposLimpos;
    out.eventosApagados = c.eventosApagados;
  }
  if (out.lotes > 0 || out.corposLimpos > 0 || out.eventosApagados > 0) {
    logger.info({ ...out }, "Entrada WhatsApp: retenção de 14 dias");
  }
  return out;
}

// ---- Contador ----

export const ESTADOS = ["recebido", "processando", "feito", "ignorado", "falhou"] as const;
export const ADIADOS = ["echo", "status", "optout"] as const;
/** 1.10b-2: marcas optout:<x> contadas em `descadastros` (mestre_direto: FIX-cloud-sair, SAIR no mestre sem a V3.17). */
export const DESCADASTROS = ["pedido_antigo", "atrasado", "sem_resposta", "botao_meta", "desistiu", "falha_final", "direto", "mestre_direto"] as const;
export type Descadastros = Record<(typeof DESCADASTROS)[number], number>;
/** Janela do contador em horas: padrão 24, até os 14 dias da retenção. */
export const JANELA_PADRAO_H = 24;
export const JANELA_MAX_H = RETENCAO_DIAS * 24;

export interface ContadorEntrada {
  desde: string;
  ate: string;
  entraram: number;
  porEstado: Record<(typeof ESTADOS)[number], number>;
  feitos: number;
  /** Ignorados fora os adiados, por motivo (last_error; sem motivo gravado: sem_dono, mestre ou sem_motivo). */
  ignoradosPorMotivo: Record<string, number>;
  adiados: Record<(typeof ADIADOS)[number], number>;
  semDono: number;
  falharam: number;
  abertos: number;
  /** Só na visão global (SUPER_ADMIN): itens sem organização (conta não achada). */
  semOrganizacao?: number;
  /** 1.10b-2: desfechos de descadastro na janela (pela hora do desfecho). */
  descadastros: Descadastros;
}

type LinhaDescadastro = { last_error: string | null; n: bigint };

/** Soma as marcas optout:<x> conhecidas. Pura. */
export function montarDescadastros(linhas: LinhaDescadastro[]): Descadastros {
  const d: Descadastros = { pedido_antigo: 0, atrasado: 0, sem_resposta: 0, botao_meta: 0, desistiu: 0, falha_final: 0, direto: 0, mestre_direto: 0 };
  for (const l of linhas) {
    const x = /^optout:(\w+)$/.exec(l.last_error ?? "")?.[1];
    if (x && (DESCADASTROS as readonly string[]).includes(x)) d[x as (typeof DESCADASTROS)[number]] += Number(l.n);
  }
  return d;
}

type LinhaContador = { state: string; scope: string; last_error: string | null; sem_org: boolean; n: bigint };

/** Motivo do item ignorado; só o formato seguro do ciclo passa, o resto vira 'outro'. */
export function motivoIgnorado(scope: string, lastError: string | null): string {
  if (lastError) return MOTIVO_IGNORADO_RE.test(lastError) ? lastError : "outro";
  if (scope === "UNKNOWN") return "sem_dono";
  if (scope === "MASTER") return "mestre";
  return "sem_motivo";
}

/** Monta o contador a partir das linhas agrupadas. Pura. */
export function montarContador(linhas: LinhaContador[], desde: Date, ate: Date, global: boolean, descadastros: LinhaDescadastro[] = []): ContadorEntrada {
  const c: ContadorEntrada = {
    desde: desde.toISOString(),
    ate: ate.toISOString(),
    entraram: 0,
    porEstado: { recebido: 0, processando: 0, feito: 0, ignorado: 0, falhou: 0 },
    feitos: 0,
    ignoradosPorMotivo: {},
    adiados: { echo: 0, status: 0, optout: 0 },
    semDono: 0,
    falharam: 0,
    abertos: 0,
    ...(global ? { semOrganizacao: 0 } : {}),
    descadastros: montarDescadastros(descadastros),
  };
  for (const l of linhas) {
    const n = Number(l.n);
    c.entraram += n;
    if (global && l.sem_org) c.semOrganizacao! += n;
    if ((ESTADOS as readonly string[]).includes(l.state)) c.porEstado[l.state as (typeof ESTADOS)[number]] += n;
    if (l.state !== "ignorado") continue;
    const motivo = motivoIgnorado(l.scope, l.last_error);
    const adiado = /^adiado:(\w+)$/.exec(motivo)?.[1];
    if (adiado && (ADIADOS as readonly string[]).includes(adiado)) {
      c.adiados[adiado as (typeof ADIADOS)[number]] += n;
      continue;
    }
    c.ignoradosPorMotivo[motivo] = (c.ignoradosPorMotivo[motivo] ?? 0) + n;
    if (motivo === "sem_dono") c.semDono += n;
  }
  c.feitos = c.porEstado.feito;
  c.falharam = c.porEstado.falhou;
  c.abertos = c.porEstado.recebido + c.porEstado.processando;
  return c;
}

/**
 * Conta os itens do WhatsApp criados em [desde, ate). organizationId nulo = visão global (só SUPER_ADMIN).
 * Com organização, só itens dessa organização; item com cliente só se o cliente também é dela.
 */
export async function contarEntrada(
  db: Pick<typeof prisma, "$queryRaw">,
  o: { organizationId: string | null; desde: Date; ate: Date },
): Promise<ContadorEntrada> {
  const linhas = o.organizationId === null
    ? await db.$queryRaw<LinhaContador[]>`
        SELECT state, scope, last_error, (organization_id IS NULL) AS sem_org, count(*) AS n
        FROM inbound_items
        WHERE channel = 'whatsapp' AND created_at >= ${o.desde} AND created_at < ${o.ate}
          AND dedupe_key NOT LIKE 'legacy:%'
        GROUP BY 1, 2, 3, 4`
    : await db.$queryRaw<LinhaContador[]>`
        SELECT i.state, i.scope, i.last_error, false AS sem_org, count(*) AS n
        FROM inbound_items i
        WHERE i.channel = 'whatsapp' AND i.created_at >= ${o.desde} AND i.created_at < ${o.ate}
          AND i.dedupe_key NOT LIKE 'legacy:%'
          AND i.organization_id = ${o.organizationId}
          AND (i.client_id IS NULL OR EXISTS (
            SELECT 1 FROM clients c WHERE c.id = i.client_id AND c.organization_id = ${o.organizationId}))
        GROUP BY 1, 2, 3, 4`;
  const marcas = DESCADASTROS.map((x) => `optout:${x}`);
  const descadastros = o.organizationId === null
    ? await db.$queryRaw<LinhaDescadastro[]>`
        SELECT last_error, count(*) AS n FROM inbound_items
        WHERE channel = 'whatsapp' AND state IN ('feito', 'falhou') AND last_error = ANY(${marcas})
          AND updated_at >= ${o.desde} AND updated_at < ${o.ate}
        GROUP BY 1`
    : await db.$queryRaw<LinhaDescadastro[]>`
        SELECT i.last_error, count(*) AS n FROM inbound_items i
        WHERE i.channel = 'whatsapp' AND i.state IN ('feito', 'falhou') AND i.last_error = ANY(${marcas})
          AND i.updated_at >= ${o.desde} AND i.updated_at < ${o.ate}
          AND i.organization_id = ${o.organizationId}
          AND (i.client_id IS NULL OR EXISTS (
            SELECT 1 FROM clients c WHERE c.id = i.client_id AND c.organization_id = ${o.organizationId}))
        GROUP BY 1`;
  return montarContador(linhas, o.desde, o.ate, o.organizationId === null, descadastros);
}

/** `horas` da query: inteiro de 1 a 336; ausente = 24; inválido = null. */
export function lerJanelaHoras(v: unknown): number | null {
  if (v === undefined || v === "") return JANELA_PADRAO_H;
  if (typeof v !== "string" || !/^\d{1,3}$/.test(v)) return null;
  const h = Number(v);
  return h >= 1 && h <= JANELA_MAX_H ? h : null;
}

/**
 * GET /api/admin/whatsapp/entrada?horas=24 (OWNER na rota; SUPER_ADMIN vê tudo e os itens sem organização).
 * Usuário restrito a clientes: 403. Chave desligada: 404.
 */
export async function getEntradaContador(req: Request, res: Response): Promise<void> {
  if (!entradaRetencaoLigada()) {
    res.status(404).json({ error: "Não encontrado" });
    return;
  }
  const { organizationId, clientIds } = orgScope(req);
  if (clientIds || organizationId === "__none__") {
    res.status(403).json({ error: "Só o dono da agência vê o contador da entrada.", code: "FORBIDDEN" });
    return;
  }
  const horas = lerJanelaHoras(req.query.horas);
  if (horas === null) {
    res.status(400).json({ error: `horas precisa ser um número inteiro de 1 a ${JANELA_MAX_H}.` });
    return;
  }
  const ate = new Date();
  const desde = new Date(ate.getTime() - horas * 3600_000);
  const contador = await contarEntrada(prisma, { organizationId: organizationId ?? null, desde, ate });
  res.json({ horas, retencaoDias: RETENCAO_DIAS, ...contador });
}
