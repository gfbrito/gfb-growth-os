// 1.24: resposta do connect do QR. O corpo do texto de risco vem do servidor (fonte única).

export const QR_RISCO_TITULO = 'Risco da conexão por QR Code';
export const QR_RISCO_CAIXA = 'Li e entendo o risco';
export const QR_RISCO_BOTAO = 'Aceitar e conectar';
export const QR_RISCO_SO_DONO = 'Só o dono da agência pode aceitar este risco.';
export const QR_ERRO_PADRAO = 'Não foi possível gerar o QR Code agora.';

export interface QrRiskPrompt {
  versao: string;
  texto: string;
  podeAceitar: boolean;
}

export type ConnectResult =
  | { tipo: 'qr'; qr: string }
  | ({ tipo: 'pedir_aceite' } & QrRiskPrompt)
  | { tipo: 'erro'; mensagem: string };

export function interpretarConnect(status: number, data: unknown): ConnectResult {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  if (status === 409 && d.code === 'QR_RISCO_SEM_ACEITE' && typeof d.versao === 'string' && typeof d.texto === 'string') {
    return { tipo: 'pedir_aceite', versao: d.versao, texto: d.texto, podeAceitar: d.podeAceitar === true };
  }
  if (status >= 200 && status < 300 && typeof d.qrCodeBase64 === 'string' && d.qrCodeBase64) {
    return { tipo: 'qr', qr: d.qrCodeBase64 };
  }
  return { tipo: 'erro', mensagem: typeof d.error === 'string' && d.error ? d.error : QR_ERRO_PADRAO };
}
