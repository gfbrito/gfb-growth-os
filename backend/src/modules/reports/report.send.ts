/**
 * Envio do relatório mensal ao cliente (WhatsApp pela EvoGo e/ou e-mail pelo SMTP da organização,
 * os mesmos canais do aviso de lead em app_settings leadNotify.*).
 *
 * Mensagem curta: cliente, mês, 4-6 números do resumo com variação vs mês anterior, 1-2 destaques e o
 * link público.
 *
 * Link: como só guardamos o hash do token, não dá para reaproveitar um link existente. Cada envio cria
 * um link próprio (origem "envio") com o MÊS FIXO do relatório enviado e validade de 90 dias. Assim a
 * mensagem de outubro continua mostrando outubro mesmo depois de novembro fechar, cada envio tem a
 * própria contagem de visualizações (dá para ver se o cliente abriu) e revogar um não afeta os outros.
 * Se nenhum destino recebeu, o link criado é revogado.
 *
 * Agendado: tarefa "monthly-reports" do ops monitor (a cada 5 min). No dia/hora configurados (BRT), ou
 * depois disso no mesmo mês se o servidor estava fora, envia o relatório do MÊS ANTERIOR uma vez:
 * ultimo_envio_mes é reservado com um UPDATE condicional antes de enviar (duas réplicas não duplicam).
 * REPORTS_SEND_DISABLED=1 desliga; em NODE_ENV=test nunca roda.
 */
import { prisma } from "../../services/prisma.js";
import { flag } from "../../config/flags.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { HeldError, getMailer, loadOrgChannels, mailFrom, sendEvoGoText, smtpReady, waPace, whatsappReady } from "../notifications/leadNotify.js";
import { addMonitorTask } from "../ops/monitor.js";
import { alertOps } from "../ops/alertOps.js";
import { pushReportReady } from "../push/push.events.js";
import { brtDay } from "../dashboard/dashboard.metrics.js";
import { buildReportData } from "./report.builder.js";
import { configFromRow } from "./report.config.js";
import { createReportLink, ENVIO_LINK_DIAS, prevMonth } from "./report.links.js";
import type { Builder } from "./report.service.js";
import type { Insight, Metric, ReportConfig, ReportData } from "./report.types.js";

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
export const MAX_METRICAS_MSG = 6;
export const MAX_DESTAQUES_MSG = 2;

const nf = (min: number, max: number) => new Intl.NumberFormat("pt-BR", { minimumFractionDigits: min, maximumFractionDigits: max });
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function formatValue(m: Pick<Metric, "valor" | "formato">): string {
  const v = m.valor;
  if (v === null || !Number.isFinite(v)) return "sem dado";
  switch (m.formato) {
    case "moeda":
      return brl.format(v).replace(/ /g, " ");
    case "pct":
      return `${nf(0, 1).format(v)}%`;
    case "decimal":
      return nf(0, 2).format(v);
    default:
      return nf(0, 0).format(v);
  }
}

/** "↑ 12% vs outubro" | "↓ 1,5 p.p. vs outubro" | null (sem base de comparação). */
export function formatDelta(m: Pick<Metric, "valor" | "anterior" | "formato">, mesAnteriorNome: string): string | null {
  if (m.valor === null || m.anterior === null || !Number.isFinite(m.valor) || !Number.isFinite(m.anterior)) return null;
  if (m.formato === "pct") {
    const pp = m.valor - m.anterior;
    if (Math.abs(pp) < 0.05) return `estável vs ${mesAnteriorNome}`;
    return `${pp > 0 ? "↑" : "↓"} ${nf(0, 1).format(Math.abs(pp))} p.p. vs ${mesAnteriorNome}`;
  }
  if (m.anterior === 0) return null;
  const pct = ((m.valor - m.anterior) / Math.abs(m.anterior)) * 100;
  if (Math.abs(pct) < 0.5) return `estável vs ${mesAnteriorNome}`;
  return `${pct > 0 ? "↑" : "↓"} ${nf(0, Math.abs(pct) < 10 ? 1 : 0).format(Math.abs(pct))}% vs ${mesAnteriorNome}`;
}

export function monthName(mes: string): string {
  return MESES[Number(mes.slice(5, 7)) - 1] ?? mes;
}

/** Até 6 números com valor; os que têm comparação primeiro, mantendo a ordem do resumo. */
export function pickMetrics(ms: Metric[]): Metric[] {
  const com = ms.filter((m) => m.valor !== null);
  const comparaveis = com.filter((m) => m.anterior !== null);
  const resto = com.filter((m) => m.anterior === null);
  const escolhidas = new Set([...comparaveis, ...resto].slice(0, MAX_METRICAS_MSG));
  return com.filter((m) => escolhidas.has(m));
}

/** 1-2 destaques: positivos primeiro, depois neutros, depois negativos. */
export function pickInsights(is: Insight[]): Insight[] {
  const rank = { positivo: 0, neutro: 1, negativo: 2 } as const;
  return [...is].sort((a, b) => rank[a.tipo] - rank[b.tipo]).slice(0, MAX_DESTAQUES_MSG);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function buildReportMessage(d: ReportData, url: string | null): { assunto: string; texto: string; html: string } {
  const rotulo = d.rotulo_mes || `${monthName(d.mes)} de ${d.mes.slice(0, 4)}`;
  const anterior = monthName(prevMonth(d.mes));
  const metricas = pickMetrics(d.resumo?.metricas ?? []);
  const destaques = pickInsights(d.resumo?.destaques ?? []);
  const assunto = `Relatório de ${rotulo} · ${d.cliente.nome}`;

  const linhas = metricas.map((m) => {
    const delta = formatDelta(m, anterior);
    return `• ${m.rotulo}: ${formatValue(m)}${delta ? ` (${delta})` : ""}`;
  });
  const partes = [`*${assunto}*`, ""];
  partes.push(linhas.length ? "Principais números do mês:" : "O relatório do mês está pronto.");
  if (linhas.length) partes.push(...linhas);
  if (destaques.length) partes.push("", "Destaques:", ...destaques.map((i) => `• ${i.texto}`));
  if (url) partes.push("", `Relatório completo: ${url}`);
  const texto = partes.join("\n").slice(0, 3500);

  const lis = metricas
    .map((m) => {
      const delta = formatDelta(m, anterior);
      return `<li><strong>${esc(m.rotulo)}:</strong> ${esc(formatValue(m))}${delta ? ` <span style="color:#666">(${esc(delta)})</span>` : ""}</li>`;
    })
    .join("");
  const html = [
    `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:560px">`,
    `<h2 style="font-size:18px;margin:0 0 12px">${esc(assunto)}</h2>`,
    lis ? `<p style="margin:0 0 4px">Principais números do mês:</p><ul style="margin:0 0 12px;padding-left:18px">${lis}</ul>` : `<p>O relatório do mês está pronto.</p>`,
    destaques.length ? `<p style="margin:0 0 4px">Destaques:</p><ul style="margin:0 0 12px;padding-left:18px">${destaques.map((i) => `<li>${esc(i.texto)}</li>`).join("")}</ul>` : "",
    url ? `<p><a href="${esc(url)}" style="display:inline-block;background:#111;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Ver relatório completo</a></p>` : "",
    `</div>`,
  ].join("");
  return { assunto, texto, html };
}

// ---------------------------------------------------------------------------
// Agendamento
// ---------------------------------------------------------------------------

/**
 * Mês a enviar agora, ou null. Envia o mês anterior quando o dia/hora (BRT) do mês corrente já
 * chegou e esse mês ainda não foi enviado.
 */
export function scheduledMonthDue(now: Date, envio: ReportConfig["envio"]): string | null {
  if (!envio.ativo || !envio.canais.length) return null;
  const b = brtDay(now);
  const hour = new Date(now.getTime() - 3 * 3600_000).getUTCHours();
  if (b.day < envio.dia || (b.day === envio.dia && hour < envio.hora)) return null;
  const alvo = prevMonth(b.month);
  if (envio.ultimo_envio_mes && envio.ultimo_envio_mes >= alvo) return null;
  return alvo;
}

// ---------------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------------

export interface SendResult {
  enviados: string[];
  erros: string[];
}

export interface SendDeps {
  build?: Builder;
  sendWhatsapp?: (orgId: string, number: string, text: string) => Promise<void>;
  sendEmail?: (orgId: string, to: string, msg: { assunto: string; texto: string; html: string }) => Promise<void>;
}

export interface InstagramAutomationStats {
  directsEnviados: number;
  taxaResposta: number | null;
  contatosColetados: number;
  leadsLigados: number;
}

/** Contagens agregadas, limitadas ao cliente e ao mês solicitado; nenhuma coluna pessoal é lida. */
export async function instagramAutomationStats(clientId: string, mes: string): Promise<InstagramAutomationStats | null> {
  // O mês do relatório é BRT (UTC−3); limites inclusivos/exclusivos convertidos para UTC.
  const inicio = new Date(`${mes}-01T03:00:00.000Z`);
  const proxMes = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + 1, 1));
  const fim = new Date(proxMes.getTime() + 3 * 60 * 60 * 1000);
  const [enviados, entradas, contatos, leads, respondedores, destinatarios] = await Promise.all([
    prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM instagram_outbox
      WHERE client_id = ${clientId} AND source_type = 'AUTOMATION' AND comment_id IS NULL
        AND status = 'SENT' AND sent_at >= ${inicio} AND sent_at < ${fim}`,
    prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM inbound_items
      WHERE client_id = ${clientId} AND channel = 'instagram' AND kind = 'message'
        AND state = 'feito' AND COALESCE(provider_at, created_at) >= ${inicio} AND COALESCE(provider_at, created_at) < ${fim}`,
    prisma.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT c.id)::int AS n FROM channel_contacts c
      WHERE c.client_id = ${clientId} AND c.channel = 'instagram' AND EXISTS (
        SELECT 1 FROM inbound_items i WHERE i.client_id = ${clientId} AND i.channel = 'instagram'
          AND i.kind = 'message' AND i.state = 'feito' AND i.channel_account_id = c.channel_account_id
          AND i.sender_external_id = c.external_id AND COALESCE(i.provider_at, i.created_at) >= ${inicio}
          AND COALESCE(i.provider_at, i.created_at) < ${fim})`,
    prisma.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT c.lead_ref)::int AS n FROM channel_contacts c
      WHERE c.client_id = ${clientId} AND c.channel = 'instagram' AND c.lead_ref IS NOT NULL AND EXISTS (
        SELECT 1 FROM automation_runs r WHERE r.client_id = ${clientId} AND r.channel_contact_id = c.id
          AND r.mode = 'real' AND r.created_at >= ${inicio} AND r.created_at < ${fim})`,
    prisma.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT c.id)::int AS n FROM channel_contacts c
      WHERE c.client_id = ${clientId} AND c.channel = 'instagram' AND EXISTS (
        SELECT 1 FROM inbound_items i WHERE i.client_id = ${clientId} AND i.channel = 'instagram' AND i.kind = 'message'
          AND i.state = 'feito' AND i.channel_account_id = c.channel_account_id AND i.sender_external_id = c.external_id
          AND COALESCE(i.provider_at, i.created_at) >= ${inicio} AND COALESCE(i.provider_at, i.created_at) < ${fim}
          AND EXISTS (SELECT 1 FROM instagram_outbox sent WHERE sent.client_id = ${clientId}
            AND sent.channel_contact_id = c.id AND sent.source_type = 'AUTOMATION' AND sent.comment_id IS NULL
            AND sent.status = 'SENT' AND sent.sent_at >= ${inicio} AND sent.sent_at < ${fim}
            AND COALESCE(i.provider_at, i.created_at) > sent.sent_at))
        AND EXISTS (SELECT 1 FROM instagram_outbox o WHERE o.client_id = ${clientId}
          AND o.channel_contact_id = c.id AND o.source_type = 'AUTOMATION' AND o.comment_id IS NULL
          AND o.status = 'SENT' AND o.sent_at >= ${inicio} AND o.sent_at < ${fim})`,
    prisma.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT o.channel_contact_id)::int AS n FROM instagram_outbox o
      WHERE o.client_id = ${clientId} AND o.source_type = 'AUTOMATION' AND o.comment_id IS NULL
        AND o.status = 'SENT' AND o.sent_at >= ${inicio} AND o.sent_at < ${fim}`,
  ]);
  const directsEnviados = enviados[0]?.n ?? 0;
  const baseResposta = destinatarios[0]?.n ?? 0;
  const stats = { directsEnviados, taxaResposta: baseResposta ? ((respondedores[0]?.n ?? 0) / baseResposta) * 100 : null, contatosColetados: contatos[0]?.n ?? 0, leadsLigados: leads[0]?.n ?? 0 };
  return stats.directsEnviados === 0 && stats.taxaResposta === null && stats.contatosColetados === 0 && stats.leadsLigados === 0 ? null : stats;
}

export function withInstagramAutomationBlock(message: { assunto: string; texto: string; html: string }, stats: InstagramAutomationStats) {
  const linhas = ["", "Automação de Instagram:", `• Directs enviados: ${stats.directsEnviados}`, `• Taxa de resposta: ${stats.taxaResposta === null ? "sem dado" : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(stats.taxaResposta)}%`}`, `• Contatos coletados: ${stats.contatosColetados} (contatos únicos com mensagem recebida no período)`, `• Leads ligados: ${stats.leadsLigados}`, "Directs exclui respostas privadas a comentário; a taxa conta respostas após o envio."].join("\n");
  const html = `<h3>Automação de Instagram</h3><ul><li>Directs enviados: ${stats.directsEnviados}</li><li>Taxa de resposta: ${stats.taxaResposta === null ? "sem dado" : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(stats.taxaResposta)}%`}</li><li>Contatos coletados: ${stats.contatosColetados} (contatos únicos com mensagem recebida no período)</li><li>Leads ligados: ${stats.leadsLigados}</li></ul><p>Directs considera envios de automação sem resposta privada a comentário. A taxa conta contatos que responderam depois do envio.</p>`;
  return { ...message, texto: `${message.texto}${linhas}`, html: message.html.replace("</div>", `${html}</div>`) };
}

async function defaultChannels(orgId: string) {
  const ch = await loadOrgChannels(orgId);
  return ch;
}

export async function sendReport(
  clientId: string,
  mes: string,
  opts: { origem: "manual" | "agendado"; userId?: string | null },
  deps: SendDeps = {},
): Promise<SendResult> {
  const enviados: string[] = [];
  const erros: string[] = [];
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { id: true, organizationId: true, name: true, tradeName: true } });
  if (!client) return { enviados, erros: ["Cliente não encontrado."] };
  const cfg = configFromRow(await prisma.clientReportConfig.findUnique({ where: { clientId } }));
  const e = cfg.envio;
  const querWa = e.canais.includes("whatsapp") && e.whatsapp.length > 0;
  const querEmail = e.canais.includes("email") && e.emails.length > 0;
  if (!querWa && !querEmail) return { enviados, erros: ["Nenhum destinatário configurado (escolha canais e destinos em Configurações do relatório)."] };

  const testMode = process.env.NODE_ENV === "test" && !deps.sendEmail && !deps.sendWhatsapp;
  let ch: Awaited<ReturnType<typeof defaultChannels>> | null = null;
  if (!deps.sendEmail || !deps.sendWhatsapp) ch = testMode ? null : await defaultChannels(client.organizationId);
  if (querWa && !deps.sendWhatsapp && ch && !whatsappReady(ch.whatsapp)) erros.push("WhatsApp (EvoGo) não configurado em Avisos de leads.");
  if (querEmail && !deps.sendEmail && ch && !smtpReady(ch.smtp)) erros.push("E-mail (SMTP) não configurado em Avisos de leads.");
  const waOk = querWa && (!!deps.sendWhatsapp || (!!ch && whatsappReady(ch.whatsapp)));
  const mailOk = querEmail && (!!deps.sendEmail || (!!ch && smtpReady(ch.smtp)));
  if (!waOk && !mailOk) return { enviados, erros };

  let data: ReportData;
  try {
    data = await (deps.build ?? buildReportData)(clientId, mes);
  } catch (err) {
    logger.error({ clientId, mes, err: (err as Error)?.message }, "Relatório: falha ao montar para envio");
    return { enviados, erros: [...erros, "Não foi possível montar o relatório deste mês."] };
  }

  const link = await createReportLink({ clientId, mes, expiraDias: ENVIO_LINK_DIAS, origem: "envio", createdBy: opts.userId ?? null });
  let msg = buildReportMessage(data, link.url);
  if (flag("REPORT_IG_BLOCK_ENABLED")) {
    try { const stats = await instagramAutomationStats(clientId, mes); if (stats) msg = withInstagramAutomationBlock(msg, stats); }
    catch (err) { logger.error({ clientId, mes, err: (err as Error)?.message }, "Relatório: falha ao montar números de automação do Instagram"); }
  }

  if (waOk) {
    for (const n of e.whatsapp) {
      try {
        if (deps.sendWhatsapp) await deps.sendWhatsapp(client.organizationId, n, msg.texto);
        else if (!testMode && ch) {
          await waPace();
          await sendEvoGoText("report", ch.whatsapp, n, msg.texto, { clientId });
        }
        enviados.push(`whatsapp:${n}`);
      } catch (err) {
        if (err instanceof HeldError) erros.push(`WhatsApp ${n}: segurado pelo freio`);
        else erros.push(`WhatsApp ${n}: ${String((err as Error)?.message ?? err).slice(0, 200)}`);
      }
    }
  }
  if (mailOk) {
    for (const to of e.emails) {
      try {
        if (deps.sendEmail) await deps.sendEmail(client.organizationId, to, msg);
        else if (!testMode && ch) await getMailer(ch.smtp).sendMail({ from: mailFrom(ch.smtp), to, subject: msg.assunto, text: msg.texto, html: msg.html });
        enviados.push(`email:${to}`);
      } catch (err) {
        erros.push(`E-mail ${to}: ${String((err as Error)?.message ?? err).slice(0, 200)}`);
      }
    }
  }

  // Chegou a algum destino: avisa os usuários do cliente no app (relatorio_disponivel, 1x por mês)
  if (enviados.length) pushReportReady(clientId, mes);
  if (!enviados.length) {
    await prisma.clientReportLink.update({ where: { id: link.row.id }, data: { revokedAt: new Date() } }).catch(() => undefined);
  }
  logger.info({ clientId, mes, origem: opts.origem, enviados: enviados.length, erros: erros.length }, "Relatório mensal enviado");
  return { enviados, erros };
}

// ---------------------------------------------------------------------------
// Tarefa do monitor
// ---------------------------------------------------------------------------

let running = false;

export async function runMonthlyReports(now: Date = new Date(), deps: SendDeps = {}): Promise<void> {
  if (running || process.env.REPORTS_SEND_DISABLED === "1" || process.env.NODE_ENV === "test") return;
  running = true;
  try {
    const rows = await prisma.clientReportConfig.findMany({
      where: { client: { isActive: true } },
      select: { clientId: true, secoesVisiveis: true, layout: true, envio: true, ultimoEnvioMes: true, client: { select: { name: true, tradeName: true } } },
    });
    for (const r of rows) {
      const cfg = configFromRow(r);
      const alvo = scheduledMonthDue(now, cfg.envio);
      if (!alvo) continue;
      // Desligando: o mês não reservado sai no próximo contêiner
      if (stopClaiming()) {
        logger.info({ clientId: r.clientId, mes: alvo }, "Desligando: relatório mensal parou de pegar envio novo");
        break;
      }
      // Reserva o mês antes de enviar: só uma réplica/tick passa daqui
      const claim = await prisma.clientReportConfig.updateMany({
        where: { clientId: r.clientId, OR: [{ ultimoEnvioMes: null }, { ultimoEnvioMes: { lt: alvo } }] },
        data: { ultimoEnvioMes: alvo },
      });
      if (claim.count !== 1) continue;
      try {
        const res = await sendReport(r.clientId, alvo, { origem: "agendado" }, deps);
        if (!res.enviados.length) {
          const nome = r.client.tradeName || r.client.name;
          void alertOps(`monthly-report:${r.clientId}:${alvo}`, `Relatório de ${alvo} de ${nome} não foi enviado: ${res.erros.join("; ").slice(0, 300)}`);
        }
      } catch (err) {
        logger.error({ clientId: r.clientId, mes: alvo, err: (err as Error)?.message }, "Relatório mensal: falha no envio agendado");
      }
    }
  } finally {
    running = false;
  }
}

let registered = false;
/** Registra a tarefa no ops monitor (chamado no boot, antes de startOpsMonitor). */
export function registerMonthlyReportsTask(): void {
  if (registered || process.env.NODE_ENV === "test") return;
  registered = true;
  addMonitorTask({ name: "monthly-reports", run: (now) => runMonthlyReports(now) });
}
