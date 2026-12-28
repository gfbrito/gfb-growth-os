/**
 * 1C.7: textos que dizem de quem são o número e as conversas, e o que acontece ao desconectar.
 * Cada frase descreve o que o sistema faz hoje: desconectar não apaga nada (não há limpeza ao desconectar)
 * e a fila do número espera a reconexão até expirar (sendGate).
 */

/** Chave de build dos textos de posse (aba dos números, janela do QR e /conectar). Só "1" liga. */
export function posseUiLigada(env: string | undefined | null = import.meta.env?.VITE_WHATSAPP_POSSE_ENABLED): boolean {
  return env === '1';
}

/** Chave de build do aviso de limpeza. Fica desligada enquanto o backend não limpar nada ao desconectar. */
export function limpezaAvisoLigado(env: string | undefined | null = import.meta.env?.VITE_WHATSAPP_LIMPEZA_AVISO_ENABLED): boolean {
  return env === '1';
}

/** Textos novos (lote de aprovação do dono). */
export const POSSE_TEXTOS = {
  deQuemAgencia: 'O número de WhatsApp do cliente e as conversas são dele, não da agência.',
  deQuemCliente: 'O número de WhatsApp da sua empresa e as conversas são dela, não da agência.',
  tituloDesconectar: 'Se o número for desconectado',
  nadaApagado: 'Nada é apagado: as conversas que já estão no painel continuam guardadas.',
  fila: 'As mensagens na fila deste número esperam a reconexão. Se passar do prazo, não são enviadas.',
  marcacaoManual: 'O botão "Marcar como desconectado" só pausa os envios. Ele não desliga o WhatsApp no celular.',
  celular: 'Para desligar um número conectado por QR Code, abra o WhatsApp no celular, entre em Dispositivos conectados e saia deste acesso.',
  limpeza: 'Depois de desconectar, as conversas entram na limpeza, no prazo de guarda.',
} as const;

/** Quem lê: usuário do cliente vê "sua empresa"; a agência vê "do cliente". */
export function fraseDeQuem(leitorCliente: boolean): string {
  return leitorCliente ? POSSE_TEXTOS.deQuemCliente : POSSE_TEXTOS.deQuemAgencia;
}

/** Com a limpeza ligada, o aviso dela entra no lugar do "nada é apagado" (os dois juntos se contradizem). */
function destinoDasConversas(limpeza?: boolean): string {
  return (limpeza ?? limpezaAvisoLigado()) ? POSSE_TEXTOS.limpeza : POSSE_TEXTOS.nadaApagado;
}

/**
 * Aviso do painel. A frase de posse vai no cartão de cada número em `chavesProprias`; número compartilhado
 * da agência (clientId null) não entra. null = chave desligada, sem cliente ou sem número dele (nada muda na tela).
 */
export function avisoPainel(o: {
  clientId: string;
  leitorCliente: boolean;
  instances: ReadonlyArray<{ instanceKey: string; clientId?: string | null; statusSource?: string }>;
  ligada?: boolean;
  limpeza?: boolean;
}): { deQuem: string; chavesProprias: string[]; titulo: string; itens: string[] } | null {
  if (!(o.ligada ?? posseUiLigada()) || !o.clientId) return null;
  const proprios = o.instances.filter((i) => i.clientId === o.clientId);
  if (!proprios.length) return null;
  const itens: string[] = [destinoDasConversas(o.limpeza), POSSE_TEXTOS.fila];
  if (proprios.some((i) => i.statusSource !== 'gateway')) itens.push(POSSE_TEXTOS.marcacaoManual);
  itens.push(POSSE_TEXTOS.celular);
  return {
    deQuem: fraseDeQuem(o.leitorCliente),
    chavesProprias: proprios.map((i) => i.instanceKey),
    titulo: POSSE_TEXTOS.tituloDesconectar,
    itens,
  };
}

/** Linhas da página /conectar (número oficial, sempre do cliente). null = chave de posse desligada. */
export function linhasConectar(o: { ligada?: boolean; limpeza?: boolean } = {}): { deQuem: string; desconexao: string } | null {
  if (!(o.ligada ?? posseUiLigada())) return null;
  return {
    deQuem: POSSE_TEXTOS.deQuemAgencia,
    desconexao: `${POSSE_TEXTOS.tituloDesconectar}: ${destinoDasConversas(o.limpeza)}`,
  };
}

/** Linha da janela do QR: só para número deste cliente (número compartilhado da agência não é dele). */
export function linhaDoQr(o: {
  clientId: string;
  chipClientId: string | null | undefined;
  leitorCliente: boolean;
  ligada?: boolean;
}): string | null {
  if (!(o.ligada ?? posseUiLigada()) || !o.clientId || o.chipClientId !== o.clientId) return null;
  return fraseDeQuem(o.leitorCliente);
}
