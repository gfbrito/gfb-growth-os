/**
 * IG.1b (lógica pura, sem banco e sem leitura de variáveis):
 * pré-requisitos no estilo da 1C.8, diagnóstico estendido da 1C.10 para Instagram
 * (etapa em que parou, erro traduzido, último evento, nunca o token),
 * métrica de dias da conexão até a primeira automação publicada e canal de suporte (D74).
 */

export type IgPrerequisitoStatus = "ok" | "atencao" | "falta";

export type IgPrerequisitoId =
  | "conta_profissional"
  | "pagina_ligada"
  | "autorizacao_valida"
  | "acesso_mensagens"
  | "outro_painel"
  | "avisos_meta";

export interface IgPrerequisito {
  id: IgPrerequisitoId;
  titulo: string;
  status: IgPrerequisitoStatus;
  detalhe: string;
  /** Próximo passo em uma frase quando status !== "ok". */
  proximoPasso: string | null;
}

export type IgEtapaId =
  | "credencial_meta"
  | "conta_instagram"
  | "pagina_facebook"
  | "permissoes_validadas"
  | "recebimento_avisos"
  | "primeira_automacao";

export type IgEtapaStatus = "concluida" | "parada" | "erro" | "pendente";

export interface IgEtapaConexao {
  id: IgEtapaId;
  titulo: string;
  status: IgEtapaStatus;
  detalhe: string;
}

export interface IgErroTraduzido {
  codigo: number | null;
  resumo: string;
  causa: string;
  proximoPasso: string;
}

export interface IgUltimoEvento {
  tipo: string;
  origem: "aviso_meta" | "consulta" | "sincronizacao";
  estado: string;
  recebidoEm: string;
}

export interface IgMetricaConexao {
  conectadoEm: string | null;
  primeiraAutomacaoEm: string | null;
  diasAtePrimeiraAutomacao: number | null;
  diasDesdeConexao: number | null;
}

export interface IgCanalSuporte {
  configurado: boolean;
  email: string | null;
  prazo: string | null;
  aviso: string;
}

export interface IgContaVinculada {
  id: string;
  username: string | null;
  pageName: string | null;
}

export interface IgDiagnosticoSnapshot {
  clientId: string;
  clientName: string;
  hasMetaToken: boolean;
  metaTokenValid: boolean;
  metaPageId: string | null;
  metaPageName: string | null;
  selectedInstagramAccounts: Array<{
    id: string;
    username?: string;
    name?: string;
    pageId?: string;
    pageName?: string;
  }>;
  channelAccounts: Array<{
    id: string;
    externalId: string;
    pageId: string | null;
    activeSince: Date | null;
    subscribedAt: Date | null;
  }>;
  organicStores: Array<{
    igUserId: string;
    tokenCheckedAt: Date | null;
    tokenIsValid: boolean | null;
    tokenNeverExpires: boolean;
    tokenExpiresAt: Date | null;
    tokenDataAccessExpiresAt: Date | null;
    tokenScopes: string[];
    tokenError: string | null;
    lastSyncedAt: Date | null;
    lastError: string | null;
  }>;
  ultimoInbound: {
    kind: string;
    via: string;
    state: string;
    providerAt: Date | null;
    createdAt: Date;
    lastError: string | null;
  } | null;
  temMensagemDirectInbound: boolean;
  /** null = a Meta não permite verificar daqui. */
  conflitoOutroPainel: boolean | null;
  ultimoErroOutbox: string | null;
  primeiraAutomacaoPublicadaEm: Date | null;
  totalFluxosAtivos: number;
  totalFluxosPausadosPorConexao: number;
}

export interface IgDiagnosticoConexaoDTO {
  clientId: string;
  clientName: string;
  estadoGeral: "pronto" | "acao_necessaria" | "aguardando_verificacao" | "nao_conectado";
  etapaParou: { id: IgEtapaId; titulo: string } | null;
  contas: IgContaVinculada[];
  prerequisitos: IgPrerequisito[];
  etapas: IgEtapaConexao[];
  erroTraduzido: IgErroTraduzido | null;
  ultimoEvento: IgUltimoEvento | null;
  metricaConexao: IgMetricaConexao;
  suporte: IgCanalSuporte;
  tempoEstimadoConexao: string;
}

const DAY_MS = 86_400_000;
const TEMPO_ESTIMADO_PADRAO = "15 a 30 min quando os pré-requisitos estão prontos";

const ESCOPOS_MINIMOS_AUTOMACAO = [
  "instagram_basic",
  "instagram_manage_comments",
  "instagram_manage_messages",
];

/** Remove qualquer token ou segredo de mensagens técnicas antes de exibir ou traduzir. */
export function redactTokenText(s: string): string {
  if (typeof s !== "string") return "";
  return s
    .replace(/(access_token|input_token|appsecret_proof|client_secret)=[^&\s"'<>]+/gi, "$1=[oculto]")
    .replace(/("?(?:access_token|input_token)"?\s*:\s*")[^"]+"/gi, '$1[oculto]"')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[oculto]")
    .replace(/EAA[A-Za-z0-9]{20,}/g, "[oculto]")
    .replace(/IGQV[A-Za-z0-9_-]{20,}/g, "[oculto]");
}

function extrairCodigoMeta(msg: string): { code: number | null; subcode: number | null } {
  const codeMatch = /(?:code|#)\s*[:=]?\s*(\d{1,6})\b/i.exec(msg);
  const subMatch = /subcode\s*[:=]?\s*(\d{1,10})\b/i.exec(msg);
  const code = codeMatch ? Number(codeMatch[1]) : null;
  const subcode = subMatch ? Number(subMatch[1]) : null;
  return {
    code: code !== null && Number.isFinite(code) ? code : null,
    subcode: subcode !== null && Number.isFinite(subcode) ? subcode : null,
  };
}

/** Traduz erros brutos da Meta para português simples, sem vazar token. */
export function traduzirErroConexaoIg(raw: string | null | undefined): IgErroTraduzido | null {
  if (typeof raw !== "string") return null;
  const limpo = redactTokenText(raw).trim();
  if (!limpo) return null;

  const { code, subcode } = extrairCodigoMeta(limpo);

  if (
    subcode === 2534022 ||
    subcode === 2018336 ||
    /outro app|já respondid|already\s+(?:sent\s+a\s+)?(?:private\s+)?repl/i.test(limpo)
  ) {
    return {
      codigo: code,
      resumo: "Outro painel respondeu antes",
      causa: "Um outro aplicativo conectado à conta já respondeu ao comentário ou mensagem.",
      proximoPasso: "Desative as automações de outros painéis (como ManyChat) nesta conta e tente de novo.",
    };
  }

  if (code === 190 || code === 102 || /oauth|expired|revoked|invalid.*token|token inválido|sessão expirada/i.test(limpo)) {
    return {
      codigo: code ?? 190,
      resumo: "Autorização expirada ou revogada",
      causa: "A permissão salva da Meta perdeu validade, foi revogada ou a senha da conta mudou.",
      proximoPasso: "Gere uma nova autorização no aplicativo da Meta e atualize a conexão no cadastro do cliente.",
    };
  }

  if (code === 10 && subcode === 2018278) {
    return {
      codigo: 10,
      resumo: "Janela de 24 h encerrada",
      causa: "Passou o prazo de 24 horas desde a última interação da pessoa com a conta.",
      proximoPasso: "Aguarde a pessoa mandar uma nova mensagem ou comentar para responder novamente.",
    };
  }

  if (
    code === 200 ||
    code === 10 ||
    /permission|permissão|requires\s+instagram_|não autorizada|not authorized/i.test(limpo)
  ) {
    return {
      codigo: code ?? 200,
      resumo: "Falta permissão na Meta",
      causa: "A conta conectada não concedeu todas as permissões exigidas para comentários ou mensagens.",
      proximoPasso: "Refaça a autorização na Meta marcando todas as permissões do Instagram e da Página ligada.",
    };
  }

  if (
    code === 4 ||
    code === 17 ||
    code === 32 ||
    code === 613 ||
    (code !== null && code >= 80001 && code <= 80006) ||
    /429|rate\s*limit|limit\s*reached|muitas chamadas/i.test(limpo)
  ) {
    return {
      codigo: code,
      resumo: "Limite temporário da Meta",
      causa: "A Meta limitou temporariamente as chamadas por excesso de requisições na conta ou no aplicativo.",
      proximoPasso: "Aguarde alguns minutos sem repetir tentativas e atualize o diagnóstico.",
    };
  }

  if (code === 551 || /unavailable|indisponível/i.test(limpo)) {
    return {
      codigo: 551,
      resumo: "Pessoa indisponível para mensagens",
      causa: "O destinatário bloqueou mensagens ou não pode receber Direct no momento.",
      proximoPasso: "Verifique se o perfil de teste tem papel no aplicativo da Meta quando estiver em modo de teste.",
    };
  }

  if (code === 100 || subcode === 33 || /does not exist|not found|não encontrad/i.test(limpo)) {
    return {
      codigo: code ?? 100,
      resumo: "Conta ou item não encontrado na Meta",
      causa: "O identificador da conta, Página ou publicação mudou ou não está acessível pela autorização atual.",
      proximoPasso: "Valide a conexão no cadastro do cliente e selecione novamente o perfil do Instagram.",
    };
  }

  if (code === 1 || code === 2 || /timeout|timed out|etimedout|econnreset|5\d\d|temporarily unavailable/i.test(limpo)) {
    return {
      codigo: code,
      resumo: "Instabilidade temporária na Meta",
      causa: "A API da Meta demorou para responder ou retornou falha temporária.",
      proximoPasso: "Aguarde um minuto e clique em Atualizar para verificar novamente.",
    };
  }

  return {
    codigo: code,
    resumo: "Falha na comunicação com a Meta",
    causa: "A Meta devolveu um erro que o painel ainda não sabe explicar. O texto original não é mostrado por segurança.",
    proximoPasso: "Confira os pré-requisitos abaixo e valide a conexão no cadastro do cliente.",
  };
}

/** Calcula dias entre a conexão e a primeira automação publicada. */
export function calcularMetricasConexaoIg(
  conectadoEm: Date | null,
  primeiraAutomacaoEm: Date | null,
  agora: Date = new Date(),
): IgMetricaConexao {
  if (!conectadoEm) {
    return {
      conectadoEm: null,
      primeiraAutomacaoEm: primeiraAutomacaoEm ? primeiraAutomacaoEm.toISOString() : null,
      diasAtePrimeiraAutomacao: null,
      diasDesdeConexao: null,
    };
  }
  const connMs = conectadoEm.getTime();
  const diasDesdeConexao = Math.max(0, Math.floor((agora.getTime() - connMs) / DAY_MS));
  const diasAtePrimeiraAutomacao = primeiraAutomacaoEm
    ? Math.max(0, Math.floor((primeiraAutomacaoEm.getTime() - connMs) / DAY_MS))
    : null;
  return {
    conectadoEm: conectadoEm.toISOString(),
    primeiraAutomacaoEm: primeiraAutomacaoEm ? primeiraAutomacaoEm.toISOString() : null,
    diasAtePrimeiraAutomacao,
    diasDesdeConexao,
  };
}

export function resolverCanalSuporte(env: {
  email?: string | null;
  sla?: string | null;
}): IgCanalSuporte {
  const email = typeof env.email === "string" && env.email.trim() ? env.email.trim() : null;
  const prazo = typeof env.sla === "string" && env.sla.trim() ? env.sla.trim() : null;
  const configurado = Boolean(email);
  return {
    configurado,
    email,
    prazo,
    aviso: configurado
      ? "Em caso de bloqueio ou dúvida, acione o suporte da agência pelo canal acima."
      : "Canal de suporte da agência pendente de definição (D74).",
  };
}

const KIND_LABEL: Record<string, string> = {
  comment: "Comentário",
  comments: "Comentário",
  message: "Mensagem direta",
  messages: "Mensagem direta",
  postback: "Toque em botão",
  referral: "Link de origem",
  story_reply: "Resposta a Story",
  mention: "Menção em Story",
  echo: "Resposta da conta",
  reaction: "Reação",
};

const STATE_LABEL: Record<string, string> = {
  recebido: "Recebido",
  processando: "Em processamento",
  feito: "Processado",
  falhou: "Falhou",
  ignorado: "Ignorado",
};

function formatarUltimoEvento(snap: IgDiagnosticoSnapshot): IgUltimoEvento | null {
  if (snap.ultimoInbound) {
    const dt = snap.ultimoInbound.providerAt ?? snap.ultimoInbound.createdAt;
    return {
      tipo: KIND_LABEL[snap.ultimoInbound.kind] ?? "Evento do Instagram",
      origem: snap.ultimoInbound.via === "poll" ? "consulta" : "aviso_meta",
      estado: STATE_LABEL[snap.ultimoInbound.state] ?? snap.ultimoInbound.state,
      recebidoEm: dt.toISOString(),
    };
  }
  const syncDates = snap.organicStores
    .map((s) => s.lastSyncedAt)
    .filter((d): d is Date => d instanceof Date)
    .sort((a, b) => b.getTime() - a.getTime());
  if (syncDates.length > 0) {
    return {
      tipo: "Sincronização do Orgânico",
      origem: "sincronizacao",
      estado: "Concluída",
      recebidoEm: syncDates[0].toISOString(),
    };
  }
  return null;
}

function earliestDate(dates: Array<Date | null | undefined>): Date | null {
  const valid = dates.filter((d): d is Date => d instanceof Date && Number.isFinite(d.getTime()));
  if (valid.length === 0) return null;
  return valid.reduce((min, cur) => (cur.getTime() < min.getTime() ? cur : min));
}

/** Monta o diagnóstico completo da conexão Instagram de um cliente. */
export function montarDiagnosticoConexaoIg(
  snap: IgDiagnosticoSnapshot,
  suporteEnv: { email?: string | null; sla?: string | null } = {},
  agora: Date = new Date(),
): IgDiagnosticoConexaoDTO {
  const contasMap = new Map<string, IgContaVinculada>();
  for (const a of snap.selectedInstagramAccounts) {
    if (a?.id) {
      contasMap.set(a.id, {
        id: a.id,
        username: a.username || a.name || null,
        pageName: a.pageName || snap.metaPageName || null,
      });
    }
  }
  for (const ca of snap.channelAccounts) {
    if (!contasMap.has(ca.externalId)) {
      contasMap.set(ca.externalId, {
        id: ca.externalId,
        username: null,
        pageName: snap.metaPageName || null,
      });
    }
  }
  const contas = [...contasMap.values()];

  const temConta = contas.length > 0;
  const temPagina = Boolean(
    snap.metaPageId ||
      snap.channelAccounts.some((c) => Boolean(c.pageId)) ||
      snap.selectedInstagramAccounts.some((a) => Boolean(a.pageId || a.pageName)),
  );

  const storesComVerificacao = snap.organicStores.filter((s) => s.tokenCheckedAt !== null);
  const algumTokenInvalido =
    !snap.metaTokenValid || snap.organicStores.some((s) => s.tokenIsValid === false);
  const algumTokenVerificadoValido = storesComVerificacao.some((s) => s.tokenIsValid === true);
  const escoposPresentes = new Set(snap.organicStores.flatMap((s) => s.tokenScopes));
  const escoposFaltando =
    storesComVerificacao.length > 0
      ? ESCOPOS_MINIMOS_AUTOMACAO.filter((e) => !escoposPresentes.has(e))
      : [];

  const diasParaVencer = snap.organicStores
    .filter((s) => !s.tokenNeverExpires)
    .flatMap((s) => [s.tokenExpiresAt, s.tokenDataAccessExpiresAt])
    .filter((d): d is Date => d instanceof Date)
    .map((d) => Math.floor((d.getTime() - agora.getTime()) / DAY_MS));
  const menorDiasVencer = diasParaVencer.length > 0 ? Math.min(...diasParaVencer) : null;

  const temAssinatura = snap.channelAccounts.some((c) => c.subscribedAt !== null) || snap.ultimoInbound !== null;

  // Pré-requisitos (estilo 1C.8 + IG.9)
  const prerequisitos: IgPrerequisito[] = [
    {
      id: "conta_profissional",
      titulo: "Conta profissional do Instagram",
      status: temConta ? "ok" : "falta",
      detalhe: temConta
        ? `${contas.length} ${contas.length === 1 ? "perfil vinculado" : "perfis vinculados"} ao cliente.`
        : "Nenhum perfil profissional do Instagram vinculado ainda.",
      proximoPasso: temConta
        ? null
        : "Converta o perfil do Instagram para conta Comercial ou Criador e vincule no cadastro do cliente.",
    },
    {
      id: "pagina_ligada",
      titulo: "Página do Facebook ligada ao Instagram",
      status: temConta && temPagina ? "ok" : temPagina ? "atencao" : "falta",
      detalhe: temPagina
        ? `Página vinculada${snap.metaPageName ? `: ${snap.metaPageName}` : ""}.`
        : "Não identificamos uma Página do Facebook ligada ao perfil do Instagram.",
      proximoPasso: temPagina
        ? null
        : "Vincule a conta profissional do Instagram a uma Página do Facebook nas configurações da Meta.",
    },
    {
      id: "autorizacao_valida",
      titulo: "Autorização da Meta válida e com permissões",
      status: !snap.hasMetaToken || algumTokenInvalido
        ? "falta"
        : storesComVerificacao.length === 0 || escoposFaltando.length > 0 || (menorDiasVencer !== null && menorDiasVencer <= 7)
          ? "atencao"
          : "ok",
      detalhe: !snap.hasMetaToken
        ? "Nenhuma autorização da Meta salva para este cliente."
        : algumTokenInvalido
          ? "A autorização da Meta está inválida ou foi revogada."
          : storesComVerificacao.length === 0
            ? "Credencial salva, mas as permissões ainda não foram conferidas na Meta."
            : escoposFaltando.length > 0
              ? `Faltam permissões: ${escoposFaltando.join(", ")}.`
              : menorDiasVencer !== null && menorDiasVencer <= 7
                ? `Autorização vence em ${Math.max(0, menorDiasVencer)} dias.`
                : "Autorização válida e com as permissões necessárias.",
      proximoPasso: !snap.hasMetaToken || algumTokenInvalido
        ? "Gere uma nova autorização na Meta e salve na aba Integrações do cadastro do cliente."
        : storesComVerificacao.length === 0
          ? "Valide a conexão no cadastro ou rode uma sincronização do Orgânico para conferir as permissões."
          : escoposFaltando.length > 0
            ? "Refaça a autorização na Meta concedendo todas as permissões de comentários e mensagens."
            : menorDiasVencer !== null && menorDiasVencer <= 7
              ? "Renove a autorização da Meta no cadastro do cliente antes do vencimento."
              : null,
    },
    {
      id: "acesso_mensagens",
      titulo: 'Opção "Permitir acesso às mensagens" ligada',
      status: snap.temMensagemDirectInbound
        ? "ok"
        : temConta && snap.hasMetaToken && !algumTokenInvalido
          ? "atencao"
          : "falta",
      detalhe: snap.temMensagemDirectInbound
        ? "Já recebemos mensagens diretas desta conta, confirmando o acesso."
        : "Sem mensagem recebida ainda para confirmar automaticamente no aparelho.",
      proximoPasso: snap.temMensagemDirectInbound
        ? null
        : 'Peça ao dono da conta para ativar "Permitir acesso às mensagens" nas configurações do Instagram.',
    },
    {
      id: "outro_painel",
      titulo: "Outro painel respondendo pela conta",
      status: snap.conflitoOutroPainel === true ? "falta" : snap.conflitoOutroPainel === false ? "ok" : "atencao",
      detalhe: snap.conflitoOutroPainel === true
        ? "Detectamos resposta enviada por outro aplicativo na mesma conta."
        : snap.conflitoOutroPainel === false
          ? "Nenhum conflito detectado com outros painéis."
          : "Não dá para verificar daqui se outro painel responde pela conta.",
      proximoPasso: snap.conflitoOutroPainel === true
        ? "Desligue as automações do outro painel (como ManyChat) nesta conta antes de ligar os fluxos."
        : snap.conflitoOutroPainel === false
          ? null
          : "Confirme com o dono da conta que nenhum outro painel (como ManyChat) responde por ela antes de ligar os fluxos.",
    },
    {
      id: "avisos_meta",
      titulo: "Recebimento de avisos da Meta ativo",
      status: temAssinatura ? "ok" : temConta && snap.hasMetaToken ? "atencao" : "falta",
      detalhe: temAssinatura
        ? "A conta está pronta para receber avisos de comentários e mensagens."
        : "Ainda não há registro de assinatura ativa ou evento recebido da Meta.",
      proximoPasso: temAssinatura
        ? null
        : "Conclua a assinatura da Página no aplicativo da Meta e envie um comentário de teste.",
    },
  ];

  // Etapas da conexão (onde parou)
  const etapas: IgEtapaConexao[] = [
    {
      id: "credencial_meta",
      titulo: "Credencial da Meta salva",
      status: !snap.hasMetaToken
        ? "parada"
        : !snap.metaTokenValid
          ? "erro"
          : "concluida",
      detalhe: !snap.hasMetaToken
        ? "Falta salvar a autorização da Meta no cadastro do cliente."
        : !snap.metaTokenValid
          ? "A autorização salva está marcada como inválida."
          : "Autorização salva no cadastro do cliente.",
    },
    {
      id: "conta_instagram",
      titulo: "Perfil do Instagram vinculado",
      status: !snap.hasMetaToken
        ? "pendente"
        : temConta
          ? "concluida"
          : "parada",
      detalhe: temConta
        ? `${contas.map((c) => (c.username ? `@${c.username}` : c.id)).join(", ")}.`
        : "Selecione pelo menos um perfil profissional do Instagram no cadastro.",
    },
    {
      id: "pagina_facebook",
      titulo: "Página do Facebook vinculada",
      status: !snap.hasMetaToken || !temConta
        ? "pendente"
        : temPagina
          ? "concluida"
          : "parada",
      detalhe: temPagina
        ? `Página associada${snap.metaPageName ? `: ${snap.metaPageName}` : ""}.`
        : "Falta vincular uma Página do Facebook ao perfil do Instagram.",
    },
    {
      id: "permissoes_validadas",
      titulo: "Permissões e validade conferidas",
      status: !snap.hasMetaToken || !temConta || !temPagina
        ? "pendente"
        : algumTokenInvalido
          ? "erro"
          : storesComVerificacao.length === 0
            ? "parada"
            : escoposFaltando.length > 0
              ? "erro"
              : "concluida",
      detalhe: algumTokenInvalido
        ? "A Meta recusou a autorização na última verificação."
        : storesComVerificacao.length === 0
          ? "Aguardando primeira conferência de permissões na Meta."
          : escoposFaltando.length > 0
            ? `Faltam permissões obrigatórias: ${escoposFaltando.join(", ")}.`
            : "Permissões conferidas com sucesso.",
    },
    {
      id: "recebimento_avisos",
      titulo: "Avisos da Meta em funcionamento",
      status: !snap.hasMetaToken || !temConta || !temPagina || algumTokenInvalido
        ? "pendente"
        : temAssinatura
          ? "concluida"
          : "parada",
      detalhe: temAssinatura
        ? "Assinatura ativa ou primeiro evento já recebido."
        : "Aguardando assinatura da Página ou primeiro evento da Meta.",
    },
    {
      id: "primeira_automacao",
      titulo: "Primeira automação publicada",
      status: !snap.hasMetaToken || !temConta || !temPagina || algumTokenInvalido
        ? "pendente"
        : snap.totalFluxosPausadosPorConexao > 0 && snap.totalFluxosAtivos === 0
          ? "erro"
          : snap.primeiraAutomacaoPublicadaEm !== null || snap.totalFluxosAtivos > 0
            ? "concluida"
            : "parada",
      detalhe:
        snap.totalFluxosPausadosPorConexao > 0 && snap.totalFluxosAtivos === 0
          ? `${snap.totalFluxosPausadosPorConexao} automação pausada por queda de conexão.`
          : snap.primeiraAutomacaoPublicadaEm !== null || snap.totalFluxosAtivos > 0
            ? "Cliente já possui automação publicada."
            : "Nenhuma automação publicada ainda para este cliente.",
    },
  ];

  const etapaParouRow = etapas.find((e) => e.status === "erro" || e.status === "parada") ?? null;
  const etapaParou = etapaParouRow ? { id: etapaParouRow.id, titulo: etapaParouRow.titulo } : null;

  // Último erro bruto disponível (sem expor token)
  const rawError =
    snap.organicStores.find((s) => s.tokenError)?.tokenError ??
    snap.organicStores.find((s) => s.lastError)?.lastError ??
    snap.ultimoErroOutbox ??
    snap.ultimoInbound?.lastError ??
    (snap.hasMetaToken && !snap.metaTokenValid ? "Token inválido (code 190)" : null);

  const erroTraduzido = traduzirErroConexaoIg(rawError);

  const conectadoEm = earliestDate([
    ...snap.channelAccounts.map((c) => c.activeSince),
    ...snap.organicStores.filter((s) => s.tokenIsValid === true).map((s) => s.tokenCheckedAt),
  ]);
  const metricaConexao = calcularMetricasConexaoIg(conectadoEm, snap.primeiraAutomacaoPublicadaEm, agora);

  const temErro = etapas.some((e) => e.status === "erro") || snap.conflitoOutroPainel === true;
  const estadoGeral: IgDiagnosticoConexaoDTO["estadoGeral"] = !snap.hasMetaToken && !temConta
    ? "nao_conectado"
    : temErro
      ? "acao_necessaria"
      : !algumTokenVerificadoValido || !temAssinatura || !temConta || !temPagina
        ? "aguardando_verificacao"
        : "pronto";

  return {
    clientId: snap.clientId,
    clientName: snap.clientName,
    estadoGeral,
    etapaParou,
    contas,
    prerequisitos,
    etapas,
    erroTraduzido,
    ultimoEvento: formatarUltimoEvento(snap),
    metricaConexao,
    suporte: resolverCanalSuporte(suporteEnv),
    tempoEstimadoConexao: TEMPO_ESTIMADO_PADRAO,
  };
}
