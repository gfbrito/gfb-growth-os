/**
 * Funil de leads: validação e gravação das mudanças de etapa (docs/PLANO_FUNIL_LEADS_META.md §3).
 * O envio para a Meta fica em traffic.leadsMeta.ts; aqui só gravamos o lead + o histórico na
 * mesma transação (o histórico é também a fila de envio).
 *
 * Regras de transição (decididas aqui, cobertas por traffic.pipeline.test.ts):
 * - Qualquer etapa → qualquer outra (pular e voltar são permitidos).
 * - Mesma etapa e mesmos detalhes → nada é gravado (200, `changed: false`).
 * - Mesma etapa com detalhe diferente (valor da VENDA ou motivo/nota do DESQUALIFICADO) →
 *   "correção": atualiza o lead e grava no histórico (de = para), sem evento para a Meta e sem
 *   mexer em stageChangedAt (o tempo na etapa continua contando). Só no PATCH individual.
 * - Ao sair de DESQUALIFICADO, motivo e nota são limpos; ao sair de VENDA, valor e moeda são
 *   limpos (o histórico guarda o que era). Assim nada fica "velho" no lead.
 * - motivo/nota só com DESQUALIFICADO; valor só com VENDA (≥ 0, até 2 casas, até VALOR_MAX).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { isDisqualifyReason, isLeadStage, LEAD_STAGES } from "./traffic.stages.js";
import { planMetaEvent, kickLeadsMetaSender, holdPurchaseWithoutValue, MSG_SAIU_DA_VENDA, MSG_SUBSTITUIDO } from "./traffic.leadsMeta.js";
import type { DisqualifyReason, LeadStage, MetaEnvioStatus, MetaEventName } from "./traffic.types.js";
import { syncAdsLeadSaleTx, decideAdsLeadSale, changeFromLeadState } from "../crm/adsLeadLink.js";
import { logger } from "../../utils/logger.js";
import { isReleased, ownedWhere } from "./leadRouting.js";

export const NOTA_MAX = 300;
export const VALOR_MAX = 1_000_000_000; // R$ 1 bilhão: acima disso é erro de digitação
export const LOTE_MAX = 100;
const LEAD_ID_RE = /^\d{1,30}$/;

export interface EtapaPedido {
  etapa: LeadStage;
  motivo: DisqualifyReason | null;
  nota: string | null;
  /** undefined = não informado (mantém o valor atual numa correção); null = sem valor */
  valor: number | null | undefined;
}
export type Validacao<T> = { ok: true; value: T } | { ok: false; campo: string; error: string };

const bad = (campo: string, error: string): { ok: false; campo: string; error: string } => ({ ok: false, campo, error });
const vazio = (v: unknown) => v === undefined || v === null || v === "";

/** Converte o valor da venda; aceita número ou texto "1500", "1500.5", "1500,50". */
export function parseValor(v: unknown): Validacao<number | null> {
  if (vazio(v)) return { ok: true, value: null };
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d{1,13}([.,]\d{1,2})?$/.test(v.trim())) n = Number(v.trim().replace(",", "."));
  else return bad("valor", "Valor inválido: use um número maior ou igual a zero, com até 2 casas decimais.");
  if (!Number.isFinite(n) || n < 0) return bad("valor", "Valor inválido: use um número maior ou igual a zero.");
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return bad("valor", "Valor inválido: use no máximo 2 casas decimais.");
  if (n > VALOR_MAX) return bad("valor", "Valor muito alto. Confira o número digitado.");
  return { ok: true, value: Math.round(n * 100) / 100 };
}

/** Limpa a nota: tira caracteres de controle e espaços repetidos. */
export function limparNota(v: unknown): string | null | undefined {
  if (vazio(v)) return null;
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s || null;
}

/** Valida o corpo do PATCH (lote = false) ou do POST em lote (lote = true; sem valor). */
export function validarEtapa(body: unknown, opts: { lote: boolean }): Validacao<EtapaPedido> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("corpo", "Corpo inválido.");
  const b = body as Record<string, unknown>;
  if (!isLeadStage(b.etapa)) return bad("etapa", `Etapa inválida. Use: ${LEAD_STAGES.join(", ")}.`);
  const etapa = b.etapa;

  let motivo: DisqualifyReason | null = null;
  let nota: string | null = null;
  if (etapa === "DESQUALIFICADO") {
    if (vazio(b.motivo)) return bad("motivo", "Escolha o motivo da desqualificação.");
    if (!isDisqualifyReason(b.motivo)) return bad("motivo", "Motivo inválido.");
    motivo = b.motivo;
    const n = limparNota(b.nota);
    if (n === undefined) return bad("nota", "Nota inválida.");
    if (n && n.length > NOTA_MAX) return bad("nota", `A nota pode ter até ${NOTA_MAX} caracteres.`);
    if (motivo === "OUTRO" && !n) return bad("nota", "Descreva o motivo (obrigatório quando o motivo é \"Outro\").");
    nota = n;
  } else {
    if (!vazio(b.motivo)) return bad("motivo", "Motivo só vale para a etapa Desqualificado.");
    if (!vazio(b.nota)) return bad("nota", "Nota só vale para a etapa Desqualificado.");
  }

  let valor: number | null | undefined = undefined;
  if (opts.lote) {
    if (!vazio(b.valor)) return bad("valor", "Na mudança em lote não dá para informar valor. Abra o lead para informar o valor da venda.");
  } else if (b.valor !== undefined) {
    if (etapa !== "VENDA" && !vazio(b.valor)) return bad("valor", "Valor só vale para a etapa Venda.");
    if (etapa === "VENDA") {
      const p = parseValor(b.valor);
      if (!p.ok) return p;
      valor = p.value;
    }
  }
  return { ok: true, value: { etapa, motivo, nota, valor } };
}

/** Valida a lista de ids do lote (1..100, só números; duplicados removidos). */
export function validarIdsLote(v: unknown): Validacao<string[]> {
  if (!Array.isArray(v) || v.length === 0) return bad("ids", "Selecione pelo menos um lead.");
  if (v.length > LOTE_MAX) return bad("ids", `No máximo ${LOTE_MAX} leads por vez.`);
  const ids: string[] = [];
  for (const x of v) {
    const s = typeof x === "number" && Number.isSafeInteger(x) ? String(x) : x;
    if (typeof s !== "string" || !LEAD_ID_RE.test(s)) return bad("ids", "Lista de leads inválida.");
    if (!ids.includes(s)) ids.push(s);
  }
  return { ok: true, value: ids };
}

/** Estado de etapa gravado no lead. */
export interface LeadEtapaEstado {
  stage: string;
  disqualifyReason: string | null;
  disqualifyNote: string | null;
  saleValue: number | null;
  saleCurrency: string | null;
}

export interface PlanoMudanca {
  /** false = nada a gravar (mesma etapa e mesmos detalhes) */
  changed: boolean;
  /** true = mesma etapa, só corrige valor/motivo (sem evento para a Meta) */
  correcao: boolean;
  from: LeadStage;
  to: LeadStage;
  /** campos de AdsLead a gravar */
  lead: {
    stage: LeadStage;
    stageChangedAt?: Date;
    stageChangedBy?: string;
    disqualifyReason: string | null;
    disqualifyNote: string | null;
    saleValue: number | null;
    saleCurrency: string | null;
  };
  /** cópia para o histórico */
  evento: { reason: string | null; note: string | null; value: number | null; currency: string | null };
}

/**
 * Decide o que gravar. Pura: sem banco. `moeda` = moeda da conta de anúncios (fallback BRL).
 * Em lote não há correção: mesma etapa é sempre ignorada.
 */
export function planejarMudanca(atual: LeadEtapaEstado, pedido: EtapaPedido, ctx: { userId: string; moeda: string; agora: Date; lote?: boolean }): PlanoMudanca {
  const from: LeadStage = isLeadStage(atual.stage) ? atual.stage : "NOVO";
  const to = pedido.etapa;
  const mesma = from === to;

  let saleValue: number | null = null;
  let saleCurrency: string | null = null;
  if (to === "VENDA") {
    if (mesma && pedido.valor === undefined) {
      // já está em Venda e o valor não veio: mantém o que havia
      saleValue = atual.saleValue;
      saleCurrency = atual.saleCurrency;
    } else {
      saleValue = pedido.valor ?? null;
      saleCurrency = saleValue === null ? null : ctx.moeda;
    }
  }
  const disqualifyReason = to === "DESQUALIFICADO" ? pedido.motivo : null;
  const disqualifyNote = to === "DESQUALIFICADO" ? pedido.nota : null;

  let changed = !mesma;
  let correcao = false;
  if (mesma && !ctx.lote) {
    if (to === "VENDA" && pedido.valor !== undefined && pedido.valor !== atual.saleValue) correcao = true;
    if (to === "DESQUALIFICADO" && (disqualifyReason !== atual.disqualifyReason || (disqualifyNote ?? null) !== (atual.disqualifyNote ?? null))) correcao = true;
    changed = correcao;
  }

  const lead: PlanoMudanca["lead"] = { stage: to, disqualifyReason, disqualifyNote, saleValue, saleCurrency };
  if (changed && !correcao) {
    lead.stageChangedAt = ctx.agora;
    lead.stageChangedBy = ctx.userId;
  }
  return {
    changed,
    correcao,
    from,
    to,
    lead,
    evento: {
      reason: disqualifyReason,
      note: disqualifyNote,
      value: to === "VENDA" ? saleValue : null,
      currency: to === "VENDA" && saleValue !== null ? saleCurrency : null,
    },
  };
}

/** Quem pode mover leads: todo usuário que chegou à área de Tráfego do cliente (o acesso já foi conferido). */
export function podeMover(user: { id?: string } | null | undefined): boolean {
  return Boolean(user?.id);
}

// ---------------------------------------------------------------------------
// Gravação
// ---------------------------------------------------------------------------
export type ResultadoMudanca = "ATUALIZADO" | "SEM_MUDANCA" | "NAO_ENCONTRADO" | "CONFLITO";

const LEAD_ETAPA_SELECT = { stage: true, disqualifyReason: true, disqualifyNote: true, saleValue: true, saleCurrency: true, routingState: true } as const;

/**
 * Grava uma mudança de etapa de um lead (lead + histórico numa transação). Não confere o escopo
 * da conta: quem chama já conferiu. Não chama a Meta (veja kickLeadsMetaSender).
 * Concorrência: o update exige a etapa lida; se outra pessoa mudou antes → CONFLITO.
 */
export async function aplicarMudanca(
  clientId: string,
  leadId: string,
  pedido: EtapaPedido,
  ctx: { userId: string; userName: string | null; moeda: string; lote?: boolean }
): Promise<{ resultado: ResultadoMudanca; pendente: boolean }> {
  const r = await prisma.$transaction((tx) => aplicarMudancaTx(tx, clientId, leadId, pedido, { ...ctx, agora: new Date() }), TX_FUNIL);
  if (r.crmPendente) await sincronizarCrm(clientId, leadId); // nunca lança
  return { resultado: r.resultado, pendente: r.pendente };
}

/**
 * Corpo de aplicarMudanca dentro da transação de quem chama (4.4: passo "mover etapa" do motor).
 * Mesmas regras. Com `crmPendente`, quem chama roda sincronizarCrm depois do commit ou deixa para
 * reprocessarCrmPendentes (o lead fica marcado com crm_sync_pending_at).
 */
export async function aplicarMudancaTx(
  tx: Prisma.TransactionClient,
  clientId: string,
  leadId: string,
  pedido: EtapaPedido,
  ctx: { userId: string; userName: string | null; moeda: string; lote?: boolean; agora: Date }
): Promise<{ resultado: ResultadoMudanca; pendente: boolean; crmPendente: boolean }> {
  let crmPendente = false;
  const r = await (async () => {
    const l0 = await tx.adsLead.findUnique({ where: { clientId_id: { clientId, id: leadId } }, select: LEAD_ETAPA_SELECT });
    // FIX-lead-cliente: lead sem prova de dono não existe para este cliente (rota, lote e passo da automação)
    if (!l0 || !isReleased(l0.routingState)) return { resultado: "NAO_ENCONTRADO" as const, pendente: false };
    const { routingState: _rs, ...l } = l0;
    const agora = ctx.agora;
    const plano = planejarMudanca(
      { ...l, saleValue: l.saleValue === null ? null : Number(String(l.saleValue)) },
      pedido,
      { userId: ctx.userId, moeda: ctx.moeda, agora, lote: ctx.lote }
    );
    if (!plano.changed) return { resultado: "SEM_MUDANCA" as const, pendente: false };
    const upd = await tx.adsLead.updateMany({ where: { clientId, id: leadId, stage: l.stage }, data: plano.lead });
    if (upd.count !== 1) return { resultado: "CONFLITO" as const, pendente: false };
    const meta: { metaEvent: MetaEventName | null; metaStatus: MetaEnvioStatus; datasetId: string | null } = plano.correcao
      ? { metaEvent: null, metaStatus: "NAO_ENVIA", datasetId: null }
      : holdPurchaseWithoutValue(await planMetaEvent(tx as Prisma.TransactionClient, clientId, leadId, plano.to), plano.evento.value);
    // Compra que esperava o valor: a correção com valor a libera; sair de Venda ou uma venda nova a descarta.
    let liberada = false;
    const aguardando = { clientId, leadId, metaEvent: "Purchase", metaStatus: "AGUARDANDO_VALOR" } as const;
    if (plano.correcao && plano.to === "VENDA" && plano.evento.value !== null) {
      const w = await tx.adsLeadStageEvent.findFirst({ where: aguardando, orderBy: { createdAt: "desc" }, select: { id: true } });
      if (w) {
        await tx.adsLeadStageEvent.update({
          where: { id: w.id },
          data: { value: plano.evento.value, currency: plano.evento.currency, metaStatus: "PENDENTE", metaNextAt: agora, metaError: null },
        });
        liberada = true;
      }
    } else if (!plano.correcao && plano.from === "VENDA" && plano.to !== "VENDA") {
      await tx.adsLeadStageEvent.updateMany({ where: aguardando, data: { metaStatus: "IGNORADO", metaError: MSG_SAIU_DA_VENDA } });
    } else if (!plano.correcao && meta.metaEvent === "Purchase" && (meta.metaStatus === "PENDENTE" || meta.metaStatus === "AGUARDANDO_VALOR")) {
      await tx.adsLeadStageEvent.updateMany({ where: aguardando, data: { metaStatus: "IGNORADO", metaError: MSG_SUBSTITUIDO } });
    }
    await tx.adsLeadStageEvent.create({
      data: {
        clientId,
        leadId,
        fromStage: plano.from,
        toStage: plano.to,
        userId: ctx.userId,
        userName: ctx.userName ? ctx.userName.slice(0, 120) : null,
        createdAt: agora,
        metaEvent: meta.metaEvent,
        metaStatus: meta.metaStatus,
        metaNextAt: meta.metaStatus === "PENDENTE" ? agora : null,
        datasetId: meta.datasetId,
        reason: plano.evento.reason,
        note: plano.evento.note,
        value: plano.evento.value,
        currency: plano.evento.currency,
      },
    });
    // Venda do funil vira Order no CRM (SA-4), mas FORA desta transação: aqui só marca pendente.
    // A ligação roda logo depois do commit (sincronizarCrm) e, se falhar, é reprocessada em job leve.
    if (precisaSincronizarCrm({ from: plano.from, to: plano.to, correcao: plano.correcao, value: plano.evento.value })) {
      await tx.adsLead.updateMany({ where: { clientId, id: leadId }, data: { crmSyncPendingAt: agora } });
      crmPendente = true;
    }
    return { resultado: "ATUALIZADO" as const, pendente: meta.metaStatus === "PENDENTE" || liberada };
  })();
  return { ...r, crmPendente };
}

/** Timeout explícito da transação da etapa (o padrão do Prisma é 5 s). */
const TX_FUNIL = { timeout: 15_000, maxWait: 10_000 } as const;

/** Pura: a mudança precisa (re)ligar a venda ao CRM? */
export function precisaSincronizarCrm(ch: { from: string; to: string; correcao: boolean; value: number | null }): boolean {
  return decideAdsLeadSale(ch) !== "NONE";
}

/**
 * Liga a venda do lead ao CRM a partir do ESTADO ATUAL do lead (idempotente), em transação própria,
 * e limpa crm_sync_pending_at (só se ninguém remarcou nesse meio tempo). NUNCA lança: em falha,
 * registra e deixa o lead pendente para reprocessarCrmPendentes.
 */
export async function sincronizarCrm(clientId: string, leadId: string): Promise<boolean> {
  try {
    await prisma.$transaction(async (tx) => {
      const l = await tx.adsLead.findUnique({
        where: { clientId_id: { clientId, id: leadId } },
        select: { stage: true, saleValue: true, saleCurrency: true, crmSyncPendingAt: true },
      });
      if (!l || !l.crmSyncPendingAt) return;
      const ev = await tx.adsLeadStageEvent.findFirst({ where: { clientId, leadId }, orderBy: { createdAt: "desc" }, select: { id: true, metaStatus: true } });
      if (ev) {
        // FIX-lead-cliente: lead sem prova de dono não mexe no CRM e continua pendente (sai quando virar OWNED)
        const r = await syncAdsLeadSaleTx(
          tx as Prisma.TransactionClient,
          changeFromLeadState(
            { stage: l.stage, saleValue: l.saleValue === null ? null : Number(String(l.saleValue)), saleCurrency: l.saleCurrency },
            { clientId, adsLeadId: leadId, stageEventId: ev.id, metaStatus: ev.metaStatus }
          )
        );
        if (r === "retido") return;
      }
      await tx.adsLead.updateMany({ where: { clientId, id: leadId, crmSyncPendingAt: l.crmSyncPendingAt }, data: { crmSyncPendingAt: null } });
    }, TX_FUNIL);
    return true;
  } catch (e) {
    logger.warn({ clientId, leadId, err: e instanceof Error ? e.message.slice(0, 200) : "erro" }, "Funil: ligação com o CRM falhou; fica pendente para reprocessar");
    return false;
  }
}

/** Job leve (leadsTick): reprocessa leads pendentes há mais de 1 min. Nunca lança. */
export async function reprocessarCrmPendentes(limit = 20): Promise<number> {
  try {
    const rows = await prisma.adsLead.findMany({
      // FIX-lead-cliente: o retido fica pendente sem ocupar a vez dos outros
      where: { crmSyncPendingAt: { not: null, lt: new Date(Date.now() - 60_000) }, ...ownedWhere() },
      orderBy: { crmSyncPendingAt: "asc" },
      take: limit,
      select: { clientId: true, id: true },
    });
    let ok = 0;
    for (const r of rows) if (await sincronizarCrm(r.clientId, r.id)) ok++;
    return ok;
  } catch (e) {
    logger.warn({ err: e instanceof Error ? e.message.slice(0, 200) : "erro" }, "Funil: reprocesso do CRM falhou");
    return 0;
  }
}

/** Depois do commit: dispara o envio para a Meta sem segurar a resposta. Nunca lança. */
export function avisarEnvio(clientId: string): void {
  try {
    kickLeadsMetaSender(clientId);
  } catch (e) {
    logger.warn({ err: e instanceof Error ? e.message.slice(0, 200) : "erro" }, "[traffic] envio para a Meta não disparou");
  }
}
