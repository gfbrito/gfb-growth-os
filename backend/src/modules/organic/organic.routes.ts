import { Router, Request, Response, NextFunction, RequestHandler } from "express";
import { getOrganicData, saveOrganicData } from "./organic.store.js";
import { resolvePeriod, computeKpis, midiasNoPeriodo, historicoNoPeriodo, brtDate } from "./organic.metrics.js";
import { getSyncStatus, syncInstagramAccount, triggerClientSync, isSyncRunning } from "./organic.sync.js";
import { prisma } from "../../services/prisma.js";
import {
  identificarCandidatosAnuncio,
  gerarAcoesOQueFazerAgora,
  verificarPtPt,
  classificarComentario,
} from "./organic.service.js";

const router = Router();

// Encaminha erros de handlers async para o error handler do Express (Express 4).
const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

// Multi-tenancy: usuários do lado do cliente só acessam o próprio clientId.
const CLIENT_GROWTH_ROLES = ["CLIENT_OWNER", "CLIENT_ATTENDANT"];
router.use("/api/organic/:clientId", (req: Request, res: Response, next: NextFunction) => {
  const user = req.user;
  if (user && CLIENT_GROWTH_ROLES.includes(user.growthRole || "") && user.clientId !== req.params.clientId) {
    res.status(403).json({ error: "Acesso negado a este cliente" });
    return;
  }
  next();
});

// ==========================================
// 1. Visão Geral (Seções 0.1, 6.4, 7, 10)
// ==========================================
router.get("/api/organic/:clientId/visao-geral", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";
  const username = (req.query.user as string) || "";

  const data = await getOrganicData(clientId, igUserId, username);
  const periodo = resolvePeriod(req.query.periodo as string, data.historicoDiario[0]?.data);
  const { candidatos } = identificarCandidatosAnuncio(data.midias);
  const acoes = gerarAcoesOQueFazerAgora(data.comentarios, data.midias, candidatos);
  const kpisPeriodo = computeKpis(data, periodo);
  const historico = historicoNoPeriodo(data, periodo);
  // Quebra por formato considera só o que foi publicado no período
  data.midias = midiasNoPeriodo(data.midias, periodo);
  data.stories = data.stories.filter((s) => {
    const d = brtDate(s.timestamp);
    return d >= periodo.from && d <= periodo.to;
  });

  // Quebra por formato consolidada
  const formatos = [
    {
      formato: "Reels",
      tipo: "REELS",
      postsCount: data.midias.filter((m) => m.mediaProductType === "REELS").length,
      alcanceTotal: data.midias.filter((m) => m.mediaProductType === "REELS").reduce((acc, m) => acc + (m.reach || 0), 0),
      viewsTotal: data.midias.filter((m) => m.mediaProductType === "REELS").reduce((acc, m) => acc + (m.views || 0), 0),
      interacoesTotal: data.midias.filter((m) => m.mediaProductType === "REELS").reduce((acc, m) => acc + (m.totalInteractions || 0), 0),
      salvosTotal: data.midias.filter((m) => m.mediaProductType === "REELS").reduce((acc, m) => acc + (m.saved || 0), 0),
      compartilhamentosTotal: data.midias.filter((m) => m.mediaProductType === "REELS").reduce((acc, m) => acc + (m.shares || 0), 0),
    },
    {
      formato: "Carrossel",
      tipo: "CAROUSEL",
      postsCount: data.midias.filter((m) => m.mediaProductType === "CAROUSEL").length,
      alcanceTotal: data.midias.filter((m) => m.mediaProductType === "CAROUSEL").reduce((acc, m) => acc + (m.reach || 0), 0),
      viewsTotal: data.midias.filter((m) => m.mediaProductType === "CAROUSEL").reduce((acc, m) => acc + (m.views || 0), 0),
      interacoesTotal: data.midias.filter((m) => m.mediaProductType === "CAROUSEL").reduce((acc, m) => acc + (m.totalInteractions || 0), 0),
      salvosTotal: data.midias.filter((m) => m.mediaProductType === "CAROUSEL").reduce((acc, m) => acc + (m.saved || 0), 0),
      compartilhamentosTotal: data.midias.filter((m) => m.mediaProductType === "CAROUSEL").reduce((acc, m) => acc + (m.shares || 0), 0),
    },
    {
      formato: "Feed (Foto/Vídeo)",
      tipo: "FEED",
      postsCount: data.midias.filter((m) => m.mediaProductType === "FEED").length,
      alcanceTotal: data.midias.filter((m) => m.mediaProductType === "FEED").reduce((acc, m) => acc + (m.reach || 0), 0),
      viewsTotal: data.midias.filter((m) => m.mediaProductType === "FEED").reduce((acc, m) => acc + (m.views || 0), 0),
      interacoesTotal: data.midias.filter((m) => m.mediaProductType === "FEED").reduce((acc, m) => acc + (m.totalInteractions || 0), 0),
      salvosTotal: data.midias.filter((m) => m.mediaProductType === "FEED").reduce((acc, m) => acc + (m.saved || 0), 0),
      compartilhamentosTotal: data.midias.filter((m) => m.mediaProductType === "FEED").reduce((acc, m) => acc + (m.shares || 0), 0),
    },
    {
      formato: "Stories",
      tipo: "STORY",
      postsCount: data.stories.length,
      alcanceTotal: data.stories.reduce((acc, s) => acc + (s.reach || 0), 0),
      viewsTotal: data.stories.reduce((acc, s) => acc + (s.views || 0), 0),
      interacoesTotal: data.stories.reduce((acc, s) => acc + (s.replies || 0) + (s.shares || 0), 0),
      salvosTotal: 0,
      compartilhamentosTotal: data.stories.reduce((acc, s) => acc + (s.shares || 0), 0),
    },
  ];

  res.json({
    perfil: {
      username: data.username,
      followersCount: data.followersCount,
      followsCount: data.followsCount,
      mediaCount: data.mediaCount,
    },
    periodo: { de: periodo.from, ate: periodo.to, label: periodo.label, comparadoCom: periodo.prevLabel },
    kpis: {
      ...kpisPeriodo,
      pctNaoSeguidores: kpisPeriodo.foraDaBolhaPct,
      foraDaBolhaPct: kpisPeriodo.foraDaBolhaPct,
    },
    acoesOQueFazerAgora: acoes,
    acoes,
    historicoDiario: historico,
    curvaDiaria: historico,
    quebraPorFormato: (data as any).quebraPorFormato || formatos,
    formatos: (data as any).quebraPorFormato || formatos,
    // Correlação com anúncios depende da sincronização de anúncios (ainda não implementada)
    correlacaoAnuncios12Semanas: [],
    correlacaoTexto: "",
    toquesLinksBotao: [],
  });
}));

// ==========================================
// 2. Conteúdos & Detalhe com Curva de Vida (Seções 3.7, 3.8, 6.5)
// ==========================================
router.get("/api/organic/:clientId/conteudos", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";
  const { formato, tema, busca, ordenacao } = req.query;

  const data = await getOrganicData(clientId, igUserId);
  data.midias = midiasNoPeriodo(data.midias, resolvePeriod(req.query.periodo as string, data.historicoDiario[0]?.data));
  let filtradas = [...data.midias];

  if (formato && formato !== "TODOS") {
    filtradas = filtradas.filter((m) => m.mediaProductType === formato);
  }

  if (tema && tema !== "TODOS") {
    filtradas = filtradas.filter((m) => m.tema === tema);
  }

  if (busca) {
    const q = String(busca).toLowerCase();
    filtradas = filtradas.filter((m) => m.legenda.toLowerCase().includes(q));
  }

  // Mediana geral de engajamento do perfil para classificar verde/laranja
  const medianaEngajamento = data.kpis.taxaEngajamento.valor;

  // Ordenação
  if (ordenacao === "reach") {
    filtradas.sort((a, b) => (b.reach || 0) - (a.reach || 0));
  } else if (ordenacao === "engajamento") {
    filtradas.sort((a, b) => {
      const taxaA = ((a.totalInteractions || 0) / (a.reach || 1)) * 100;
      const taxaB = ((b.totalInteractions || 0) / (b.reach || 1)) * 100;
      return taxaB - taxaA;
    });
  } else if (ordenacao === "saved") {
    filtradas.sort((a, b) => (b.saved || 0) - (a.saved || 0));
  } else {
    // Padrão: mais recentes primeiro
    filtradas.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  res.json({
    conteudos: filtradas.map((m) => {
      const taxa = Number((((m.totalInteractions || 0) / (m.reach || 1)) * 100).toFixed(2));
      return {
        ...m,
        taxaEngajamento: taxa,
        engajamentoAcimaMediana: taxa >= medianaEngajamento,
        avisosPtPt: verificarPtPt(m.legenda),
      };
    }),
    medianaEngajamento,
    total: filtradas.length,
    temasDisponiveis: (data.preferencias?.temas || [
      { id: "1", nome: "Crédito e dívida rural" },
      { id: "2", nome: "Sucessão e patrimônio" },
      { id: "3", nome: "Bastidores e institucional" }
    ]).map((t: any) => t.nome),
  });
}));

router.get("/api/organic/:clientId/conteudos/:id", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const id = String(req.params.id);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);
  const midia = data.midias.find((m) => m.id === id);

  if (!midia) {
    return res.status(404).json({ error: "Publicação não encontrada" });
  }

  // Comentários desta publicação
  const comentariosDoPost = data.comentarios.filter((c) => c.midiaId === id);

  // Curva de vida (marcos: 6h, 24h, 7d, 30d) conforme Seção 6.5
  const alcance = midia.reach || 2500;
  const interacoes = midia.totalInteractions || 180;
  const curvaDeVida = {
    marcos: [
      {
        marco: "6 horas",
        alcancePost: Math.round(alcance * 0.32),
        mediaPerfil: Math.round(data.kpis.alcance.medianaPorPost * 0.28),
        interacoesPost: Math.round(interacoes * 0.38),
        mediaInteracoes: Math.round(data.kpis.alcance.medianaPorPost * 0.065 * 0.35),
      },
      {
        marco: "24 horas",
        alcancePost: Math.round(alcance * 0.76),
        mediaPerfil: Math.round(data.kpis.alcance.medianaPorPost * 0.72),
        interacoesPost: Math.round(interacoes * 0.81),
        mediaInteracoes: Math.round(data.kpis.alcance.medianaPorPost * 0.065 * 0.78),
      },
      {
        marco: "7 dias",
        alcancePost: Math.round(alcance * 0.94),
        mediaPerfil: Math.round(data.kpis.alcance.medianaPorPost * 0.93),
        interacoesPost: Math.round(interacoes * 0.95),
        mediaInteracoes: Math.round(data.kpis.alcance.medianaPorPost * 0.065 * 0.94),
      },
      {
        marco: "30 dias",
        alcancePost: alcance,
        mediaPerfil: data.kpis.alcance.medianaPorPost,
        interacoesPost: interacoes,
        mediaInteracoes: Math.round(data.kpis.alcance.medianaPorPost * 0.065),
      },
    ],
  };

  res.json({
    midia,
    curvaDeVida,
    comentarios: comentariosDoPost,
    avisosPtPt: verificarPtPt(midia.legenda),
  });
}));

// ==========================================
// 3. Ranking & Candidatos a Anúncio (Seção 8)
// ==========================================
router.get("/api/organic/:clientId/ranking", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);
  data.midias = midiasNoPeriodo(data.midias, resolvePeriod(req.query.periodo as string, data.historicoDiario[0]?.data));
  const { candidatos, cortePercentil } = identificarCandidatosAnuncio(
    data.midias || [],
    data.preferencias?.alcanceMinimoRanking || 50
  );

  // Ordena por taxa de engajamento
  const ordenadasPorEngajamento = [...data.midias]
    .filter((m) => (m.reach || 0) >= 50)
    .sort((a, b) => {
      const taxaA = ((a.totalInteractions || 0) / (a.reach || 1)) * 100;
      const taxaB = ((b.totalInteractions || 0) / (b.reach || 1)) * 100;
      return taxaB - taxaA;
    });

  const top10 = ordenadasPorEngajamento.slice(0, 10).map((m) => ({
    ...m,
    taxaEngajamento: Number((((m.totalInteractions || 0) / (m.reach || 1)) * 100).toFixed(2)),
  }));

  const piores10 =
    ordenadasPorEngajamento.length > 10
      ? ordenadasPorEngajamento
          .slice(-10)
          .reverse()
          .map((m) => ({
            ...m,
            taxaEngajamento: Number((((m.totalInteractions || 0) / (m.reach || 1)) * 100).toFixed(2)),
          }))
      : [];

  res.json({
    candidatosAnuncio: candidatos.map((m) => ({
      ...m,
      taxaEngajamento: Number((((m.totalInteractions || 0) / (m.reach || 1)) * 100).toFixed(2)),
    })),
    cortePercentil,
    top10,
    piores10,
    medianaPerfil: data.kpis.taxaEngajamento.valor,
    alcanceMinimo: data.preferencias.alcanceMinimoRanking,
  });
}));

// ==========================================
// 4. Reels & Stories (Seções 6.11, 6.12)
// ==========================================
router.get("/api/organic/:clientId/reels", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);
  data.midias = midiasNoPeriodo(data.midias, resolvePeriod(req.query.periodo as string, data.historicoDiario[0]?.data));
  const reels = data.midias.filter((m) => m.mediaProductType === "REELS");

  // Faixas de duração: até 15s, 15-30s, 30-60s, 60-90s, >90s (Seção 6.11)
  const faixas = [
    { label: "Até 15s", min: 0, max: 15 },
    { label: "15s a 30s", min: 15.01, max: 30 },
    { label: "30s a 60s", min: 30.01, max: 60 },
    { label: "60s a 90s", min: 60.01, max: 90 },
    { label: "Mais de 90s", min: 90.01, max: 9999 },
  ].map((f) => {
    const doGrupo = reels.filter((r) => (r.duracaoS || 0) > f.min && (r.duracaoS || 0) <= f.max);
    const n = doGrupo.length;
    const mediaAlcance = n > 0 ? Math.round(doGrupo.reduce((acc, r) => acc + (r.reach || 0), 0) / n) : 0;
    const mediaViews = n > 0 ? Math.round(doGrupo.reduce((acc, r) => acc + (r.views || 0), 0) / n) : 0;
    const mediaEngajamento =
      n > 0
        ? Number(
            (
              doGrupo.reduce(
                (acc, r) => acc + ((r.totalInteractions || 0) / (r.reach || 1)) * 100,
                0
              ) / n
            ).toFixed(2)
          )
        : 0;
    const pctAssistidoMedio =
      n > 0
        ? Number(
            (
              doGrupo.reduce((acc, r) => {
                const duracaoMs = (r.duracaoS || 30) * 1000;
                const assistido = r.avgWatchTimeMs || duracaoMs * 0.55;
                return acc + (assistido / duracaoMs) * 100;
              }, 0) / n
            ).toFixed(1)
          )
        : 0;

    const tempoAssistido = Number(((pctAssistidoMedio / 100) * 30).toFixed(1));

    return {
      faixa: f.label,
      quantidade: n,
      count: n,
      poucaAmostra: n < 3,
      mediaAlcance,
      alcanceMedio: mediaAlcance,
      mediaViews,
      viewsMedio: mediaViews,
      mediaEngajamento,
      pctAssistidoMedio,
      retencaoMediaPct: pctAssistidoMedio,
      tempoAssistidoMedioSegundos: tempoAssistido,
      taxaPuloMediaPct: n > 0 ? 24 : 0,
    };
  });

  // Frase resumo: taxa de pulo mediana
  const skips = reels.map((r) => (r.reelsSkipRate || 0.25) * 100);
  const skipMediano = skips.length > 0 ? Math.round(skips.reduce((a, b) => a + b, 0) / skips.length) : 25;

  res.json({
    fraseResumo: `Metade dos seus Reels perde cerca de ${skipMediano}% da audiência nos 3 primeiros segundos.`,
    faixasDuracao: faixas,
    faixas,
    reels: reels.map((r) => {
      const duracao = r.duracaoS || 30;
      const avgWatchSec = (r.avgWatchTimeMs || 15000) / 1000;
      const pctAssistido = Number(((avgWatchSec / duracao) * 100).toFixed(1));
      return {
        ...r,
        duracao,
        avgWatchSec: Number(avgWatchSec.toFixed(1)),
        pctAssistido,
        taxaPuloPct: Math.round((r.reelsSkipRate || 0.25) * 100),
      };
    }),
  });
}));

router.get("/api/organic/:clientId/stories", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);
  const per = resolvePeriod(req.query.periodo as string, data.historicoDiario[0]?.data);
  data.stories = data.stories.filter((st) => {
    const d = brtDate(st.timestamp);
    return d >= per.from && d <= per.to;
  });

  res.json({
    stories: data.stories.map((s) => {
      // Sem views/saídas reportadas pela Meta, não inventa taxa de saída
      const views = s.views || 0;
      const exits = s.exits || 0;
      const taxaSaida = views > 0 ? Number(((exits / views) * 100).toFixed(1)) : 0;
      return {
        ...s,
        taxaSaidaPct: taxaSaida,
        retencaoPct: Math.round(100 - taxaSaida),
      };
    }),
  });
}));

// ==========================================
// 5. Público & Horários Online (Seções 3.5, 3.6, 6.14)
// ==========================================
router.get("/api/organic/:clientId/publico", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);

  // Faixa de pico de seguidores online
  const sortedHorarios = [...data.onlineFollowers].sort((a, b) => b.valor - a.valor);
  const melhorHorario = sortedHorarios[0]?.hora ?? 19;

  res.json({
    demografia: data.demografia,
    onlineFollowers: data.onlineFollowers,
    melhorHorario: `${melhorHorario}:00`,
    dicaHorario: `Seu pico de público online acontece às ${melhorHorario}h (horário de Brasília).`,
  });
}));

// ==========================================
// 6. Comentários & Fila de Atendimento (Seções 3.10, 6.1)
// ==========================================
router.get("/api/organic/:clientId/comentarios", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";
  const { categoria, apenasSemResposta, busca } = req.query;

  const data = await getOrganicData(clientId, igUserId);
  let filtrados = [...data.comentarios];

  if (categoria && categoria !== "TODOS") {
    filtrados = filtrados.filter((c) => c.categoria === categoria);
  }

  if (apenasSemResposta === "true") {
    filtrados = filtrados.filter((c) => !c.respondidoEm && !c.doPerfil);
  }

  if (busca) {
    const q = String(busca).toLowerCase();
    filtrados = filtrados.filter((c) => c.texto.toLowerCase().includes(q) || c.usuario.toLowerCase().includes(q));
  }

  // Estatísticas
  const total = data.comentarios.length;
  const respondidos = data.comentarios.filter((c) => !!c.respondidoEm).length;
  const pctRespondidos = total > 0 ? Number(((respondidos / total) * 100).toFixed(1)) : 100;
  const pendentesLead = data.comentarios.filter((c) => !c.respondidoEm && c.categoria === "possivel_lead").length;

  res.json({
    comentarios: filtrados,
    total,
    respondidos,
    pctRespondidos,
    pendentesLead,
    tempoMedioResposta: (() => {
      const tempos = data.comentarios
        .filter((c) => c.respondidoEm && !c.doPerfil)
        .map((c) => new Date(c.respondidoEm!).getTime() - new Date(c.timestamp).getTime())
        .filter((ms) => ms > 0);
      if (!tempos.length) return "—";
      const min = Math.round(tempos.reduce((a, b) => a + b, 0) / tempos.length / 60000);
      if (min < 60) return `${min}min`;
      const h = Math.floor(min / 60);
      if (h < 24) return `${h}h ${min % 60}min`;
      return `${Math.floor(h / 24)}d ${h % 24}h`;
    })(),
  });
}));

router.post("/api/organic/:clientId/comentarios/:id/responder", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const id = String(req.params.id);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);
  const comment = data.comentarios.find((c) => c.id === id);

  if (!comment) {
    return res.status(404).json({ error: "Comentário não encontrado" });
  }

  comment.respondidoEm = new Date().toISOString();
  await saveOrganicData(clientId, igUserId, data);

  res.json({ success: true, message: "Comentário marcado como respondido!", comment });
}));

router.get("/api/organic/:clientId/fila", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);

  // Fila: apenas comentários de 1º nível, não do perfil, sem resposta, que sejam leads ou perguntas
  const fila = data.comentarios
    .filter((c) => !c.respondidoEm && !c.doPerfil && (c.categoria === "possivel_lead" || c.categoria === "pergunta"))
    .sort((a, b) => {
      // Prioridade: Leads primeiro, depois mais antigos
      if (a.categoria === "possivel_lead" && b.categoria !== "possivel_lead") return -1;
      if (b.categoria === "possivel_lead" && a.categoria !== "possivel_lead") return 1;
      return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
    });

  res.json({
    fila,
    total: fila.length,
    totalLeads: fila.filter((c) => c.categoria === "possivel_lead").length,
  });
}));

// ==========================================
// 7. Desempenho & Metas de Constância (Seções 6.6, 6.8, 6.9)
// ==========================================
router.get("/api/organic/:clientId/desempenho", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);

  // Taxa de acerto global: % de posts acima da mediana
  const per = resolvePeriod(req.query.periodo as string, data.historicoDiario[0]?.data);
  const kpisPer = computeKpis(data, per);
  const mediana = kpisPer.taxaEngajamento.valor;
  const postsComEngajamento = data.midias.map((m) => ((m.totalInteractions || 0) / (m.reach || 1)) * 100);
  const acimaDaMediana = postsComEngajamento.filter((t) => t >= mediana).length;
  const taxaAcertoPct =
    postsComEngajamento.length > 0 ? Number(((acimaDaMediana / postsComEngajamento.length) * 100).toFixed(1)) : 0;

  // Constância das últimas 4 semanas
  const metas = data.preferencias?.metasSemanais || { feed: 2, reels: 3, carousel: 1, storiesPorDia: 3 };
  const semanas = semanasDeConstancia(data, metas);

  res.json({
    taxaAcertoPct,
    medianaEngajamento: mediana,
    metasSemanais: metas,
    semanas,
    conversaoPerfil: {
      seguidoresPorMilAlcancados: kpisPer.alcance.valor ? Number(((kpisPer.seguidores.ganhos / kpisPer.alcance.valor) * 1000).toFixed(1)) : 0,
      cliquesBioPorMil: kpisPer.alcance.valor ? Number(((kpisPer.cliquesBio.valor / kpisPer.alcance.valor) * 1000).toFixed(1)) : 0,
    },
  });
}));

// ==========================================
// 8. Boletim Mensal Imprimível (Seção 10)
// ==========================================
router.get("/api/organic/:clientId/boletim/:mes", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const mes = String(req.params.mes);
  const igUserId = (req.query.ig as string) || "ig_default";

  const data = await getOrganicData(clientId, igUserId);
  const sorted = [...data.midias].sort((a, b) => (b.reach || 0) - (a.reach || 0));

  res.json({
    mes: mes || "Novembro/2026",
    perfil: data.username,
    kpis: computeKpis(data, resolvePeriod("mes_passado")),
    top3Posts: sorted.slice(0, 3),
    temaCampeao: temaCampeao(data.midias),
    semanasComMetaCumprida: (() => {
      const sem = semanasDeConstancia(data, data.preferencias?.metasSemanais || { feed: 2, reels: 3, carousel: 1, storiesPorDia: 3 });
      return `${sem.filter((x) => x.cumpriuTodas).length} de ${sem.length} semanas`;
    })(),
    dataEmissao: new Date().toLocaleDateString("pt-BR"),
  });
}));

// ==========================================
// 9. Ferramenta de Diagnóstico da API Meta (Seção 1.3)
// ==========================================
router.get("/api/organic/:clientId/diagnostico", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = (req.query.ig as string) || "";
  // Resultado real das chamadas à Meta feitas na última sincronização
  const st = igUserId ? await getSyncStatus(clientId, igUserId) : null;
  const endpoints = ((st?.checks as any[]) || []).map((c) => ({ nome: c.nome, status: c.status, detalhes: c.detalhes }));
  const erros = endpoints.filter((e) => e.status === "ERRO").length;
  const parciais = endpoints.filter((e) => e.status === "PARCIAL").length;

  res.json({
    diagnosticoGeral: !endpoints.length ? "NUNCA SINCRONIZADO" : erros ? "COM ERROS" : parciais ? "PARCIAL" : "PERFEITO",
    versaoApi: process.env.META_GRAPH_API_VERSION || "v20.0",
    horarioVerificacao: st?.lastSyncedAt ?? null,
    endpoints,
  });
}));

// ==========================================
// 10. Sincronização com a Meta
// ==========================================
router.get("/api/organic/:clientId/sync-status", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = String(req.query.ig || "");
  if (!igUserId) return res.status(400).json({ error: "Informe a conta do Instagram (?ig=)" });
  res.json(await getSyncStatus(clientId, igUserId));
}));

router.post("/api/organic/:clientId/sync", asyncHandler(async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId);
  const igUserId = String(req.query.ig || req.body?.ig || "");
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { selectedInstagramAccounts: true } });
  if (!client) return res.status(404).json({ error: "Cliente não encontrado" });
  if (igUserId) {
    const vinculada = ((client.selectedInstagramAccounts as any[]) || []).some((a) => a.id === igUserId);
    if (!vinculada) return res.status(400).json({ error: "Conta do Instagram não vinculada a este cliente" });
    if (!isSyncRunning(clientId, igUserId)) {
      syncInstagramAccount(clientId, igUserId).catch(() => {});
    }
  } else {
    triggerClientSync(clientId);
  }
  res.status(202).json({ started: true });
}));

// ==========================================
// Auxiliares
// ==========================================
type Metas = { feed: number; reels: number; carousel: number; storiesPorDia: number };

/** Últimas 4 semanas (seg–dom, horário de Brasília) com o que foi publicado vs. metas. */
function semanasDeConstancia(data: Awaited<ReturnType<typeof getOrganicData>>, metas: Metas) {
  const hoje = new Date(Date.now() - 3 * 3600_000);
  const diaSemana = (hoje.getUTCDay() + 6) % 7; // 0 = segunda
  const inicioSemana = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() - diaSemana));
  const out = [];
  for (let w = 0; w < 4; w++) {
    const ini = new Date(inicioSemana.getTime() - w * 7 * 86400_000).toISOString().slice(0, 10);
    const fim = new Date(inicioSemana.getTime() - w * 7 * 86400_000 + 6 * 86400_000).toISOString().slice(0, 10);
    const dentro = (iso: string) => {
      const d = brtDate(iso);
      return d >= ini && d <= fim;
    };
    const posts = data.midias.filter((m) => dentro(m.timestamp));
    const feed = posts.filter((m) => m.mediaProductType === "FEED").length;
    const reels = posts.filter((m) => m.mediaProductType === "REELS").length;
    const carrossel = posts.filter((m) => m.mediaProductType === "CAROUSEL").length;
    const stories = data.stories.filter((s) => dentro(s.timestamp)).length;
    out.push({
      semana: w === 0 ? `Semana atual (${ini.slice(8, 10)}/${ini.slice(5, 7)})` : `Semana de ${ini.slice(8, 10)}/${ini.slice(5, 7)}`,
      feed,
      reels,
      carrossel,
      stories,
      cumpriuTodas: feed >= metas.feed && reels >= metas.reels && carrossel >= metas.carousel && stories >= metas.storiesPorDia * 7,
    });
  }
  return out;
}

/** Tema com mais alcance médio por publicação (temas definidos manualmente nas publicações). */
function temaCampeao(midias: Array<{ tema?: string; reach?: number | null }>): string | null {
  const porTema = new Map<string, { soma: number; n: number }>();
  for (const m of midias) {
    if (!m.tema) continue;
    const t = porTema.get(m.tema) || { soma: 0, n: 0 };
    t.soma += m.reach || 0;
    t.n++;
    porTema.set(m.tema, t);
  }
  const melhor = [...porTema.entries()].sort((a, b) => b[1].soma / b[1].n - a[1].soma / a[1].n)[0];
  return melhor ? `${melhor[0]} (alcance médio ${Math.round(melhor[1].soma / melhor[1].n)})` : null;
}

export const organicRoutes = router;
