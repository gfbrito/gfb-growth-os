/**
 * Transcrição de áudio/vídeo: só existe com um provedor configurado em MEDIA_TRANSCRIBE_PROVIDER.
 * Nenhum provedor está implementado ainda, então o padrão (vazio) e qualquer nome desconhecido
 * respondem "não configurado". Para ligar: implementar um TranscribeProvider e registrá-lo em PROVIDERS.
 */
export interface TranscribeProvider {
  name: string;
  /** Recebe o caminho absoluto do arquivo e o tipo detectado; devolve o texto. */
  transcribe(absPath: string, mime: string): Promise<{ text: string }>;
}

const PROVIDERS: Record<string, TranscribeProvider> = {};

export interface TranscribeStatus {
  configured: boolean;
  provider: string | null;
  message: string;
}

export function transcribeStatus(env: Record<string, string | undefined> = process.env): TranscribeStatus {
  const name = String(env.MEDIA_TRANSCRIBE_PROVIDER ?? "").trim().toLowerCase();
  if (!name) return { configured: false, provider: null, message: "Transcrição não configurada." };
  if (!Object.hasOwn(PROVIDERS, name)) {
    return { configured: false, provider: name, message: `Transcrição não configurada: provedor "${name}" não disponível.` };
  }
  return { configured: true, provider: name, message: "Transcrição disponível." };
}

export function getTranscribeProvider(env: Record<string, string | undefined> = process.env): TranscribeProvider | null {
  const st = transcribeStatus(env);
  return st.configured && st.provider ? PROVIDERS[st.provider] : null;
}
