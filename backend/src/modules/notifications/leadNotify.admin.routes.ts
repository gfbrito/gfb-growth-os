/**
 * Painel admin — Avisos de novo lead (só OWNER).
 *
 * Canais da organização (EvoGo e SMTP), destinos por cliente e, por formulário do Meta,
 * se está ativo, por quais canais vai e como cada pergunta aparece na mensagem.
 * Segredos (token da EvoGo, senha do SMTP) nunca voltam inteiros: só "tem" + 4 últimos caracteres.
 */
import { Router, Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { requireRole } from "../../middlewares/scope.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import {
  DEFAULT_CHANNELS, HeldError, LEAD_SELECT, SMTP_KEY, WA_KEY,
  buildWhatsappText, evoGoStatus, mailFrom, formQuestions, getMailer, loadOrgChannels, normalizePhone,
  parseChannels, parseFieldCfg, parseSmtpSettings, parseWhatsappSettings, sendEvoGoText, sendLeadNotification, smtpReady,
  splitList, whatsappReady, type LeadForNotify,
} from "./leadNotify.js";
import { ownedWhere } from "../traffic/leadRouting.js";

const router = wrapAsyncRouter(Router({ caseSensitive: true }));
const BASE = "/api/admin/lead-notify";
router.use(BASE, requireRole(UserRole.OWNER));

const testLimiter = rateLimit({ windowMs: 60_000, max: 10, key: (req) => (req.user?.id ? `lnadm:${req.user.id}` : "") });

const orgOf = (req: Request) => req.user!.organizationId!;
const last4 = (s: string) => (s.length >= 8 ? s.slice(-4) : null);
const isEmail = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

function requireOrg(req: Request, res: Response): string | null {
  const org = req.user?.organizationId;
  if (!org) {
    res.status(401).json({ error: "Autenticação necessária" });
    return null;
  }
  return org;
}

async function saveSetting(org: string, key: string, value: object, userId?: string) {
  await prisma.appSetting.upsert({
    where: { organizationId_key: { organizationId: org, key } },
    create: { organizationId: org, key, value: value as never, updatedBy: userId ?? null },
    update: { value: value as never, updatedBy: userId ?? null },
  });
}

async function findClient(org: string, id: string) {
  return prisma.client.findFirst({
    where: { id, organizationId: org },
    select: { id: true, name: true, tradeName: true, leadNotifyEnabled: true, leadNotifyWhatsapp: true, leadNotifyEmail: true },
  });
}

// ---------------------------------------------------------------------------
// Canais
// ---------------------------------------------------------------------------

router.get(`${BASE}/settings`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const { whatsapp, smtp } = await loadOrgChannels(org);
  res.json({
    whatsapp: { url: whatsapp.url, hasToken: !!whatsapp.token, tokenLast4: last4(whatsapp.token), ready: whatsappReady(whatsapp) },
    smtp: { host: smtp.host, port: smtp.port, secure: smtp.secure, user: smtp.user, from: smtp.from, hasPass: !!smtp.pass, ready: smtpReady(smtp) },
  });
});

// Token/senha vazios = mantém o salvo
router.put(`${BASE}/settings/whatsapp`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const cur = (await loadOrgChannels(org)).whatsapp;
  const b = req.body || {};
  const next = parseWhatsappSettings({ url: b.url, token: typeof b.token === "string" && b.token.trim() ? b.token : cur.token });
  if (next.url && !/^https?:\/\/[^\s]+$/i.test(next.url)) return res.status(400).json({ error: "URL inválida (ex.: http://grupos_evogo:8080)" });
  await saveSetting(org, WA_KEY, next, req.user?.id);
  res.json({ success: true, ready: whatsappReady(next), tokenLast4: last4(next.token) });
});

router.put(`${BASE}/settings/smtp`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const cur = (await loadOrgChannels(org)).smtp;
  const b = req.body || {};
  const next = parseSmtpSettings({ ...b, pass: typeof b.pass === "string" && b.pass ? b.pass : cur.pass });
  if (next.from && !isEmail(next.from.replace(/^.*<([^>]+)>\s*$/, "$1"))) return res.status(400).json({ error: "Remetente inválido" });
  await saveSetting(org, SMTP_KEY, next, req.user?.id);
  res.json({ success: true, ready: smtpReady(next) });
});

router.post(`${BASE}/settings/whatsapp/test`, testLimiter, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const w = (await loadOrgChannels(org)).whatsapp;
  if (!whatsappReady(w)) return res.status(400).json({ error: "Salve a URL e o token da EvoGo primeiro" });
  const status = await evoGoStatus(w);
  const number = normalizePhone(req.body?.number);
  if (!number) return res.json({ status, sent: false });
  try {
    await sendEvoGoText("test", w, number, "Teste do aviso de novo lead. GFB Growth OS");
    res.json({ status, sent: true });
  } catch (err) {
    if (err instanceof HeldError) return res.status(409).json({ error: "Envios pausados pelo freio. Nada foi enviado." });
    res.json({ status, sent: false, error: (err as Error)?.message });
  }
});

router.post(`${BASE}/settings/smtp/test`, testLimiter, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const s = (await loadOrgChannels(org)).smtp;
  if (!smtpReady(s)) return res.status(400).json({ error: "Salve o servidor SMTP (e a senha, se houver usuário) primeiro" });
  const to = String(req.body?.to ?? "").trim();
  if (!isEmail(to)) return res.status(400).json({ error: "Informe um e-mail para o teste" });
  try {
    const m = getMailer(s);
    await m.verify();
    await m.sendMail({ from: mailFrom(s), to, subject: "Teste do aviso de novo lead", text: "✅ O SMTP do GFB Growth OS está funcionando." });
    res.json({ sent: true });
  } catch (err) {
    res.json({ sent: false, error: (err as Error)?.message });
  }
});

// ---------------------------------------------------------------------------
// Clientes e formulários
// ---------------------------------------------------------------------------

router.get(`${BASE}/clients`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const clients = await prisma.client.findMany({
    where: { organizationId: org, isActive: true },
    select: { id: true, name: true, tradeName: true, leadNotifyEnabled: true, leadNotifyWhatsapp: true, leadNotifyEmail: true },
    orderBy: { name: "asc" },
  });
  const ids = clients.map((c) => c.id);
  const [forms, cfgs, stats] = await Promise.all([
    prisma.adsLeadForm.findMany({ where: { clientId: { in: ids } }, select: { clientId: true, id: true, name: true, pageName: true, status: true, leadsCount: true } }),
    prisma.leadNotifyForm.findMany({ where: { clientId: { in: ids } } }),
    // FIX-lead-cliente: só linhas com prova de dono contam
    prisma.adsLead.groupBy({ by: ["clientId", "formId"], where: { clientId: { in: ids }, ...ownedWhere() }, _max: { createdTime: true }, _count: { _all: true } }),
  ]);
  const cfgBy = new Map(cfgs.map((c) => [`${c.clientId}:${c.formId}`, c]));
  const statBy = new Map(stats.map((s) => [`${s.clientId}:${s.formId}`, s]));
  res.json({
    clients: clients.map((c) => ({
      ...c,
      forms: forms
        .filter((f) => f.clientId === c.id)
        .map((f) => {
          const k = `${c.id}:${f.id}`;
          const cfg = cfgBy.get(k);
          const st = statBy.get(k);
          return {
            id: f.id,
            name: f.name,
            pageName: f.pageName,
            status: f.status,
            leads: st?._count._all ?? 0,
            lastLeadAt: st?._max.createdTime ?? null,
            enabled: cfg?.enabled ?? true,
            channels: cfg ? parseChannels(cfg.channels) : DEFAULT_CHANNELS,
            fields: cfg ? parseFieldCfg(cfg.fields) : [],
          };
        })
        .sort((a, b) => (b.lastLeadAt?.getTime() ?? 0) - (a.lastLeadAt?.getTime() ?? 0)),
    })),
  });
});

router.put(`${BASE}/clients/:id`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const c = await findClient(org, String(req.params.id));
  if (!c) return res.status(404).json({ error: "Cliente não encontrado" });
  const b = req.body || {};
  const whatsapp = splitList(typeof b.whatsapp === "string" ? b.whatsapp : "").join(", ").slice(0, 500);
  const email = splitList(typeof b.email === "string" ? b.email : "").join(", ").slice(0, 500);
  const badPhone = splitList(whatsapp).find((p) => !normalizePhone(p));
  if (badPhone) return res.status(400).json({ error: `WhatsApp inválido: ${badPhone}` });
  const badEmail = splitList(email).find((e) => !isEmail(e));
  if (badEmail) return res.status(400).json({ error: `E-mail inválido: ${badEmail}` });
  const updated = await prisma.client.update({
    where: { id: c.id },
    data: { leadNotifyEnabled: !!b.enabled, leadNotifyWhatsapp: whatsapp || null, leadNotifyEmail: email || null },
    select: { id: true, leadNotifyEnabled: true, leadNotifyWhatsapp: true, leadNotifyEmail: true },
  });
  res.json({ success: true, client: updated });
});

async function formOf(clientId: string, formId: string) {
  return prisma.adsLeadForm.findUnique({ where: { clientId_id: { clientId, id: formId } }, select: { id: true, name: true } });
}

router.get(`${BASE}/clients/:id/forms/:formId/questions`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const c = await findClient(org, String(req.params.id));
  const f = c && (await formOf(c.id, String(req.params.formId)));
  if (!c || !f) return res.status(404).json({ error: "Formulário não encontrado" });
  res.json({ questions: await formQuestions(c.id, f.id) });
});

router.put(`${BASE}/clients/:id/forms/:formId`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const c = await findClient(org, String(req.params.id));
  const f = c && (await formOf(c.id, String(req.params.formId)));
  if (!c || !f) return res.status(404).json({ error: "Formulário não encontrado" });
  const b = req.body || {};
  const data = { enabled: b.enabled !== false, channels: parseChannels(b.channels) as never, fields: parseFieldCfg(b.fields) as never };
  await prisma.leadNotifyForm.upsert({
    where: { clientId_formId: { clientId: c.id, formId: f.id } },
    create: { clientId: c.id, formId: f.id, ...data },
    update: data,
  });
  res.json({ success: true });
});

/**
 * Lead de exemplo no formato do aviso, com as perguntas do formulário e respostas fictícias.
 * FIX-lead-cliente (R1): nunca usa linha real. O formulário pode ser de página compartilhada e a
 * linha mais recente do cliente pode ser lead de outro cliente; prévia e teste não podem levar
 * nome, telefone, e-mail ou respostas de ninguém.
 */
export async function sampleLead(
  clientId: string,
  form: { id: string; name: string | null },
  questions: (clientId: string, formId: string) => Promise<Array<{ key: string }>> = formQuestions,
): Promise<LeadForNotify & { real: boolean }> {
  // Perguntas da definição do formulário na Graph (V2-3a): nenhuma linha de ads_leads é lida
  const formQs = (await questions(clientId, form.id).catch(() => [])).map((q) => q.key);
  return {
    name: "Lead de exemplo", email: null, phone: "(11) 99999-0000", createdTime: new Date(),
    campaignName: "Campanha", adsetName: "Conjunto", adName: "Anúncio", formName: form.name,
    platform: "ig", isOrganic: false, fieldData: formQs.map((k) => ({ name: k, values: ["(resposta de exemplo)"] })), formQuestions: formQs, real: false,
  };
}

// Prévia com a configuração da tela (sem salvar)
router.post(`${BASE}/clients/:id/forms/:formId/preview`, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const c = await findClient(org, String(req.params.id));
  const f = c && (await formOf(c.id, String(req.params.formId)));
  if (!c || !f) return res.status(404).json({ error: "Formulário não encontrado" });
  const lead = await sampleLead(c.id, f);
  res.json({ text: buildWhatsappText(c.tradeName || c.name, lead, parseFieldCfg(req.body?.fields)), real: lead.real });
});

// Envia o lead de exemplo (marcado [TESTE]) para os destinos do cliente, pelos canais da tela
router.post(`${BASE}/clients/:id/forms/:formId/test`, testLimiter, async (req: Request, res: Response) => {
  const org = requireOrg(req, res);
  if (!org) return;
  const c = await findClient(org, String(req.params.id));
  const f = c && (await formOf(c.id, String(req.params.formId)));
  if (!c || !f) return res.status(404).json({ error: "Formulário não encontrado" });
  const b = req.body || {};
  const client = {
    ...c,
    leadNotifyWhatsapp: typeof b.whatsapp === "string" ? b.whatsapp : c.leadNotifyWhatsapp,
    leadNotifyEmail: typeof b.email === "string" ? b.email : c.leadNotifyEmail,
  };
  if (!splitList(client.leadNotifyWhatsapp).length && !splitList(client.leadNotifyEmail).length) {
    return res.status(400).json({ error: "O cliente não tem WhatsApp nem e-mail de destino" });
  }
  const lead = await sampleLead(c.id, f);
  const result = await sendLeadNotification(client, { ...lead, name: `[TESTE] ${lead.name || "Lead"}` }, {
    channels: { ...parseChannels(b.channels), app: false },
    fields: parseFieldCfg(b.fields),
    org: await loadOrgChannels(org),
  });
  res.json(result);
});

export const leadNotifyAdminRoutes = router;
