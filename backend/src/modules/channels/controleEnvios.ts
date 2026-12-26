/**
 * IG.9d: controle de envios automáticos por cliente. Junta, só para leitura, o que segura ou libera o envio:
 * chave geral (sends.all), chave do Instagram (instagram.send), chave do motor (automations.run), pausa do
 * cliente (clients.whatsapp_sends_paused_at, a mesma que sendAllowed lê) e o teto do dia de cada fluxo no ar (4.6/4.8).
 * Pausar e retomar o cliente grava a mesma coluna da pausa de emergência e guarda o motivo em app_settings da
 * organização do cliente (sem migração). Nada aqui liga ou desliga as chaves globais: essas são da agência.
 * Toda consulta e escrita leva o escopo (organização e clientes). Log: só ids.
 */
import { SYSTEM_ORG } from "../push/push.vapid.js";
import { contasAutomacao } from "./sendAllowed.js";
import { lerTetoSimulado, tetosDiariosOn, type SqlTeto } from "../automations/tetoDiario.js";

type Fn = (args: any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface DbControle extends SqlTeto {
  client: { findFirst: Fn; updateMany: Fn };
  appSetting: { findMany: Fn; upsert: Fn; deleteMany: Fn };
  user: { findMany: Fn };
  $transaction?: <T>(fn: (tx: DbControle) => Promise<T>) => Promise<T>;
}

export const CHAVE_PAUSA_CLIENTE = "automations.sends.pause:";
export const MOTIVO_MAX = 200;
export const MSG_PAUSA_EMERGENCIA = "Pausado pelo freio de emergência. Só o freio de emergência solta esta pausa.";
export const MSG_MOTIVO_OBRIGATORIO = "Escreva o motivo da pausa (até 200 caracteres).";

export type EstadoEnvio = "ligado" | "pausado" | "segurado_teto";
export type CamadaEnvio = "geral" | "instagram" | "motor" | "cliente";

export type OrigemPausa = "tela" | "emergencia";

export interface Camada {
  camada: CamadaEnvio;
  /** Só na pausa do cliente: "tela" = pausada por esta tela (a tela retoma); "emergencia" = freio de emergência ou origem desconhecida (a tela não retoma). */
  origem?: OrigemPausa | null;
  /** true = esta camada segura o envio. */
  segura: boolean;
  motivo: string | null;
  desde: string | null;
  porNome: string | null;
}

export interface FluxoEnvio {
  id: string;
  nome: string;
  estado: EstadoEnvio;
  motivo: string | null;
  usadoHoje: number | null;
  teto: number | null;
  voltaEm: string | null;
}

export interface EstadoEnvios {
  clientId: string;
  estado: EstadoEnvio;
  camadas: Camada[];
  fluxos: FluxoEnvio[];
  /** Teto diário ligado no servidor (AUTOMATION_DAILY_CAPS_ENABLED); sem ele, a tela não fala de teto. */
  tetosLigados: boolean;
}

const objeto = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, MOTIVO_MAX) : null);
/**
 * A pausa é da tela só se a marca da tela existe e bate com a pausa gravada na coluna (mesmo instante e mesmo autor).
 * O freio de emergência regrava a coluna com outra hora; então a marca deixa de bater e a pausa conta como de emergência.
 */
export function origemDaPausa(pausadoEm: unknown, pausadoPor: unknown, marca: unknown): OrigemPausa | null {
  if (!pausadoEm) return null;
  const m = objeto(marca);
  const em = pausadoEm instanceof Date ? pausadoEm.toISOString() : typeof pausadoEm === "string" ? new Date(pausadoEm).toISOString() : null;
  return m && em !== null && m.em === em && typeof m.por === "string" && m.por === pausadoPor ? "tela" : "emergencia";
}

const iso = (v: unknown): string | null => {
  const d = typeof v === "string" || v instanceof Date ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};

/** Motivo da pausa: texto, sem espaços nas pontas, 1 a 200 caracteres. */
export function lerMotivo(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && Array.from(t).length <= MOTIVO_MAX ? t : null;
}

interface LinhaFluxo { id: string; name: string; organization_id: string; channel_account_id: string | null }

export async function lerEstadoEnvios(
  db: DbControle,
  p: { clientId: string; scope: { organizationId?: string; clientIds?: string[] }; agora: Date },
): Promise<EstadoEnvios | null> {
  const cliente = await db.client.findFirst({
    where: {
      id: p.clientId,
      ...(p.scope.organizationId ? { organizationId: p.scope.organizationId } : {}),
      ...(p.scope.clientIds ? { id: { in: p.scope.clientIds } } : {}),
    },
    select: { id: true, organizationId: true, whatsappSendsPausedAt: true, whatsappSendsPausedBy: true },
  });
  if (!cliente) return null;

  const chaves: Array<{ key: string; value: unknown }> = await db.appSetting.findMany({
    where: { organizationId: SYSTEM_ORG, key: { in: ["sends.all", "instagram.send", "automations.run"] } },
    select: { key: true, value: true },
  });
  const valor = (k: string) => objeto(chaves.find((r) => r.key === k)?.value);
  const [motivoRow]: Array<{ value: unknown }> = await db.appSetting.findMany({
    where: { organizationId: cliente.organizationId, key: `${CHAVE_PAUSA_CLIENTE}${cliente.id}` },
    select: { value: true },
  });
  const motivoCliente = objeto(motivoRow?.value);

  // Quem mexeu nas chaves globais é da agência: o nome só aparece para a pausa do próprio cliente.
  const porCliente = cliente.whatsappSendsPausedBy ?? null;
  const ids = new Set<string>(porCliente ? [porCliente] : []);
  const nomes = new Map<string, string>();
  if (ids.size > 0) {
    const us: Array<{ id: string; name: string }> = await db.user.findMany({ where: { id: { in: [...ids] }, memberships: { some: { organizationId: cliente.organizationId } } }, select: { id: true, name: true } });
    for (const u of us) nomes.set(u.id, u.name);
  }

  const geral = valor("sends.all");
  const ig = valor("instagram.send");
  const motor = valor("automations.run");
  // AUTOMATIONS_ACCOUNTS: com a lista preenchida, o motor só vale para o cliente com conta listada (ativa);
  // nos outros ele aparece desligado, sem motivo da chave global (o texto da tela não muda).
  const liberadas = contasAutomacao();
  const naLista = liberadas === null || (await db.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (SELECT 1 FROM channel_accounts a WHERE a.client_id = ${cliente.id}
      AND a.organization_id = ${cliente.organizationId} AND a.status = 'active' AND a.id = ANY(${liberadas}::text[])) AS ok`)[0]?.ok === true;
  const runOn = !!motor && motor.desligado === false;
  const motorLigado = runOn && naLista;
  const camadas: Camada[] = [
    { camada: "geral", segura: geral?.desligado === true, motivo: texto(geral?.motivo), desde: iso(geral?.em), porNome: null },
    { camada: "instagram", segura: ig?.desligado === true, motivo: texto(ig?.motivo), desde: iso(ig?.em), porNome: null },
    { camada: "motor", segura: !motorLigado, motivo: runOn ? null : texto(motor?.motivo), desde: runOn ? null : iso(motor?.em), porNome: null },
    {
      camada: "cliente",
      segura: !!cliente.whatsappSendsPausedAt,
      origem: origemDaPausa(cliente.whatsappSendsPausedAt, cliente.whatsappSendsPausedBy, motivoCliente),
      motivo: origemDaPausa(cliente.whatsappSendsPausedAt, cliente.whatsappSendsPausedBy, motivoCliente) === "tela" ? texto(motivoCliente?.motivo) : null,
      desde: iso(cliente.whatsappSendsPausedAt),
      porNome: porCliente ? nomes.get(porCliente) ?? null : null,
    },
  ];
  const pausado = camadas.some((c) => c.segura);

  const linhas = await db.$queryRaw<LinhaFluxo[]>`
    SELECT f.id, f.name, f.organization_id, f.channel_account_id
    FROM automation_flows f
    WHERE f.client_id = ${cliente.id} AND f.organization_id = ${cliente.organizationId} AND f.status IN ('no_ar', 'em_teste')
    ORDER BY f.created_at DESC, f.id
    LIMIT 200`;
  const tetos = tetosDiariosOn();
  const fluxos: FluxoEnvio[] = [];
  for (const l of linhas) {
    const t = tetos ? await lerTetoSimulado(db, { organizationId: l.organization_id, flowId: l.id, channelAccountId: l.channel_account_id, agora: p.agora }) : null;
    const estado: EstadoEnvio = pausado ? "pausado" : t?.seguraProxima ? "segurado_teto" : "ligado";
    fluxos.push({
      id: l.id,
      nome: l.name,
      estado,
      motivo: estado === "segurado_teto" ? t!.motivo : null,
      usadoHoje: t ? t.usadoFluxoHoje : null,
      teto: t ? t.tetoEfetivo : null,
      voltaEm: estado === "segurado_teto" ? t!.voltaEm : null,
    });
  }
  const estado: EstadoEnvio = pausado ? "pausado" : fluxos.some((f) => f.estado === "segurado_teto") ? "segurado_teto" : "ligado";
  return { clientId: cliente.id, estado, camadas, fluxos, tetosLigados: tetos };
}

export type ResultadoPausa = { ok: true; paused: boolean; desde: string | null } | { ok: false; status: number; code: string; error: string };

/**
 * Pausa ou retoma os envios automáticos do cliente (OWNER e ADMIN: o papel é conferido na rota).
 * Pausar exige motivo; retomar limpa o motivo. Só atinge o cliente do escopo.
 */
export async function definirPausaCliente(
  db: DbControle,
  p: { clientId: string; paused: boolean; motivo: unknown; actorUserId: string; scope: { organizationId?: string; clientIds?: string[] }; agora: Date },
): Promise<ResultadoPausa> {
  const motivo = lerMotivo(p.motivo);
  if (p.paused && !motivo) return { ok: false, status: 400, code: "MOTIVO_OBRIGATORIO", error: MSG_MOTIVO_OBRIGATORIO };
  const cliente = await db.client.findFirst({
    where: {
      id: p.clientId,
      ...(p.scope.organizationId ? { organizationId: p.scope.organizationId } : {}),
      ...(p.scope.clientIds ? { id: { in: p.scope.clientIds } } : {}),
    },
    select: { id: true, organizationId: true, whatsappSendsPausedAt: true, whatsappSendsPausedBy: true },
  });
  if (!cliente) return { ok: false, status: 404, code: "NOT_FOUND", error: "Cliente não encontrado" };
  const key = `${CHAVE_PAUSA_CLIENTE}${cliente.id}`;
  const [marcaRow]: Array<{ value: unknown }> = await db.appSetting.findMany({ where: { organizationId: cliente.organizationId, key }, select: { value: true } });
  // Pausa que não é desta tela (freio de emergência ou origem desconhecida) só o freio de emergência solta, e a tela não a sobrescreve.
  if (origemDaPausa(cliente.whatsappSendsPausedAt, cliente.whatsappSendsPausedBy, marcaRow?.value) === "emergencia") {
    return { ok: false, status: 409, code: "PAUSA_DE_EMERGENCIA", error: MSG_PAUSA_EMERGENCIA };
  }
  // Escrita condicional ao que foi lido: se o freio de emergência (ou outro PUT) mexeu na pausa entre a leitura e
  // aqui, count = 0, nada é gravado (a marca vai na mesma transação e volta junto) e a resposta é 409.
  const CORRIDA = new Error("corrida na pausa");
  const gravar = async (tx: DbControle) => {
    const r = await tx.client.updateMany({
      where: {
        id: cliente.id,
        organizationId: cliente.organizationId,
        whatsappSendsPausedAt: cliente.whatsappSendsPausedAt ?? null,
        whatsappSendsPausedBy: cliente.whatsappSendsPausedBy ?? null,
      },
      data: p.paused
        ? { whatsappSendsPausedAt: p.agora, whatsappSendsPausedBy: p.actorUserId }
        : { whatsappSendsPausedAt: null, whatsappSendsPausedBy: p.actorUserId },
    });
    if (!r?.count) throw CORRIDA;
    if (p.paused) {
      const value = { motivo, por: p.actorUserId, em: p.agora.toISOString() };
      await tx.appSetting.upsert({
        where: { organizationId_key: { organizationId: cliente.organizationId, key } },
        create: { organizationId: cliente.organizationId, key, value, updatedBy: p.actorUserId },
        update: { value, updatedBy: p.actorUserId },
      });
    } else {
      await tx.appSetting.deleteMany({ where: { organizationId: cliente.organizationId, key } });
    }
  };
  try {
    await (db.$transaction ? db.$transaction((tx) => gravar(tx)) : gravar(db));
  } catch (e) {
    if (e === CORRIDA) return { ok: false, status: 409, code: "PAUSA_DE_EMERGENCIA", error: MSG_PAUSA_EMERGENCIA };
    throw e;
  }
  return { ok: true, paused: p.paused, desde: p.paused ? p.agora.toISOString() : null };
}
