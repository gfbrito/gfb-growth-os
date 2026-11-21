/**
 * Payload final do relatório = dados (report.builder) + comentários por seção + configuração do cliente.
 * composePayload é puro (testado); getReportPayload faz o I/O e aceita o builder injetado.
 *
 * Regras:
 * - seções visíveis = as escolhidas na config ∩ as que têm dado no mês (dado null ou lista vazia some);
 * - quem não edita (CLIENT e link público) não recebe o dado das seções escondidas nem os comentários
 *   delas; com layout do construtor, o que vale é o que o layout usa;
 * - autor do comentário: só o nome (nunca e-mail).
 */
import { prisma } from "../../services/prisma.js";
import { buildReportData } from "./report.builder.js";
import { configFromRow, notasDoLayout, secoesDoLayout, isSecao } from "./report.config.js";
import { SECOES, type ReportConfig, type ReportData, type ReportNote, type ReportPayload, type SecaoKey } from "./report.types.js";

export type Builder = (clientId: string, mes: string) => Promise<ReportData>;

export interface NoteRow {
  secao: string;
  texto: string;
  autor: string | null;
  updatedAt: Date;
}

/** Seções com dado no mês. */
export function secoesComDado(d: ReportData): Set<SecaoKey> {
  const s = new Set<SecaoKey>();
  if (d.resumo && (d.resumo.metricas.length || d.resumo.destaques.length)) s.add("resumo");
  if (d.metas && d.metas.itens.length) s.add("metas");
  if (d.vendas) s.add("vendas");
  if (d.trafego) s.add("trafego");
  if (d.funil && d.funil.etapas.length) s.add("funil");
  if (d.instagram && d.instagram.contas.length) s.add("instagram");
  if (d.linha_do_tempo?.length) s.add("linha_do_tempo");
  if (d.entregas?.length) s.add("entregas");
  return s;
}

const safeAuthor = (a: string | null) => (a && !a.includes("@") ? a : null);

/** Apaga o dado de uma seção (forma que o contrato aceita: null ou lista vazia). */
function blank(d: ReportData, s: SecaoKey): void {
  switch (s) {
    case "resumo":
      d.resumo = { metricas: [], destaques: [] };
      break;
    case "metas":
      d.metas = { itens: [] };
      break;
    case "vendas":
    case "trafego":
    case "funil":
    case "instagram":
      d[s] = null;
      break;
    case "linha_do_tempo":
    case "entregas":
      d[s] = [];
      break;
  }
}

export function composePayload(data: ReportData, notes: NoteRow[], config: ReportConfig, podeEditar: boolean): ReportPayload {
  const d: ReportData = { ...data };
  const disponiveis = secoesComDado(data);
  const escolhidas = new Set(config.secoes_visiveis);
  const secoes_visiveis = SECOES.filter((s) => escolhidas.has(s) && disponiveis.has(s));

  const notas: ReportPayload["notas"] = {};
  for (const n of notes) {
    if (n.secao !== "geral" && !isSecao(n.secao)) continue;
    const note: ReportNote = { texto: n.texto, autor: safeAuthor(n.autor), atualizado_em: n.updatedAt.toISOString() };
    notas[n.secao as SecaoKey | "geral"] = note;
  }

  if (!podeEditar) {
    const usadas = config.layout ? secoesDoLayout(config.layout) : new Set(secoes_visiveis);
    for (const s of SECOES) if (!usadas.has(s)) blank(d, s);
    const notasUsadas: Set<SecaoKey | "geral"> = config.layout ? notasDoLayout(config.layout) : new Set<SecaoKey | "geral">(["geral", ...secoes_visiveis]);
    for (const k of Object.keys(notas) as (SecaoKey | "geral")[]) if (!notasUsadas.has(k)) delete notas[k];
  }

  return { ...d, secoes_visiveis, notas, pode_editar: podeEditar, layout: config.layout };
}

export async function loadReportConfig(clientId: string): Promise<ReportConfig> {
  const row = await prisma.clientReportConfig.findUnique({ where: { clientId } });
  return configFromRow(row);
}

export async function getReportPayload(
  clientId: string,
  mes: string,
  opts: { podeEditar: boolean },
  deps: { build?: Builder } = {},
): Promise<ReportPayload> {
  const build = deps.build ?? buildReportData;
  const [data, notes, config] = await Promise.all([
    build(clientId, mes),
    prisma.clientReportNote.findMany({ where: { clientId, mes }, select: { secao: true, texto: true, autor: true, updatedAt: true } }),
    loadReportConfig(clientId),
  ]);
  return composePayload(data, notes, config, opts.podeEditar);
}
