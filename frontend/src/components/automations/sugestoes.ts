/**
 * Regras puras da tela de aprovação das sugestões de IA (6.11): chave, papéis, textos de estado e de erro.
 * O servidor repete a chave, o papel e as transições; aqui só evitamos o ida e volta.
 */

/** VITE_AI_SUGGESTIONS_REVIEW_ENABLED: só "1" mostra a seção Sugestões da IA. */
export function sugestoesIaLigada(env: string | undefined | null = import.meta.env?.VITE_AI_SUGGESTIONS_REVIEW_ENABLED): boolean {
  return env === '1';
}

/** VITE_AI_COMMENT_REPLY_ENABLED (6.7): só "1" mostra a resposta a comentário do Instagram e o botão no Orgânico. */
export function comentarioIaLigada(env: string | undefined | null = import.meta.env?.VITE_AI_COMMENT_REPLY_ENABLED): boolean {
  return env === '1';
}

export const TIPO_COMENTARIO = 'INSTAGRAM_COMMENT_REPLY';

/**
 * VITE_AI_WHATSAPP_SUGGEST_ENABLED (6.8/2): só "1" mostra o botão "Sugerir resposta com IA" na conversa da caixa e a
 * resposta no WhatsApp na tela de aprovação. Desligada, a resposta no WhatsApp some das duas telas.
 */
export function whatsappIaLigada(env: string | undefined | null = import.meta.env?.VITE_AI_WHATSAPP_SUGGEST_ENABLED): boolean {
  return env === '1';
}

export const TIPO_WHATSAPP = 'WHATSAPP_REPLY';

/** 6.7: o comentário de agora, para a resposta a comentário do Instagram. */
export interface ComentarioDaSugestao {
  id: string;
  texto: string;
  autor: string;
  apagado: boolean;
  oculto: boolean;
  jaRespondido: boolean;
  respondidoPor: string | null;
}

export interface Sugestao {
  id: string;
  tipo: string;
  contexto: string;
  texto: string;
  textoEditado: string | null;
  modelo: string;
  criadaEm: string;
  /** Versão do texto que a tela viu; volta na edição e na aprovação. */
  versao: string;
  comentario?: ComentarioDaSugestao | null;
  /** 6.8/2: só na resposta no WhatsApp; a conversa (id e nome do contato). */
  conversa?: { id: string; nome: string } | null;
}

export const TEXTO_MAX = 4000;

/** Mesmos papéis do servidor: só a agência decide (D35 ainda sem resposta). */
export function podeDecidirSugestao(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN' || role === 'OWNER' || role === 'ADMIN' || role === 'GESTOR';
}

export const TEXTOS = {
  titulo: 'Sugestões da IA',
  vazio: 'Nenhuma sugestão esperando aprovação',
  vazioProximoPasso: 'Quando a IA sugerir uma resposta, ela aparece aqui para você revisar. Nada é enviado sem a sua aprovação.',
  carregando: 'Carregando sugestões.',
  semPermissao: 'Você pode ver este cliente, mas só a agência aprova sugestões. Peça ao responsável da agência.',
  aprovarTitulo: 'Aprovar esta sugestão?',
  aprovarMensagem: 'A resposta fica marcada como aprovada com o seu nome. Esta tela não envia a mensagem.',
  rejeitarTitulo: 'Rejeitar esta sugestão?',
  rejeitarMensagem: 'A sugestão sai da lista e não pode ser aprovada depois.',
  salvarAntes: 'Salve ou cancele a edição antes de aprovar.',
  aprovarComentarioTitulo: 'Aprovar e publicar no Instagram?',
  aprovarComentarioMensagem: 'Ao aprovar, esta resposta é publicada no Instagram, abaixo do comentário, uma vez só. Seu nome fica no registro.',
  jaRespondidoTitulo: 'Este comentário já tem resposta da página',
  jaRespondidoConfirmar: 'Publicar mesmo assim',
  publicada: 'Resposta publicada no Instagram.',
  aprovarWhatsappTitulo: 'Aprovar e enviar no WhatsApp?',
  aprovarWhatsappMensagem: 'Ao aprovar, esta resposta vai para a fila de envio da conversa, uma vez só. Antes de sair, o sistema confere de novo se o contato pode receber. Seu nome fica no registro.',
  naFila: 'Resposta aprovada e na fila de envio.',
} as const;

const RESPONDIDO_POR: Record<string, string> = { meta: 'no Instagram', painel: 'pelo painel', manual: 'marcado como respondido', legado: 'marcado como respondido' };

/** Situação do comentário em texto (não só cor), na ordem do que impede publicar. */
export function situacaoComentario(c: ComentarioDaSugestao | null | undefined): string {
  if (!c) return 'O comentário não existe mais. Rejeite esta sugestão.';
  if (c.apagado) return 'Comentário apagado no Instagram. Rejeite esta sugestão.';
  if (c.oculto) return 'Comentário oculto no Instagram. Rejeite esta sugestão.';
  if (c.jaRespondido) return `Já respondido pela página (${RESPONDIDO_POR[c.respondidoPor ?? ''] ?? 'marcado como respondido'}).`;
  return 'Sem resposta da página.';
}

const ROTULO_TIPO: Record<string, string> = {
  LEAD_QUALIFICATION: 'Nota do lead',
  INSTAGRAM_COMMENT_REPLY: 'Resposta a comentário do Instagram',
  WHATSAPP_REPLY: 'Resposta no WhatsApp',
  CONVERSATION_SUMMARY: 'Resumo da conversa',
};
export const rotuloTipo = (tipo: string): string => ROTULO_TIPO[tipo] ?? 'Sugestão';

/** Texto que vale se for aprovada agora: a edição, senão o da IA. */
export const textoAtual = (s: Pick<Sugestao, 'texto' | 'textoEditado'>): string => s.textoEditado ?? s.texto;

export function validarEdicao(texto: string): string | undefined {
  const t = texto.trim();
  if (!t) return 'Escreva o texto da resposta.';
  if (t.length > TEXTO_MAX) return `O texto passa de ${TEXTO_MAX} caracteres.`;
  return undefined;
}

export function mensagemDoErro(status: number, code?: string | null): string {
  // NOT_PENDING e CHANGED trazem do servidor a mensagem exata (quem decidiu e quando, ou que o texto mudou).
  if (code === 'NOT_PENDING') return 'Esta sugestão já foi decidida por outra pessoa. A lista foi atualizada.';
  if (code === 'CHANGED') return 'O texto desta sugestão mudou depois que você abriu a lista. Confira o texto novo e decida de novo.';
  if (code === 'MISSING_VERSION') return 'Recarregue a lista e tente de novo.';
  if (status === 403) return 'Seu usuário não pode aprovar sugestões. Peça à agência.';
  if (status === 404) return 'Esta sugestão não está mais disponível. A lista foi atualizada.';
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  return 'Não foi possível concluir. Tente de novo.';
}

/** Erros que pedem recarregar a lista: a sugestão mudou ou sumiu. */
export const pedeRecarregar = (status: number, code?: string | null): boolean => code === 'NOT_PENDING' || code === 'MISSING_VERSION' || status === 404
  // 6.7: aprovada, mas a publicação falhou ou ficou sem confirmação; o comentário mudou.
  || ['META_ERRO', 'TOKEN_INVALIDO', 'SEM_PERMISSAO_RESPOSTA', 'ENVIO_INCERTO', 'ENVIO_FALHOU', 'COMMENT_GONE', 'SENDING'].includes(code ?? '');

/** Mensagem do servidor quando ela é específica (decisão ou mudança no meio); senão a padrão. */
/** 6.7: erros da resposta a comentário que trazem do servidor o motivo exato (publicação, comentário, chave). */
const DO_SERVIDOR = new Set(['NOT_PENDING', 'CHANGED', 'INVALID_FORMAT', 'ALREADY_ANSWERED', 'COMMENT_GONE', 'SENDING', 'DISABLED',
  'META_ERRO', 'TOKEN_INVALIDO', 'SEM_PERMISSAO_RESPOSTA', 'ENVIO_INCERTO', 'ENVIO_FALHOU', 'CANCELADO',
  // 6.8/2: o portão recusou o envio no WhatsApp; o servidor diz o motivo e que nada foi enviado.
  'DESCADASTRADO', 'SAIR_PENDENTE', 'FORA_DA_JANELA', 'NUMERO_PROTEGIDO', 'FREIO', 'NAO_APROVADA', 'SEM_CONTATO',
  'NO_KNOWLEDGE', 'NOT_READY', 'ENVIO_BLOQUEADO_RESPONSAVEL', 'CONVERSA_SUMIU']);
export const mensagemDoServidor = (status: number, code: string | null | undefined, doServidor: string): string =>
  code && DO_SERVIDOR.has(code) && doServidor ? doServidor : mensagemDoErro(status, code);

/** Troca na lista a sugestão que mudou pelo estado atual que o servidor devolveu. */
export const trocarSugestao = (lista: Sugestao[], atual: Sugestao): Sugestao[] => lista.map((s) => (s.id === atual.id ? atual : s));

/** Erro ao carregar a lista: 404 aqui é chave desligada ou cliente fora do escopo, não sugestão sumida. */
export function mensagemDaLista(status: number): string {
  if (status === 404) return 'As sugestões da IA ainda não estão disponíveis para este cliente.';
  if (status === 403) return mensagemDoErro(403);
  if (status === 0) return mensagemDoErro(0);
  return 'Não foi possível carregar as sugestões. Tente de novo.';
}

/**
 * 6.5/2: com VITE_AI_QUALIFY_UI_ENABLED desligada, nota de lead não aparece na tela (nem na contagem nem no estado vazio).
 * 6.7: o mesmo para a resposta a comentário com VITE_AI_COMMENT_REPLY_ENABLED desligada.
 * 6.8/2: e para a resposta no WhatsApp com VITE_AI_WHATSAPP_SUGGEST_ENABLED desligada (aprovar agora envia).
 */
export const sugestoesVisiveis = <T extends Pick<Sugestao, 'tipo'>>(lista: T[], qualificacaoLigada: boolean, comentarioLigada = false, whatsappLigada = false): T[] =>
  lista.filter((s) => (qualificacaoLigada || s.tipo !== 'LEAD_QUALIFICATION') && (comentarioLigada || s.tipo !== TIPO_COMENTARIO)
    && (whatsappLigada || s.tipo !== TIPO_WHATSAPP));

/** VITE_AI_SEND_RESOLVE_ENABLED (FIX-sending-incerto): só "1" mostra os envios sem confirmação. */
export function envioResolverLigado(env: string | undefined | null = import.meta.env?.VITE_AI_SEND_RESOLVE_ENABLED): boolean {
  return env === '1';
}

export interface EnvioPendente {
  id: string;
  tipo: string;
  texto: string;
  aprovadaEm: string;
  liberadoEm: string;
  liberado: boolean;
  nota: string | null;
  jaReenviada: boolean;
  podeTentar: boolean;
  comentario?: ComentarioDaSugestao | null;
  conversa?: { id: string; nome: string } | null;
}

export const TEXTOS_ENVIO = {
  titulo: 'Envios sem confirmação',
  explicacao: 'Respostas aprovadas que não tiveram confirmação de envio. Nada é reenviado sozinho.',
  erro: 'Não foi possível carregar os envios sem confirmação.',
  conferirInstagram: 'Confira o comentário no Instagram antes de marcar.',
  conferirCelular: 'Confira a conversa no celular antes de marcar. O WhatsApp não permite consultar daqui.',
  jaReenviada: 'Já houve um reenvio. Não haverá outro.',
  tentar: 'Tentar de novo',
  enviado: 'Conferido, enviado',
  naoEnviado: 'Conferido, não enviado',
  tentarTitulo: 'Tentar publicar de novo?',
  tentarMensagem: 'Primeiro o sistema procura a resposta no Instagram. Se ela já estiver lá, só é marcada como enviada. Ela só é publicada de novo, uma vez, se com certeza não existir.',
  enviadoTitulo: 'Marcar como enviado?',
  enviadoMensagem: 'Confirme só se você viu a resposta no Instagram ou no celular. Nada é enviado por aqui.',
  naoEnviadoTitulo: 'Marcar como não enviado?',
  naoEnviadoMensagem: 'Confirme só se a resposta não aparece no Instagram ou no celular. Nada será reenviado.',
  falha: 'Não foi possível concluir. Tente de novo.',
} as const;

export const avisoEspera = (liberadoEm: string): string =>
  `Aguarde até ${new Date(liberadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} para agir: o envio ainda pode ser confirmado.`;

/** Resultados do servidor em que o envio ficou resolvido (aviso de sucesso); os demais pedem atenção. */
export const envioResolvido = (resultado: string): boolean => ['enviada', 'reenviada', 'naoEnviada'].includes(resultado);
