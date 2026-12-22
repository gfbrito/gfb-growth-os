/**
 * 6.8/2: regras puras da sugestão de resposta da IA na conversa da caixa (textos, estados e erros).
 * O servidor decide tudo de novo (chave, papel, portão e envio); aqui só mostramos e evitamos ida e volta.
 */

/** Teto do texto da resposta no WhatsApp (o mesmo do servidor). */
export const WA_TEXTO_MAX = 1000;

export type EstadoEnvio = 'enviando' | 'enviada' | 'falhou' | 'incerto' | 'precisaModelo';

export interface SugestaoConversa {
  id: string;
  /** PENDING, APPROVED, EDITED ou REJECTED. */
  estado: string;
  texto: string;
  textoEditado: string | null;
  criadaEm: string;
  revisadaEm: string | null;
  envio: { estado: EstadoEnvio; motivo: string | null } | null;
  /** Só na pendente: volta na edição e na aprovação. */
  versao?: string;
}

export interface EstadoConversaIa {
  podeSugerir: boolean;
  code?: string;
  motivo?: string;
  recusas?: Array<{ code: string; motivo: string }>;
  soModelo?: boolean;
  /** 6.8/3: fora da janela, com modelo adequado: a resposta sai dentro deste modelo aprovado. */
  viaModelo?: { nome: string; idioma: string };
  faltando?: string[];
  sugestoes: SugestaoConversa[];
}

export const TEXTOS_IA = {
  titulo: 'Sugestão da IA',
  botao: 'Sugerir resposta com IA',
  gerando: 'A IA está escrevendo a sugestão.',
  carregando: 'Conferindo se a IA pode sugerir nesta conversa.',
  erroEstado: 'Não foi possível conferir a sugestão da IA nesta conversa.',
  aviso: 'Nada é enviado sem a sua aprovação.',
  pendente: 'Sugestão esperando a sua aprovação',
  editar: 'Editar',
  salvar: 'Salvar edição',
  cancelar: 'Cancelar',
  aprovar: 'Aprovar e enviar',
  rejeitar: 'Rejeitar',
  campo: 'Texto da resposta',
  dica: `Uma linha só, até ${WA_TEXTO_MAX} caracteres. Link só da base do cliente.`,
  salvarAntes: 'Salve ou cancele a edição antes de aprovar.',
  editado: 'Texto editado. O da IA era:',
  rejeitarTitulo: 'Rejeitar esta sugestão?',
  rejeitarMensagem: 'A sugestão sai da conversa e não pode ser aprovada depois. Nada é enviado.',
  aprovarTitulo: 'Aprovar e enviar no WhatsApp?',
  aprovarMensagem: 'Ao aprovar, esta resposta vai para a fila de envio da conversa, uma vez só. Antes de sair, o sistema confere de novo se o contato pode receber. Seu nome fica no registro.',
  naFila: 'Resposta aprovada e na fila de envio.',
  rejeitada: 'Sugestão rejeitada.',
  editadaOk: 'Edição salva. Ainda falta aprovar.',
  ultima: 'Última resposta da IA nesta conversa',
  detalhePrecisaModelo: 'Fora da janela de 24 horas, só sai modelo aprovado. Nada foi enviado.',
} as const;

/** 6.8/3: aviso de que, fora da janela de 24 horas, a resposta sai dentro do modelo aprovado. */
export const textoViaModelo = (nome: string): string => `Fora da janela de 24 horas: a resposta sai dentro do modelo aprovado ${nome}.`;

/**
 * 6.8/3: o que dizer depois de aprovar, pela resposta do servidor (na fila como texto ou dentro do modelo). Sem modelo
 * adequado, a aprovação volta 409 com o motivo do servidor e a sugestão continua pendente (não passa por aqui).
 */
export function avisoAprovacao(r: { fila?: { estado?: string; modelo?: string } } | null | undefined): { tipo: 'ok' | 'erro'; texto: string } {
  if (r?.fila?.modelo) return { tipo: 'ok', texto: `Resposta aprovada e na fila. ${textoViaModelo(r.fila.modelo)}` };
  return { tipo: 'ok', texto: TEXTOS_IA.naFila };
}

const ESTADO_ENVIO: Record<EstadoEnvio, string> = {
  enviando: 'Enviando',
  enviada: 'Enviada',
  falhou: 'Não enviada',
  incerto: 'Envio incerto',
  precisaModelo: 'Precisa de modelo',
};

/** Estado em texto (não só cor): pendente, enviando, enviada, falhou (não enviada), envio incerto, rejeitada. */
export function rotuloEstado(s: Pick<SugestaoConversa, 'estado' | 'envio'>): string {
  if (s.estado === 'PENDING') return 'Pendente';
  if (s.estado === 'REJECTED') return 'Rejeitada';
  if (s.envio) return ESTADO_ENVIO[s.envio.estado] ?? 'Aprovada';
  return 'Aprovada';
}

/** Explicação curta do estado do envio, para ler embaixo do rótulo. */
export function detalheEnvio(s: Pick<SugestaoConversa, 'estado' | 'envio'>): string | null {
  if (!s.envio) return null;
  if (s.envio.estado === 'enviando') return 'A resposta está na fila e sai em instantes.';
  if (s.envio.estado === 'enviada') return 'O WhatsApp aceitou a mensagem.';
  if (s.envio.estado === 'precisaModelo') return TEXTOS_IA.detalhePrecisaModelo;
  if (s.envio.estado === 'incerto') return 'O WhatsApp não confirmou. Confira no celular antes de mandar de novo; o sistema não reenvia.';
  return s.envio.motivo ? `Motivo: ${s.envio.motivo}` : 'A mensagem não saiu.';
}

export const textoDaSugestao = (s: Pick<SugestaoConversa, 'texto' | 'textoEditado'>): string => s.textoEditado ?? s.texto;

export const pendenteDe = (e: EstadoConversaIa | null): SugestaoConversa | null => e?.sugestoes.find((s) => s.estado === 'PENDING') ?? null;

/** A última decidida com envio, para mostrar o estado (enviando, enviada, não enviada, envio incerto). */
export const ultimaComEnvio = (e: EstadoConversaIa | null): SugestaoConversa | null => e?.sugestoes.find((s) => s.estado !== 'PENDING' && s.envio) ?? null;

/** Por que o botão está desligado agora (texto do servidor quando é o portão); null quando pode pedir. */
export function motivoSemBotao(e: EstadoConversaIa | null): string | null {
  if (!e) return null;
  if (pendenteDe(e)) return 'Esta conversa já tem uma sugestão esperando aprovação.';
  if (ultimaComEnvio(e)?.envio?.estado === 'enviando') return 'A resposta aprovada ainda está sendo enviada. Espere o resultado antes de pedir outra.';
  if (!e.podeSugerir) return e.motivo || 'A IA não pode sugerir resposta nesta conversa agora.';
  return null;
}

export function validarTextoIa(texto: string): string | undefined {
  const t = texto.trim();
  if (!t) return 'Escreva o texto da resposta.';
  if (/[\r\n]/.test(t)) return 'Escreva a resposta numa linha só.';
  if (t.length > WA_TEXTO_MAX) return `A resposta passa de ${WA_TEXTO_MAX} caracteres. Encurte a resposta.`;
  return undefined;
}

/** Erro de uma ação: o servidor manda o motivo em texto simples; usamos o dele quando há código conhecido. */
export function mensagemErroIa(status: number, code: string | null | undefined, doServidor: string): string {
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  if (code === 'RATE_LIMIT' || status === 429) return doServidor && code === 'LIMITE' ? doServidor : 'Muitos pedidos seguidos. Espere um minuto e tente de novo.';
  if (code === 'NOT_PENDING') return 'Esta sugestão já foi decidida por outra pessoa. A conversa foi atualizada.';
  if (code === 'CHANGED') return 'O texto desta sugestão mudou. Confira o texto novo e decida de novo.';
  if (status === 403 && !doServidor) return 'Seu usuário não pode decidir sugestões neste cliente. Peça à agência.';
  if (status === 404) return 'A sugestão da IA não está disponível nesta conversa.';
  if (status >= 500 && !doServidor) return 'Não foi possível concluir. Tente de novo.';
  return doServidor || 'Não foi possível concluir. Tente de novo.';
}

/** Depois do erro, relê o estado da conversa (sugestão decidida, mudou ou o portão recusou). */
export const recarregaDepois = (status: number, code: string | null | undefined): boolean =>
  status === 404 || status === 409 || code === 'NOT_PENDING' || code === 'CHANGED';
