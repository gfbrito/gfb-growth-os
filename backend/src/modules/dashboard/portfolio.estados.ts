/**
 * Estados do dado na carteira (GT.16, GOV-10), só com GOV_PORTFOLIO_STATES_ENABLED=1.
 *
 * Frescor por classe (insights, leads, orgânico), uma fonte por conta de anúncios ou perfil do
 * Instagram vinculado; o pior estado sobe para o cartão. O limiar é política da organização:
 * app_settings `frescor.limiares` = {"insights":{"maxIdadeHoras":N},"leads":{...},"organico":{...}}.
 * Sem política, nada é OK nem ZERO (NAO_AVALIADO:SEM_POLITICA). gov_policies (GT.17) já aceita a chave; a troca da leitura é futura
 * (docs/SQL_MANUAL.md, seção GT.17).
 */
import { prisma } from "../../services/db.js";
import { estadoDado, type ClasseDado, type EstadoDado, type MotivoNaoAvaliado, type PoliticaFrescor } from "../governance/estadoDado.js";
import type { MainMetric, MetricWindow, SinaisEntrega } from "./portfolio.metric.js";

export const CHAVE_POLITICA_FRESCOR = "frescor.limiares";
const CLASSES: ClasseDado[] = ["insights", "leads", "organico"];
export const NOME_CLASSE: Record<ClasseDado, string> = { insights: "anúncios", leads: "leads", organico: "Instagram" };

/** Valor gravado → política em ms. Classe cadastrada com número inválido vira `politica_invalida`. */
export function lerPoliticaFrescor(valor: unknown): PoliticaFrescor {
  const out: PoliticaFrescor = {};
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) return out;
  for (const classe of CLASSES) {
    const v = (valor as Record<string, unknown>)[classe];
    if (v === undefined) continue;
    const h = v && typeof v === "object" ? (v as { maxIdadeHoras?: unknown }).maxIdadeHoras : undefined;
    out[classe] = { maxIdadeMs: typeof h === "number" && h > 0 ? h * 3_600_000 : NaN };
  }
  return out;
}

export async function carregarPoliticaFrescor(organizationId: string): Promise<PoliticaFrescor> {
  const row = await prisma.appSetting.findUnique({
    where: { organizationId_key: { organizationId, key: CHAVE_POLITICA_FRESCOR } },
    select: { value: true },
  });
  return lerPoliticaFrescor(row?.value);
}

/** Uma conta ou perfil que deveria ser coletado. */
export interface Fonte {
  ultimoSync: Date | null;
  /** A última coleta terminou em erro. */
  erro: boolean;
  /** A última coleta trouxe só parte dos dados. */
  parcial?: boolean;
  /** Não há resultado de coleta registrado: o carimbo sozinho não prova zero. */
  semResultado?: boolean;
}

/**
 * Último resultado terminado por cliente, conta e classe, numa consulta só (LATERAL pelo índice
 * client_id, ad_account_id, job, started_at). Sem corte global: o volume de um cliente não esconde
 * o de outro. Chave do mapa: `cliente|conta|classe`.
 */
export async function carregarUltimasColetas(pares: Array<{ clientId: string; adAccountId: string }>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!pares.length) return out;
  const clientes = pares.map((p) => p.clientId);
  const contas = pares.map((p) => p.adAccountId);
  const rows = await prisma.$queryRaw<Array<{ clientId: string; adAccountId: string; classe: ClasseDado; status: string }>>`
    SELECT p.client_id AS "clientId", p.ad_account_id AS "adAccountId", j.classe, r.status
    FROM unnest(${clientes}::text[], ${contas}::text[]) AS p(client_id, ad_account_id)
    CROSS JOIN (VALUES ('leads', 'leads'), ('insights', 'insights'), ('insights', 'backfill')) AS j(classe, job)
    CROSS JOIN LATERAL (
      SELECT l.status, l.started_at FROM ads_sync_log l
      WHERE l.client_id = p.client_id AND l.ad_account_id = p.ad_account_id AND l.job = j.job AND l.status <> 'rodando'
      ORDER BY l.started_at DESC LIMIT 1
    ) r
    ORDER BY r.started_at DESC`;
  for (const r of rows) {
    const k = `${r.clientId}|${r.adAccountId}|${r.classe}`;
    if (!out.has(k)) out.set(k, r.status);
  }
  return out;
}
export type Fontes = Partial<Record<ClasseDado, Fonte[]>>;

export interface Contexto {
  politica: PoliticaFrescor;
  agora: Date;
  /** Cliente pausado ou cancelado: não se espera coleta. */
  pausado: boolean;
}

export interface EstadoClasse {
  estado: EstadoDado["estado"];
  /** Coleta mais antiga entre as fontes; null = alguma nunca sincronizou. */
  asOf: string | null;
  motivo?: string;
  parcial?: true;
}
export interface EstadoCartao {
  pior: EstadoDado["estado"];
  porClasse: Partial<Record<ClasseDado, EstadoClasse>>;
}

/** Maior = pior. PAUSADO só aparece quando todas as fontes estão pausadas (a pausa é do cliente). */
const GRAVIDADE: Record<EstadoDado["estado"], number> = {
  ERRO_COLETA: 6, SEM_DADOS: 5, DESATUALIZADO: 4, NAO_AVALIADO: 3, ZERO: 2, OK: 1, PAUSADO: 0,
};

/** Erro e "nunca sincronizou" são fatos: valem mesmo sem política cadastrada. */
function estadoFonte(classe: ClasseDado, f: Fonte, valor: number | null, ctx: Contexto): EstadoDado {
  if (!ctx.pausado) {
    if (f.erro) return { estado: "ERRO_COLETA" };
    if (!f.ultimoSync) return { estado: "SEM_DADOS" };
  }
  const s = estadoDado({ classe, agora: ctx.agora, politica: ctx.politica, ultimoSync: f.ultimoSync, valor, pausado: ctx.pausado });
  return s.estado === "ZERO" && f.semResultado ? { estado: "NAO_AVALIADO", motivo: "sem_resultado_coleta" as MotivoNaoAvaliado } : s;
}

export function estadoClasse(classe: ClasseDado, fontes: Fonte[] | undefined, valor: number | null, ctx: Contexto): EstadoClasse {
  if (!fontes?.length) return { estado: ctx.pausado ? "PAUSADO" : "SEM_DADOS", asOf: null };
  const pior = fontes
    .map((f) => estadoFonte(classe, f, valor, ctx))
    .reduce((a, b) => (GRAVIDADE[b.estado] > GRAVIDADE[a.estado] ? b : a));
  const datas = fontes.map((f) => f.ultimoSync?.getTime() ?? null);
  const asOf = datas.every((d): d is number => d != null) ? new Date(Math.min(...datas)).toISOString() : null;
  return { estado: pior.estado, asOf, ...("motivo" in pior ? { motivo: pior.motivo } : {}) };
}

/** Classes que nunca sincronizaram e classes acima do limiar, para os alertas do cartão. */
export function problemasDeFrescor(fontes: Fontes, ctx: Contexto) {
  const nunca: ClasseDado[] = [];
  const velhas: Array<{ classe: ClasseDado; maxIdadeMs: number }> = [];
  if (ctx.pausado) return { nunca, velhas };
  for (const classe of CLASSES) {
    const fs = fontes[classe] ?? [];
    if (fs.some((f) => !f.ultimoSync)) nunca.push(classe);
    // erro já vira SYNC_ERROR; aqui só a idade
    for (const f of fs) {
      const s = estadoDado({ classe, agora: ctx.agora, politica: ctx.politica, ultimoSync: f.ultimoSync });
      if (s.estado === "DESATUALIZADO") {
        velhas.push({ classe, maxIdadeMs: s.maxIdadeMs });
        break;
      }
    }
  }
  return { nunca, velhas };
}

type JanelaComEstado = MetricWindow & { estado: Pick<EstadoClasse, "estado" | "motivo"> };

/**
 * Anota semana e mês com o estado do dado. Gasto zero medido com campanha que deveria entregar
 * deixa de ser "sem_dados" (cinza, "sem investimento") e vira "atencao".
 */
function anotarMetrica(m: MainMetric, fontes: Fontes, sinais: SinaisEntrega, ctx: Contexto): MainMetric {
  const seguidores = m.tipo === null;
  const janela = (w: MetricWindow, gastoTotal: number): JanelaComEstado => {
    const valor = seguidores ? (w.status === "sem_dados" ? null : w.resultados) : w.investimento;
    const classe: ClasseDado = seguidores ? "organico" : "insights";
    const { estado, motivo } = estadoClasse(classe, fontes[classe], valor, ctx);
    const semEntrega = !seguidores && estado === "ZERO" && w.status === "sem_dados" && gastoTotal === 0 && sinais.entregaEsperada;
    return { ...w, ...(semEntrega ? { status: "atencao" as const } : {}), estado: { estado, ...(motivo ? { motivo } : {}) } };
  };
  return { ...m, semana: janela(m.semana, sinais.gastoSemana), mes: m.mes ? janela(m.mes, sinais.gastoMes) : null };
}

/** Acréscimos do cartão de um cliente: estado por classe, leads de 24 h com null e métrica anotada. */
export function estadosDoCliente(e: {
  fontes: Fontes;
  leads24h: number;
  metrica: MainMetric | null;
  sinais: SinaisEntrega | null;
  ctx: Contexto;
}): { estadoDado: EstadoCartao; leads24hValor: number | null; mainMetric: MainMetric | null } {
  const { fontes, leads24h, ctx } = e;
  const mainMetric = e.metrica && e.sinais ? anotarMetrica(e.metrica, fontes, e.sinais, ctx) : e.metrica;
  const seguidores = e.metrica?.tipo === null ? e.metrica.semana : null;
  // Sem número medido para a classe, `1` avalia só o frescor.
  const valores: Record<ClasseDado, number | null> = {
    insights: e.metrica && e.metrica.tipo !== null && e.sinais ? e.sinais.gastoSemana : 1,
    leads: leads24h,
    organico: seguidores ? (seguidores.status === "sem_dados" ? null : seguidores.resultados) : 1,
  };
  const porClasse: EstadoCartao["porClasse"] = {};
  for (const classe of CLASSES) {
    const fs = fontes[classe];
    if (!fs?.length) continue;
    const s = estadoClasse(classe, fs, valores[classe], ctx);
    if (fs.some((f) => f.parcial)) {
      s.parcial = true;
      // coleta incompleta de leads não prova zero
      if (classe === "leads" && s.estado === "ZERO") s.estado = "ERRO_COLETA";
    }
    porClasse[classe] = s;
  }
  const lista = Object.values(porClasse).map((c) => c.estado);
  const pior = lista.length
    ? lista.reduce((a, b) => (GRAVIDADE[b] > GRAVIDADE[a] ? b : a))
    : ctx.pausado ? "PAUSADO" : "SEM_DADOS";
  // Lead recebido é fato; zero só com a coleta em dia.
  const leads24hValor = leads24h > 0 ? leads24h : porClasse.leads?.estado === "ZERO" ? 0 : null;
  return { estadoDado: { pior, porClasse }, leads24hValor, mainMetric };
}
