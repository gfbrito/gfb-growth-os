import { clientWhere, requireOrganization, scopedClient } from "../../middlewares/orgScope.js";
import { taskOrgFilter } from "../tasks/taskOrg.js";
import { instanceScope } from "../whatsapp/instanceScope.js";
import { Request, Response } from "express";
import { prisma, isClientActive } from "../../services/db.js";
import { isScopedUser } from "../../middlewares/access.js";
import { brtDay, computePace, daysInMonth, healthOf, brtMonthRangeIso, resolveReportMonth, dateRangeFilter } from "./dashboard.metrics.js";
import { getReportNoteText } from "./reports.notes.js";
import { getClientRevenue, getRevenueByClient, REVENUE_STATUS } from "./dashboard.revenue.js";
import { atribuicaoLeituraLigada, titularesVigentes } from "../governance/titular.js";

/** Escapa texto vindo do banco (nomes/e-mails de compradores) antes de montar HTML. */
function escapeHtml(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Campo de CSV: neutraliza fórmula (=,+,-,@) e aspas. */
function csvField(v: unknown): string {
  let t = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return `"${t.replace(/"/g, '""')}"`;
}

/** Percentual seguro (meta zerada → 0, sem divisão por zero / NaN). */
function safePct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

/**
 * Agency Owner / Gestor Macro Dashboard
 * Foco: Prioridade, Saúde das Contas, Tarefas ClickUp e Alertas
 */
export async function getAgencyDashboard(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const user = req.user as any;
  const organizationId: string | undefined = user?.organizationId;

  const [organization, dbClients, instances] = await Promise.all([
    organizationId
      ? prisma.organization.findUnique({ where: { id: organizationId } })
      : prisma.organization.findFirst({ orderBy: { createdAt: "asc" } }),
    prisma.client.findMany({ where: clientWhere(req), orderBy: { name: "asc" } }),
    prisma.whatsAppInstance.findMany({ where: await instanceScope(req), select: { status: true, warmingScore: true, banRiskScore: true } }),
  ]);
  // Tarefa interna da agência (sem cliente): mesma regra da tela de tarefas
  const ids = dbClients.map((c) => c.id);
  const orgTasks = organizationId ? await taskOrgFilter(organizationId, ids) : { OR: [{ clientId: { in: ids } }, { clientId: null }] };
  const taskGroups = await prisma.task.groupBy({
    by: ["clientId", "status", "priority"],
    where: { deletedAt: null, AND: [orgTasks] },
    _count: { _all: true },
  });

  // GT.11: com GOV_ASSIGNMENT_READ_ENABLED=1 o gestor é o titular vigente (sem titular = não atribuído)
  const titulares = atribuicaoLeituraLigada() ? await titularesVigentes(ids, new Date()) : null;
  const gestorDe = (c: (typeof dbClients)[number]): string | null =>
    titulares ? (titulares.get(c.id)?.userId ?? null) : c.assignedGestorId;
  const gestorIds = [...new Set(dbClients.map(gestorDe).filter((id): id is string => !!id))];
  const gestores = gestorIds.length
    ? await prisma.user.findMany({ where: { id: { in: gestorIds } }, select: { id: true, name: true } })
    : [];
  const gestorName = new Map(gestores.map((u) => [u.id, u.name]));

  // Tarefas pendentes por cliente
  const pendingByClient = new Map<string, number>();
  for (const g of taskGroups) {
    if (g.clientId && g.status !== "DONE") {
      pendingByClient.set(g.clientId, (pendingByClient.get(g.clientId) || 0) + g._count._all);
    }
  }

  const now = new Date();
  const b = brtDay(now);
  const dim = daysInMonth(b.year, b.monthNumber);
  const revenueByClient = await getRevenueByClient(dbClients, now);

  const clients = dbClients.map((c) => {
    const pendingTasks = pendingByClient.get(c.id) || 0;
    const rev = revenueByClient.get(c.id) ?? { source: "none" as const, month: 0, today: 0 };
    const revenueGoal = Number(c.revenueGoalCents) / 100;
    const pace = computePace({ revenue: rev.month, goal: revenueGoal, dayOfMonth: b.day, daysInMonth: dim });
    const gestorId = gestorDe(c);

    return {
      id: c.id,
      name: c.name,
      slug: c.slug,
      status: c.status,
      revenueGoal,
      currentRevenue: rev.month,
      todayRevenue: rev.today,
      revenueSource: rev.source,
      progressPct: pace.progressPct,
      projectedClosing: pace.projectedClosing,
      pendingTasks,
      healthStatus: healthOf(pace),
      assignedGestor: (gestorId && gestorName.get(gestorId)) || "Não atribuído",
    };
  });

  const totalRevenue = clients.reduce((acc, c) => acc + c.currentRevenue, 0);
  const totalTodayRevenue = clients.reduce((acc, c) => acc + c.todayRevenue, 0);
  const totalGoal = clients.reduce((acc, c) => acc + c.revenueGoal, 0);

  // Resumo de tarefas (mesmos contadores do mock, agregados no banco)
  const countTasks = (pred: (g: (typeof taskGroups)[number]) => boolean) =>
    taskGroups.filter(pred).reduce((acc, g) => acc + g._count._all, 0);
  const tasksSummary = {
    total: countTasks(() => true),
    todo: countTasks((g) => g.status === "TODO"),
    inProgress: countTasks((g) => g.status === "IN_PROGRESS"),
    waiting: countTasks((g) => g.status === "WAITING"),
    awaitingApproval: countTasks((g) => g.status === "AWAITING_APPROVAL"),
    done: countTasks((g) => g.status === "DONE"),
    urgent: countTasks((g) => g.priority === "URGENT" && g.status !== "DONE"),
  };

  const whatsappHealth = {
    connectedInstances: instances.filter((i) => i.status === "CONNECTED").length,
    totalInstances: instances.length,
    averageWarmingScore: instances.length
      ? Math.round(instances.reduce((acc, i) => acc + i.warmingScore, 0) / instances.length)
      : 0,
    averageBanRisk: instances.length
      ? Math.round(instances.reduce((acc, i) => acc + i.banRiskScore, 0) / instances.length)
      : 0,
  };

  res.json({
    organization,
    kpis: {
      totalRevenue,
      totalTodayRevenue,
      totalGoal,
      activeClientsCount: clients.filter((c) => isClientActive(c.status)).length,
    },
    clients,
    tasksSummary,
    whatsappHealth,
  });
}

/**
 * Client Executive Dashboard
 * Faturamento real (tabela Order, status CONFIRMED, mês/dia em BRT) + ritmo e projeção linear.
 * Sem dado: devolve `revenue.source = "none"` e a tela mostra estado vazio.
 */
export async function getClientDashboard(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const user = req.user as any;
  let clientId = req.params.clientId || user?.clientId || (req.query.clientId as string) || "";
  if (!clientId) {
    res.status(400).json({ error: "clientId é obrigatório" });
    return;
  }

  // Usuário restrito (CLIENT, COLLABORATOR e GESTOR) só vê o cliente-alvo
  if (isScopedUser(user)) {
    if (!user?.clientId || (req.params.clientId && req.params.clientId !== user.clientId)) {
      res.status(403).json({ error: { code: "FORBIDDEN", message: "Acesso negado a dados de outro cliente" } });
      return;
    }
    clientId = user.clientId;
  }

  const client = await prisma.client.findFirst({ where: { AND: [{ OR: [{ id: clientId }, { slug: clientId }] }, clientWhere(req)] } });

  if (!client) {
    res.status(404).json({ error: "Client not found" });
    return;
  }

  const now = new Date();
  // ?mes=AAAA-MM: faturamento de qualquer mês (relatório do mês); sem o parâmetro, o mês atual
  const rm = resolveReportMonth(req.query.mes, now);
  if (!rm.ok) {
    res.status(400).json({ error: rm.error });
    return;
  }
  const revenue = await getClientRevenue(client, now, rm.month);
  const revenueGoal = Number(client.revenueGoalCents) / 100;
  const pace = computePace({
    revenue: revenue.monthRevenue,
    goal: revenueGoal,
    dayOfMonth: rm.dayOfMonth,
    daysInMonth: rm.daysInMonth,
  });

  const [recentOrders, tempGroups] = await Promise.all([
    prisma.order.findMany({
      where: { clientId: client.id, status: REVENUE_STATUS },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    prisma.lead.groupBy({ by: ["temperature"], where: { clientId: client.id }, _count: { _all: true } }),
  ]);
  const recentSales = recentOrders.map((o) => ({
    id: o.id,
    leadName: o.leadName,
    productName: o.productName,
    adCampaignName: o.adCampaignName,
    platform: o.platform,
    createdAt: o.createdAt.toISOString(),
    capiStatus: o.capiStatus,
    grossAmount: Number(o.grossAmountCents) / 100,
  }));

  const tempCount = (t: string) => tempGroups.find((g) => g.temperature === t)?._count._all || 0;
  const temperatureBreakdown = {
    hot: tempCount("HOT"),
    warm: tempCount("WARM"),
    cold: tempCount("COLD"),
    total: tempGroups.reduce((acc, g) => acc + g._count._all, 0),
  };

  res.json({
    client: {
      id: client.id,
      name: client.name,
      slug: client.slug,
      pixelKey: client.pixelKey,
    },
    period: { month: revenue.month, today: revenue.today, timezone: "America/Sao_Paulo" },
    revenue,
    goal: { amount: revenueGoal, defined: revenueGoal > 0 },
    // Projeção linear simples: faturamento ÷ dias decorridos × dias do mês. Não é previsão estatística.
    pace: { ...pace, method: "linear" },
    temperatureBreakdown,
    recentSales,
  });
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const PDF_ROW_LIMIT = 25;

const fmtBRL = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const fmtDateBRT = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

/**
 * Extrato de vendas do mês (CSV, Excel ou HTML para imprimir).
 * Só pedidos CONFIRMED do mês em BRT (?mes=AAAA-MM, padrão o mês atual); faturamento e nº de vendas
 * saem dessas mesmas linhas. Sem venda confirmada no mês: 409 em vez de um arquivo vazio.
 */
export async function exportExecutiveReport(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  // Usuário restrito exporta só o cliente-alvo
  const clientId = isScopedUser(req.user) ? req.user?.clientId || "" : (req.query.clientId as string) || "";
  const format = (req.params.format || req.query.format || "csv") as string;
  const client = clientId ? await scopedClient(req, clientId) : null;

  if (!client) {
    res.status(404).json({ error: "Client not found" });
    return;
  }

  const mesRaw = typeof req.query.mes === "string" ? req.query.mes : "";
  if (mesRaw && !MONTH_RE.test(mesRaw)) {
    res.status(400).json({ error: "Mês inválido (use AAAA-MM)." });
    return;
  }
  const month = mesRaw || brtDay(new Date()).month;
  const range = brtMonthRangeIso(month);
  const clientOrders = await prisma.order.findMany({
    where: { clientId: client.id, status: REVENUE_STATUS, createdAt: dateRangeFilter(range) },
    orderBy: { createdAt: "desc" },
  });

  if (clientOrders.length === 0) {
    res.status(409).json({ error: `Sem vendas confirmadas em ${month.slice(5)}/${month.slice(0, 4)}.` });
    return;
  }

  const totalRevenue = clientOrders.reduce((a, o) => a + Number(o.grossAmountCents), 0) / 100;
  const goal = Number(client.revenueGoalCents) / 100;
  const periodLabel = `${month.slice(5)}/${month.slice(0, 4)}`;
  const emitted = fmtDateBRT(new Date());
  const agencyNote = await getReportNoteText(client.id, month);

  if (format === "csv" || format === "excel") {
    let csvContent = `EXTRATO DE VENDAS CONFIRMADAS\n`;
    csvContent += `Cliente:;${csvField(client.name)}\n`;
    csvContent += `Período:;${periodLabel}\n`;
    csvContent += `Data de Emissão:;${emitted}\n`;
    csvContent += `Faturamento confirmado:;${fmtBRL(totalRevenue)}\n`;
    csvContent += `Vendas confirmadas:;${clientOrders.length}\n`;
    if (goal > 0) {
      csvContent += `Meta do mês:;${fmtBRL(goal)}\n`;
      csvContent += `Atingimento:;${safePct(totalRevenue, goal)}%\n`;
    }
    if (agencyNote) csvContent += `Comentário da agência:;${csvField(agencyNote.replace(/\s*\n\s*/g, " "))}\n`;
    csvContent += `\n`;

    csvContent += `ID Transação;Cliente;E-mail;Produto;Valor Bruto (R$);Status;Plataforma;Data\n`;
    for (const o of clientOrders) {
      csvContent += `${csvField(o.id)};${csvField(o.leadName)};${csvField(o.leadEmail)};${csvField(o.productName)};${(Number(o.grossAmountCents) / 100).toFixed(2)};${csvField(o.status)};${csvField(o.platform)};${csvField(o.createdAt.toISOString())}\n`;
    }

    const filename = `vendas_${client.slug}_${month}.${format === "excel" ? "xls" : "csv"}`;
    res.setHeader("Content-Type", format === "excel" ? "application/vnd.ms-excel; charset=utf-8" : "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csvContent);
    return;
  }

  // Formato PDF (HTML formatado para impressão instantânea em PDF)
  const shown = clientOrders.slice(0, PDF_ROW_LIMIT);
  const htmlReport = `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <title>Vendas de ${escapeHtml(periodLabel)} — ${escapeHtml(client.name)}</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 40px; color: #1e293b; }
      .header { border-bottom: 2px solid #059669; padding-bottom: 20px; margin-bottom: 30px; display: flex; justify-content: space-between; align-items: center; }
      .title { font-size: 24px; font-weight: bold; color: #0f172a; }
      .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 16px; margin-bottom: 30px; }
      .kpi-card { background: #f8fafc; border: 1px solid #e2e8f0; padding: 16px; border-radius: 8px; }
      .kpi-val { font-size: 22px; font-weight: bold; color: #059669; margin-top: 4px; }
      table { width: 100%; border-collapse: collapse; margin-top: 20px; }
      th, td { border: 1px solid #cbd5e1; padding: 10px; text-align: left; font-size: 13px; }
      th { background: #f1f5f9; font-weight: bold; }
      .note { margin-top: 12px; font-size: 12px; color: #475569; }
    </style>
  </head>
  <body>
    <div class="header">
      <div>
        <div class="title">Vendas confirmadas — ${escapeHtml(periodLabel)}</div>
        <div>Cliente: <strong>${escapeHtml(client.name)}</strong></div>
      </div>
      <div>Emitido em ${escapeHtml(emitted)} (horário de Brasília)</div>
    </div>

    ${agencyNote ? `<div class="note" style="white-space:pre-wrap;border-left:3px solid #059669;padding:8px 12px;margin-bottom:20px;font-size:14px;color:#1e293b"><strong>Comentário da agência</strong><br>${escapeHtml(agencyNote)}</div>` : ""}
    <div class="kpi-grid">
      <div class="kpi-card">
        <div>Faturamento confirmado</div>
        <div class="kpi-val">${escapeHtml(fmtBRL(totalRevenue))}</div>
      </div>
      <div class="kpi-card">
        <div>Vendas confirmadas</div>
        <div class="kpi-val">${clientOrders.length}</div>
      </div>
      ${
        goal > 0
          ? `<div class="kpi-card"><div>Meta do mês</div><div class="kpi-val">${escapeHtml(fmtBRL(goal))}</div></div>
      <div class="kpi-card"><div>Atingimento da meta</div><div class="kpi-val">${safePct(totalRevenue, goal)}%</div></div>`
          : ""
      }
    </div>

    <h3>Extrato das vendas</h3>
    <table>
      <thead>
        <tr>
          <th>ID</th>
          <th>Cliente</th>
          <th>E-mail</th>
          <th>Produto</th>
          <th>Valor</th>
          <th>Status</th>
          <th>Data</th>
        </tr>
      </thead>
      <tbody>
        ${shown
          .map(
            (o) => `
          <tr>
            <td>${escapeHtml(o.id)}</td>
            <td>${escapeHtml(o.leadName)}</td>
            <td>${escapeHtml(o.leadEmail)}</td>
            <td>${escapeHtml(o.productName)}</td>
            <td>${escapeHtml(fmtBRL(Number(o.grossAmountCents) / 100))}</td>
            <td>${escapeHtml(o.status)}</td>
            <td>${escapeHtml(fmtDateBRT(new Date(o.createdAt)))}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
    ${clientOrders.length > shown.length ? `<p class="note">Mostrando ${shown.length} de ${clientOrders.length} vendas. O CSV traz todas.</p>` : ""}
    <script>window.onload = function() { window.print(); }</script>
  </body>
  </html>
  `;

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(htmlReport);
}
