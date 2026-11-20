/**
 * Os 16 alertas do "Atenção agora" (§4.1). Função pura: recebe tudo já carregado.
 * Ordenação: gravidade, depois impacto (investimento envolvido).
 */

import type { AlertaDTO, AlertasResponse, Gravidade, ResultType, ResultadoInfo, RitmoDTO, Nivel, FadigaStatus } from "./traffic.types.js";
import { ratio, resultsOf, isAwarenessObjective, costPerResult } from "./traffic.metrics.js";
import type { Sums } from "./traffic.metrics.js";

export interface AlertCampaign { id: string; name: string; effectiveStatus: string | null; status: string | null; objective: string | null; dailyBudget: number | null; lifetimeBudget: number | null; startTime: string | null; stopTime: string | null; tipo: ResultType }
export interface AlertAdset { id: string; campaignId: string; name: string; effectiveStatus: string | null; status: string | null; dailyBudget: number | null; lifetimeBudget: number | null; learningStage: string | null }
export interface AlertAd { id: string; campaignId: string; adsetId: string; name: string; effectiveStatus: string | null; status: string | null; creativeKey: string | null }
export interface AlertCreative { key: string; nome: string; isDynamic: boolean; assetCount: number; fadiga: FadigaStatus | null; fadigaMotivo: string | null }

export interface AlertInput {
  now: string; // ISO
  hourBRT: number;
  diaDoMes: number;
  moeda: string;
  resultado: ResultadoInfo;
  account: { accountStatus: number | null; disableReason: number | null; spendCap: number | null; amountSpent: number | null } | null;
  campaigns: AlertCampaign[];
  adsets: AlertAdset[];
  ads: AlertAd[];
  creatives: AlertCreative[];
  /** últimos 7 dias completos (até ontem) */
  adset7: Map<string, Sums>;
  ad7: Map<string, Sums>;
  account7: Sums | null; // só campanhas do tipo principal
  adsetReach7: Map<string, number> | null; // null = indisponível
  /** impressões ontem por campanha; hoje ao vivo por campanha (null = ao vivo indisponível) */
  campaignImprYesterday: Map<string, number>;
  campaignImprToday: Map<string, number> | null;
  ritmo: RitmoDTO | null;
  metas: { custo_meta: number | null; verba_mes: number | null; meta_resultados_mes: number | null };
  mes: { projecaoGasto: number | null; projecaoResultados: number | null };
  hasData7: boolean;
}

const GRAV_ORDER: Record<Gravidade, number> = { critico: 0, alto: 1, medio: 2, baixo: 3 };

export const ACCOUNT_STATUS_LABEL: Record<number, string> = {
  1: "Ativa", 2: "Desativada", 3: "Pagamento pendente", 7: "Em análise de risco", 8: "Pagamento pendente de acerto",
  9: "Em período de carência", 100: "Fechamento pendente", 101: "Encerrada", 201: "Qualquer ativa", 202: "Qualquer encerrada",
};
export const DISABLE_REASON_LABEL: Record<number, string> = {
  0: "Nenhum", 1: "Violação de política de integridade de anúncios", 2: "Revisão de política de integridade de anúncios",
  3: "Risco de pagamento", 4: "Conta cinza desativada", 5: "Revisão de anúncios (AFC)", 6: "Integridade do negócio (RAR)",
  7: "Encerramento permanente", 8: "Conta de revendedor não usada", 9: "Conta não usada", 10: "Conta de parceria por risco",
  11: "Revisão da conta de parceria", 12: "Bloqueio de conformidade",
};

export function accountStatusLabel(s: number | null): string {
  if (s == null) return "Desconhecido";
  return ACCOUNT_STATUS_LABEL[s] ?? `Status ${s}`;
}

function money(v: number, moeda: string): string {
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: moeda || "BRL" }).format(v);
  } catch {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
  }
}
function num(v: number, d = 0): string {
  return new Intl.NumberFormat("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
}

const isActive = (s: string | null) => (s ?? "").toUpperCase() === "ACTIVE";
/**
 * Conjunto entregando agora: o effective_status do conjunto já reflete a campanha pausada
 * (CAMPAIGN_PAUSED); a campanha é conferida também caso o conjunto esteja sem status efetivo.
 * Alertas de "o que fazer com este conjunto" ignoram entidades pausadas (P1-13).
 */
const adsetLive = (as: AlertAdset, c: AlertCampaign | undefined) =>
  isActive(as.effectiveStatus ?? as.status) && (!c || isActive(c.effectiveStatus ?? c.status));

interface Draft extends AlertaDTO { impacto: number }

export function evaluateAlerts(inp: AlertInput): AlertasResponse {
  const out: Draft[] = [];
  const puladas: AlertasResponse["regras_puladas"] = [];
  const R = inp.resultado;
  const m = (v: number) => money(v, inp.moeda);
  const ent = (nivel: Nivel, id: string, nome: string) => ({ nivel, id, nome });
  const add = (d: Omit<Draft, "id"> & { idSuffix: string }) => {
    const { idSuffix, ...rest } = d;
    out.push({ ...rest, id: `${d.tipo}:${idSuffix}` });
  };
  const campById = new Map(inp.campaigns.map((c) => [c.id, c]));
  const adsetById = new Map(inp.adsets.map((a) => [a.id, a]));
  const adsetSpend7 = (id: string) => inp.adset7.get(id)?.spend ?? 0;
  const totalSpend7 = [...inp.adset7.values()].reduce((a, s) => a + s.spend, 0);

  // 1 conta_inativa
  if (!inp.account || inp.account.accountStatus == null) {
    puladas.push({ tipo: "conta_inativa", motivo: "Situação da conta ainda não sincronizada." });
  } else if (inp.account.accountStatus !== 1) {
    add({
      tipo: "conta_inativa", idSuffix: "conta", gravidade: "critico", impacto: Infinity,
      titulo: "A conta de anúncios não está ativa",
      descricao: `Situação no Meta: ${accountStatusLabel(inp.account.accountStatus)}${inp.account.disableReason ? ` (${DISABLE_REASON_LABEL[inp.account.disableReason] ?? `motivo ${inp.account.disableReason}`})` : ""}. Nenhum anúncio é veiculado enquanto isso não for resolvido.`,
      acao: "Abra o Gerenciador de Anúncios > Configurações da conta e resolva a pendência (pagamento, análise ou recurso).",
      entidade: ent("conta", "conta", "Conta de anúncios"), valor: accountStatusLabel(inp.account.accountStatus),
    });
  }

  // 2 limite_gasto
  const acc = inp.account;
  if (!acc || acc.spendCap == null || !(acc.spendCap > 0)) {
    puladas.push({ tipo: "limite_gasto", motivo: "A conta não tem limite de gasto definido." });
  } else if (acc.amountSpent != null) {
    const rest = (acc.spendCap - acc.amountSpent) / acc.spendCap;
    if (rest < 0.1) {
      add({
        tipo: "limite_gasto", idSuffix: "conta", gravidade: rest < 0.03 ? "critico" : "alto", impacto: acc.spendCap,
        titulo: "Limite de gasto da conta quase no fim",
        descricao: `Restam ${m(Math.max(0, acc.spendCap - acc.amountSpent))} de um limite de ${m(acc.spendCap)} (${num(Math.max(0, rest * 100), 1)}%). Quando acabar, todos os anúncios param.`,
        acao: "Aumente ou redefina o limite de gasto da conta nas configurações de pagamento.",
        entidade: ent("conta", "conta", "Conta de anúncios"), valor: `${num(Math.max(0, rest * 100), 1)}% restante`,
      });
    }
  }

  // 3 anuncio_reprovado
  for (const ad of inp.ads) {
    const eff = (ad.effectiveStatus ?? "").toUpperCase();
    if (eff !== "DISAPPROVED" && eff !== "WITH_ISSUES") continue;
    const c = campById.get(ad.campaignId);
    const s = adsetById.get(ad.adsetId);
    if (!c || !s || !isActive(c.status) || !isActive(s.status)) continue;
    const reprov = eff === "DISAPPROVED";
    add({
      tipo: "anuncio_reprovado", idSuffix: ad.id, gravidade: "alto", impacto: inp.ad7.get(ad.id)?.spend ?? 0,
      titulo: reprov ? "Anúncio reprovado em campanha ativa" : "Anúncio com problema em campanha ativa",
      descricao: `"${ad.name}" (campanha "${c.name}") está ${reprov ? "reprovado" : "com problema"} e não entrega.`,
      acao: reprov ? "Veja o motivo da reprovação no Gerenciador, corrija o criativo/texto ou peça nova análise." : "Abra o anúncio no Gerenciador e corrija o problema indicado.",
      entidade: ent("anuncio", ad.id, ad.name), valor: reprov ? "Reprovado" : "Com problema",
    });
  }

  // 4 campanha_sem_entrega
  if (!inp.campaignImprToday) {
    puladas.push({ tipo: "campanha_sem_entrega", motivo: "Dados ao vivo de hoje indisponíveis." });
  } else {
    const ontem = new Date(Date.parse(inp.now) - 3 * 3600_000 - 86400_000).toISOString().slice(0, 10);
    for (const c of inp.campaigns) {
      if (!isActive(c.effectiveStatus)) continue;
      if (c.stopTime && Date.parse(c.stopTime) < Date.parse(inp.now)) continue;
      if (c.startTime && c.startTime.slice(0, 10) >= ontem) continue; // começou ontem/hoje
      const adsetBudget = inp.adsets.some((s) => s.campaignId === c.id && isActive(s.effectiveStatus) && ((s.dailyBudget ?? 0) > 0 || (s.lifetimeBudget ?? 0) > 0));
      const budget = (c.dailyBudget ?? 0) > 0 || (c.lifetimeBudget ?? 0) > 0 || adsetBudget;
      if (!budget) continue;
      const imprToday = inp.campaignImprToday.get(c.id) ?? 0;
      const imprY = inp.campaignImprYesterday.get(c.id) ?? 0;
      if (imprToday > 0 || imprY > 0) continue;
      add({
        tipo: "campanha_sem_entrega", idSuffix: c.id, gravidade: "alto", impacto: c.dailyBudget ?? 0,
        titulo: "Campanha ativa sem entrega",
        descricao: `"${c.name}" está ativa e com orçamento, mas não teve nenhuma impressão ontem nem hoje.`,
        acao: "Verifique conjuntos e anúncios (pausados, reprovados, público pequeno demais, lance baixo ou agenda).",
        entidade: ent("campanha", c.id, c.name), valor: "0 impressões",
      });
    }
  }

  // 5 gasto_sem_resultado, 7 conjunto_caro (nível conjunto, por tipo da campanha)
  if (!inp.hasData7) {
    puladas.push({ tipo: "gasto_sem_resultado", motivo: "Sem dados dos últimos 7 dias." });
    puladas.push({ tipo: "conjunto_caro", motivo: "Sem dados dos últimos 7 dias." });
  } else {
    // custo médio por tipo (7 dias)
    const byType = new Map<ResultType, { spend: number; results: number }>();
    for (const [id, s] of inp.adset7) {
      const as = adsetById.get(id);
      const c = as ? campById.get(as.campaignId) : undefined;
      if (!c) continue;
      const t = byType.get(c.tipo) ?? { spend: 0, results: 0 };
      t.spend += s.spend;
      t.results += resultsOf(s, c.tipo);
      byType.set(c.tipo, t);
    }
    const semMedia = new Set<ResultType>();
    for (const [id, s] of inp.adset7) {
      const as = adsetById.get(id);
      const c = as ? campById.get(as.campaignId) : undefined;
      if (!as || !c || !adsetLive(as, c)) continue; // pausado: a média usa o histórico, mas não vira alerta
      const tipoAvg = byType.get(c.tipo)!;
      // custo médio do mesmo tipo (alcance compara só com alcance, em custo por mil)
      const avg = costPerResult(tipoAvg.spend, tipoAvg.results, c.tipo);
      const results = resultsOf(s, c.tipo);
      const usaMeta = c.tipo === R.tipo && inp.metas.custo_meta != null && inp.metas.custo_meta > 0;
      const ref = usaMeta ? inp.metas.custo_meta! : avg;
      if (results === 0) {
        if (ref == null) { semMedia.add(c.tipo); continue; }
        if (s.spend >= 2 * ref && s.spend > 0) {
          add({
            tipo: "gasto_sem_resultado", idSuffix: as.id, gravidade: "alto", impacto: s.spend,
            titulo: `Gastando sem trazer ${tipoLabelPlural(c.tipo)}`,
            descricao: `O conjunto "${as.name}" gastou ${m(s.spend)} nos últimos 7 dias sem nenhum resultado (${usaMeta ? `meta de custo ${m(ref)}` : `custo médio da conta ${m(ref)}`}).`,
            acao: "Pause o conjunto ou revise público, criativos e o destino (formulário, site, WhatsApp).",
            entidade: ent("conjunto", as.id, as.name), valor: m(s.spend),
          });
        }
      } else if (avg != null && s.spend >= 50) {
        const cost = costPerResult(s.spend, results, c.tipo)!;
        if (cost >= 3 * avg) {
          add({
            tipo: "conjunto_caro", idSuffix: as.id, gravidade: "medio", impacto: s.spend,
            titulo: "Conjunto 3× mais caro que a média",
            descricao: `"${as.name}" custou ${m(cost)} por ${labelSing(c.tipo)} nos últimos 7 dias, ${num(cost / avg, 1)}× a média da conta (${m(avg)}).`,
            acao: "Reduza a verba deste conjunto ou teste outro público/criativo.",
            entidade: ent("conjunto", as.id, as.name), valor: m(cost),
          });
        }
      }
    }
    for (const t of semMedia) puladas.push({ tipo: "gasto_sem_resultado", motivo: `Sem resultados de ${tipoLabelPlural(t)} na conta nos últimos 7 dias para calcular o custo médio.` });
  }

  // 6 custo_acima_meta
  if (inp.metas.custo_meta == null || !(inp.metas.custo_meta > 0)) {
    puladas.push({ tipo: "custo_acima_meta", motivo: `Sem meta de ${R.custo_label} definida.` });
  } else if (!inp.account7 || resultsOf(inp.account7, R.tipo) === 0) {
    puladas.push({ tipo: "custo_acima_meta", motivo: "Sem resultados nos últimos 7 dias." });
  } else {
    const cost = costPerResult(inp.account7.spend, resultsOf(inp.account7, R.tipo), R.tipo)!;
    const meta = inp.metas.custo_meta;
    if (cost > meta * 1.2) {
      add({
        tipo: "custo_acima_meta", idSuffix: "conta", gravidade: cost > meta * 1.5 ? "alto" : "medio", impacto: inp.account7.spend,
        titulo: `${R.custo_label} acima da meta`,
        descricao: `${R.custo_label} dos últimos 7 dias: ${m(cost)}, ${num((cost / meta - 1) * 100, 0)}% acima da meta de ${m(meta)}.`,
        acao: "Veja a decomposição do custo (CPM, CTR ou conversão) e corte os conjuntos mais caros.",
        entidade: ent("conta", "conta", "Conta de anúncios"), valor: m(cost),
      });
    }
  }

  // criativos com ao menos um anúncio entregando (fadiga, muitos vídeos)
  const activeKeys = new Set(inp.ads.filter((a) => isActive(a.effectiveStatus) && a.creativeKey).map((a) => a.creativeKey!));

  // 9 fadiga
  const creativeSpend7 = new Map<string, number>();
  const creativeResults7 = new Map<string, number>();
  for (const ad of inp.ads) {
    if (!ad.creativeKey) continue;
    const s = inp.ad7.get(ad.id);
    if (!s) continue;
    creativeSpend7.set(ad.creativeKey, (creativeSpend7.get(ad.creativeKey) ?? 0) + s.spend);
    creativeResults7.set(ad.creativeKey, (creativeResults7.get(ad.creativeKey) ?? 0) + resultsOf(s, R.tipo));
  }
  for (const cr of inp.creatives) {
    if (cr.fadiga !== "fadiga" || !activeKeys.has(cr.key)) continue;
    const sp = creativeSpend7.get(cr.key) ?? 0;
    if (!(sp > 0)) continue;
    add({
      tipo: "fadiga", idSuffix: cr.key, gravidade: "medio", impacto: sp,
      titulo: "Sinal de fadiga no criativo",
      descricao: cr.fadigaMotivo ?? `O criativo "${cr.nome}" mostra queda de CTR com frequência subindo.`,
      acao: "Prepare um criativo novo para substituir este, ou reduza a verba dos conjuntos onde ele roda.",
      entidade: ent("criativo", cr.key, cr.nome), valor: m(sp),
    });
  }

  // 10 publico_saturado
  if (!inp.adsetReach7) {
    puladas.push({ tipo: "publico_saturado", motivo: "Alcance por conjunto dos últimos 7 dias indisponível." });
  } else {
    for (const [id, s] of inp.adset7) {
      const as = adsetById.get(id);
      const c = as ? campById.get(as.campaignId) : undefined;
      if (!as || !c || !(s.spend > 0) || !adsetLive(as, c)) continue;
      const reach = inp.adsetReach7.get(id);
      if (!reach) continue;
      const freq = s.impressions / reach;
      const aware = isAwarenessObjective(c.objective);
      if (!aware && !["cliques", "leads", "mensagens"].includes(c.tipo)) continue;
      const lim = aware ? 5 : 3.5;
      if (freq >= lim) {
        add({
          tipo: "publico_saturado", idSuffix: id, gravidade: "medio", impacto: s.spend,
          titulo: "Público saturado",
          descricao: `"${as.name}" teve frequência de ${num(freq, 1)} nos últimos 7 dias (limite ${num(lim, 1)}): as mesmas pessoas estão vendo o anúncio muitas vezes.`,
          acao: "Amplie o público, troque os criativos ou reduza a verba deste conjunto.",
          entidade: ent("conjunto", id, as.name), valor: num(freq, 1),
        });
      }
    }
  }

  // 11 aprendizado_limitado
  for (const as of inp.adsets) {
    if (as.learningStage !== "FAIL" || !adsetLive(as, campById.get(as.campaignId))) continue;
    const sp = adsetSpend7(as.id);
    if (!(sp > 0)) continue;
    const share = totalSpend7 > 0 ? (sp / totalSpend7) * 100 : 0;
    add({
      tipo: "aprendizado_limitado", idSuffix: as.id, gravidade: "medio", impacto: sp,
      titulo: "Verba em aprendizado limitado",
      descricao: `"${as.name}" está em aprendizado limitado e recebeu ${m(sp)} (${num(share, 0)}% da verba dos últimos 7 dias). O Meta não está conseguindo otimizar a entrega.`,
      acao: "Junte conjuntos parecidos, amplie o público ou aumente a verba para sair do aprendizado limitado.",
      entidade: ent("conjunto", as.id, as.name), valor: `${num(share, 0)}% da verba`,
    });
  }

  // 12 dependencia_criativo
  const totalRes7 = [...creativeResults7.values()].reduce((a, b) => a + b, 0);
  if (totalRes7 < 10) {
    puladas.push({ tipo: "dependencia_criativo", motivo: `Menos de 10 ${R.label.toLowerCase()} nos últimos 7 dias.` });
  } else {
    for (const [key, r] of creativeResults7) {
      if (r / totalRes7 > 0.6) {
        const cr = inp.creatives.find((x) => x.key === key);
        const nome = cr?.nome ?? key;
        add({
          tipo: "dependencia_criativo", idSuffix: key, gravidade: "baixo", impacto: creativeSpend7.get(key) ?? 0,
          titulo: "Dependência de um criativo",
          descricao: `Um único criativo trouxe ${num((r / totalRes7) * 100, 0)}% dos ${R.label.toLowerCase()} dos últimos 7 dias. Se ele cansar, o resultado cai junto.`,
          acao: "Suba novos criativos para testar e diminuir o risco.",
          entidade: ent("criativo", key, nome), valor: `${num((r / totalRes7) * 100, 0)}%`,
        });
      }
    }
  }

  // 13 criativo_muitos_videos
  for (const cr of inp.creatives) {
    if (!cr.isDynamic || cr.assetCount < 6 || !activeKeys.has(cr.key)) continue;
    add({
      tipo: "criativo_muitos_videos", idSuffix: cr.key, gravidade: "baixo", impacto: creativeSpend7.get(cr.key) ?? 0,
      titulo: "Criativo juntando vídeos demais",
      descricao: `Um anúncio ativo usa um criativo dinâmico com ${cr.assetCount} mídias. Os números ficam misturados e não dá para saber qual vídeo ou imagem funciona.`,
      acao: "Separe as mídias em anúncios próprios (ou no máximo 5 por criativo) para medir cada uma.",
      entidade: ent("criativo", cr.key, cr.nome), valor: `${cr.assetCount} mídias`,
    });
  }

  // 14 entrega_abaixo_hoje
  if (!inp.ritmo) puladas.push({ tipo: "entrega_abaixo_hoje", motivo: "Dados ao vivo de hoje indisponíveis." });
  else if (inp.ritmo.status === "sem_orcamento") puladas.push({ tipo: "entrega_abaixo_hoje", motivo: "Sem orçamento diário ativo." });
  else if (inp.ritmo.status === "atrasado" && inp.hourBRT >= 14) {
    add({
      tipo: "entrega_abaixo_hoje", idSuffix: "conta", gravidade: "medio", impacto: inp.ritmo.orcamento_diario_ativo ?? 0,
      titulo: "Entrega abaixo do orçamento hoje",
      descricao: inp.ritmo.texto,
      acao: "Confira se há conjuntos limitados por público, lance ou reprovação; a verba de hoje pode não ser usada.",
      entidade: ent("conta", "conta", "Conta de anúncios"), valor: inp.ritmo.pct_gasto != null ? `${num(inp.ritmo.pct_gasto, 0)}% gasto` : null,
    });
  }

  // 15/16 verba do mês
  const verba = inp.metas.verba_mes;
  if (verba == null || !(verba > 0)) {
    puladas.push({ tipo: "vai_passar_verba", motivo: "Sem verba do mês definida." });
    puladas.push({ tipo: "abaixo_verba", motivo: "Sem verba do mês definida." });
  } else if (inp.mes.projecaoGasto == null) {
    puladas.push({ tipo: "vai_passar_verba", motivo: "Projeção do mês disponível a partir do dia 2." });
    puladas.push({ tipo: "abaixo_verba", motivo: "Projeção do mês disponível a partir do dia 2." });
  } else {
    const p = inp.mes.projecaoGasto;
    if (p > verba * 1.05) {
      add({
        tipo: "vai_passar_verba", idSuffix: "conta", gravidade: "alto", impacto: p,
        titulo: "Vai passar da verba do mês",
        descricao: `No ritmo atual o mês fecha em ${m(p)}, ${num((p / verba - 1) * 100, 0)}% acima da verba de ${m(verba)}.`,
        acao: "Reduza os orçamentos diários para fechar o mês dentro da verba.",
        entidade: ent("conta", "conta", "Conta de anúncios"), valor: m(p),
      });
    }
    if (inp.diaDoMes <= 7) puladas.push({ tipo: "abaixo_verba", motivo: "Avaliado a partir do dia 8 do mês." });
    else if (p < verba * 0.85 && (p <= 0 || inp.ritmo?.status === "sem_orcamento")) {
      // nothing delivering: "raise budgets" would be wrong advice
      add({
        tipo: "abaixo_verba", idSuffix: "conta", gravidade: "medio", impacto: verba - p,
        titulo: "Verba do mês sem veiculação",
        descricao: p > 0
          ? `Nada está veiculando agora; no ritmo do mês ele fecha em ${m(p)}, ${num((1 - p / verba) * 100, 0)}% abaixo da verba de ${m(verba)}.`
          : `Nenhum gasto no mês até ontem, com verba planejada de ${m(verba)}.`,
        acao: "Ative as campanhas planejadas ou, se a conta está parada de propósito, apague a verba do mês em Configurações.",
        entidade: ent("conta", "conta", "Conta de anúncios"), valor: m(p),
      });
    } else if (p < verba * 0.85) {
      add({
        tipo: "abaixo_verba", idSuffix: "conta", gravidade: "baixo", impacto: verba - p,
        titulo: "Gastando abaixo da verba do mês",
        descricao: `No ritmo atual o mês fecha em ${m(p)}, ${num((1 - p / verba) * 100, 0)}% abaixo da verba de ${m(verba)}.`,
        acao: "Se o resultado está bom, aumente os orçamentos para usar a verba planejada.",
        entidade: ent("conta", "conta", "Conta de anúncios"), valor: m(p),
      });
    }
  }

  // 17 abaixo_meta_resultados
  const metaRes = inp.metas.meta_resultados_mes;
  if (metaRes == null || !(metaRes > 0)) puladas.push({ tipo: "abaixo_meta_resultados", motivo: `Sem meta de ${R.label.toLowerCase()} do mês definida.` });
  else if (inp.diaDoMes <= 7) puladas.push({ tipo: "abaixo_meta_resultados", motivo: "Avaliado a partir do dia 8 do mês." });
  else if (inp.mes.projecaoResultados == null) puladas.push({ tipo: "abaixo_meta_resultados", motivo: "Projeção indisponível." });
  else if (inp.mes.projecaoResultados < metaRes * 0.9) {
    const p = inp.mes.projecaoResultados;
    add({
      tipo: "abaixo_meta_resultados", idSuffix: "conta", gravidade: "medio", impacto: metaRes - p,
      titulo: `Abaixo da meta de ${R.label.toLowerCase()} do mês`,
      descricao: `No ritmo atual o mês fecha com cerca de ${num(p, 0)} ${R.label.toLowerCase()}, abaixo da meta de ${num(metaRes, 0)}.`,
      acao: "Reforce a verba nos conjuntos com melhor custo ou suba novos criativos.",
      entidade: ent("conta", "conta", "Conta de anúncios"), valor: num(p, 0),
    });
  }

  out.sort((a, b) => GRAV_ORDER[a.gravidade] - GRAV_ORDER[b.gravidade] || b.impacto - a.impacto || a.id.localeCompare(b.id));
  const alertas: AlertaDTO[] = out.map(({ impacto: _i, ...a }) => a);
  return { alertas, avaliado_em: inp.now, regras_puladas: puladas };
}

function tipoLabelPlural(t: ResultType): string {
  return { leads: "leads", mensagens: "conversas", compras: "compras", cadastros: "cadastros", cliques: "cliques", alcance: "alcance" }[t];
}
function labelSing(t: ResultType): string {
  return { leads: "lead", mensagens: "conversa", compras: "compra", cadastros: "cadastro", cliques: "clique", alcance: "mil pessoas alcançadas" }[t];
}
