/**
 * V3.14a (1B.9): parâmetros de um modelo aprovado e conferência antes do envio.
 * - deriveParameterSpec: lê os componentes como a Meta devolve e diz o que o envio precisa mandar.
 * - validateTemplateParams: número de variáveis e tipos batem com o modelo, sem componente a mais.
 * - checkTemplateForSend: acha o modelo sincronizado da conta e confere situação e parâmetros.
 * Puro, salvo checkTemplateForSend (lê whatsapp_templates). Sem import do gateway (evita ciclo).
 */
import type { TemplateComponent } from "./cloudApiGateway.js";

/** "1" liga a sincronização de modelos e a conferência de parâmetros no sendTemplate (V3.14a). */
export function templatesEnabled(): boolean {
  return process.env.WHATSAPP_TEMPLATES_ENABLED === "1";
}

export type ParamKind = "text" | "currency" | "date_time" | "image" | "document" | "video" | "location" | "coupon_code" | "payload";

export interface ParamSlot {
  component: "header" | "body" | "button";
  /** posição do botão na lista (só botão) */
  index?: string;
  /** só botão: url, copy_code ou quick_reply */
  subType?: "url" | "copy_code" | "quick_reply";
  /** pode faltar no envio (resposta rápida: payload opcional) */
  optional?: boolean;
  params: Array<{ accept: ParamKind[]; name?: string }>;
}

const VAR_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Variáveis distintas do texto, na ordem em que aparecem ({{1}} ou {{nome}}). */
export function templateVars(text: unknown): string[] {
  if (typeof text !== "string") return [];
  const out: string[] = [];
  for (const m of text.matchAll(VAR_RE)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** Monta a lista de parâmetros esperados a partir dos componentes da Meta. */
export function deriveParameterSpec(components: unknown, parameterFormat?: unknown): ParamSlot[] {
  const named = String(parameterFormat ?? "").toUpperCase() === "NAMED";
  const list = Array.isArray(components) ? components : [];
  const spec: ParamSlot[] = [];
  for (const raw of list) {
    const c = asObj(raw);
    if (!c) continue;
    const type = String(c.type ?? "").toUpperCase();
    if (type === "HEADER") {
      const format = String(c.format ?? "TEXT").toUpperCase();
      if (format === "TEXT") {
        const vars = templateVars(c.text);
        if (vars.length) spec.push({ component: "header", params: vars.map((v) => ({ accept: ["text"], ...(named ? { name: v } : {}) })) });
      } else if (format === "IMAGE" || format === "VIDEO" || format === "DOCUMENT" || format === "LOCATION") {
        spec.push({ component: "header", params: [{ accept: [format.toLowerCase() as ParamKind] }] });
      }
    } else if (type === "BODY") {
      const vars = templateVars(c.text);
      if (vars.length) {
        spec.push({
          component: "body",
          params: vars.map((v) => ({ accept: ["text", "currency", "date_time"] as ParamKind[], ...(named ? { name: v } : {}) })),
        });
      }
    } else if (type === "BUTTONS") {
      const buttons = Array.isArray(c.buttons) ? c.buttons : [];
      buttons.forEach((rb, i) => {
        const b = asObj(rb);
        const bt = String(b?.type ?? "").toUpperCase();
        if (bt === "URL" && templateVars(b?.url).length > 0) {
          spec.push({ component: "button", index: String(i), subType: "url", params: [{ accept: ["text"] }] });
        } else if (bt === "QUICK_REPLY") {
          spec.push({ component: "button", index: String(i), subType: "quick_reply", optional: true, params: [{ accept: ["payload"] }] });
        } else if (bt === "COPY_CODE") {
          spec.push({ component: "button", index: String(i), subType: "copy_code", params: [{ accept: ["coupon_code"] }] });
        }
      });
    }
  }
  return spec;
}

export type TemplateCheck = { ok: true } | { ok: false; erros: string[] };

const label = (s: { component: string; index?: string }) => (s.component === "button" ? `botão ${s.index}` : s.component);
const key = (component: string, index?: string) => `${component}:${component === "button" ? (index ?? "") : ""}`;

const filledStr = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const finiteNum = (v: unknown) =>
  (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)));

function paramFilled(p: Record<string, unknown>, kind: string): boolean {
  const v = p[kind];
  if (kind === "text" || kind === "coupon_code" || kind === "payload") return filledStr(v);
  const o = asObj(v);
  if (!o) return false;
  if (kind === "currency") return filledStr(o.fallback_value) && typeof o.code === "string" && /^[A-Z]{3}$/.test(o.code) && typeof o.amount_1000 === "number" && Number.isFinite(o.amount_1000);
  if (kind === "date_time") return filledStr(o.fallback_value);
  if (kind === "location") {
    const lat = Number(o.latitude), lng = Number(o.longitude);
    return finiteNum(o.latitude) && finiteNum(o.longitude) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  }
  return filledStr(o.link) || filledStr(o.id);
}

function checkParam(erros: string[], where: string, exp: { accept: ParamKind[] }, p: Record<string, unknown>): void {
  const t = String(p.type ?? "");
  if (!exp.accept.includes(t as ParamKind)) erros.push(`${where}: tipo ${t || "vazio"}, esperado ${exp.accept.join(" ou ")}`);
  else if (!paramFilled(p, t)) erros.push(`${where}: valor vazio ou inválido`);
}

/** Confere os componentes do envio contra o modelo aprovado. Lista todos os erros, sem o valor dos parâmetros. */
export function validateTemplateParams(spec: readonly ParamSlot[], components: readonly TemplateComponent[] | undefined): TemplateCheck {
  const erros: string[] = [];
  const input = new Map<string, TemplateComponent>();
  for (const c of components ?? []) {
    const k = key(c.type, c.index);
    if (input.has(k)) erros.push(`componente repetido: ${label({ component: c.type, index: c.index })}`);
    input.set(k, c);
  }
  const usados = new Set<string>();
  for (const slot of spec) {
    const k = key(slot.component, slot.index);
    usados.add(k);
    const c = input.get(k);
    if (!c && slot.optional) continue;
    const params = ((c?.parameters ?? []) as unknown as unknown[]).map((x) => asObj(x) ?? {});
    if (slot.optional && params.length === 0) {
      if (slot.subType && c?.sub_type !== slot.subType) erros.push(`${label(slot)}: sub_type esperado ${slot.subType}`);
      continue;
    }
    if (params.length !== slot.params.length) {
      erros.push(`${label(slot)}: esperado ${slot.params.length} parâmetro(s), veio ${params.length}`);
      continue;
    }
    if (slot.subType && c?.sub_type !== slot.subType) erros.push(`${label(slot)}: sub_type esperado ${slot.subType}`);
    const named = slot.params.length > 0 && slot.params.every((x) => x.name);
    if (named) {
      // NAMED: a Meta casa por parameter_name, não pela ordem.
      const porNome = new Map<string, Record<string, unknown>>();
      for (const p of params) {
        const n = typeof p.parameter_name === "string" ? p.parameter_name : "";
        if (!n) erros.push(`${label(slot)}: parâmetro sem parameter_name`);
        else if (porNome.has(n)) erros.push(`${label(slot)}: parâmetro ${n} repetido`);
        else if (!slot.params.some((x) => x.name === n)) erros.push(`${label(slot)}: parâmetro ${n} não existe no modelo`);
        else porNome.set(n, p);
      }
      for (const exp of slot.params) {
        const p = porNome.get(exp.name!);
        if (!p) erros.push(`${label(slot)}: falta o parâmetro ${exp.name}`);
        else checkParam(erros, `${label(slot)} parâmetro ${exp.name}`, exp, p);
      }
    } else {
      slot.params.forEach((exp, i) => checkParam(erros, `${label(slot)} parâmetro ${i + 1}`, exp, params[i]));
    }
  }
  for (const [k, c] of input) {
    if (!usados.has(k)) erros.push(`${label({ component: c.type, index: c.index })}: o modelo não tem variável aqui`);
  }
  return erros.length ? { ok: false, erros } : { ok: true };
}

export interface TemplateRowForCheck {
  status: string;
  missingSince: Date | null;
  parameterSpec: unknown;
}

export interface TemplateCheckDb {
  whatsAppTemplate: {
    findUnique: (args: {
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: string; name: string; language: string } };
      select: { status: true; missingSince: true; parameterSpec: true };
    }) => Promise<TemplateRowForCheck | null>;
  };
}

/** Modelo sincronizado, aprovado, presente na Meta e com os parâmetros certos. */
export async function checkTemplateForSend(
  cloudAccountId: string,
  input: { templateName: string; languageCode: string; components?: readonly TemplateComponent[] },
  db?: TemplateCheckDb,
): Promise<TemplateCheck> {
  const client = db ?? ((await import("../../services/db.js")).prisma as unknown as TemplateCheckDb);
  const row = await client.whatsAppTemplate.findUnique({
    where: {
      whatsappCloudAccountId_name_language: {
        whatsappCloudAccountId: cloudAccountId,
        name: input.templateName.trim(),
        language: input.languageCode.trim(),
      },
    },
    select: { status: true, missingSince: true, parameterSpec: true },
  });
  if (!row) return { ok: false, erros: ["modelo não sincronizado para esta conta e idioma"] };
  if (row.missingSince) return { ok: false, erros: ["modelo sumiu da Meta na última sincronização"] };
  if (row.status !== "APPROVED") return { ok: false, erros: [`modelo não aprovado na Meta (${row.status})`] };
  const spec = Array.isArray(row.parameterSpec) ? (row.parameterSpec as ParamSlot[]) : [];
  return validateTemplateParams(spec, input.components);
}
