/**
 * Telegram como destino do alertOps (D43): token e chat vêm só do ambiente, sem banco e sem EvoGo.
 * Nunca lança. O token nunca aparece em log nem em mensagem de erro.
 */
export interface TelegramCfg {
  token: string;
  chatId: string;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

export const TELEGRAM_MAX_CHARS = 4000;
export const TELEGRAM_TIMEOUT_MS = 10_000;

/** Só devolve a configuração com token e chat preenchidos; senão null (Telegram desligado). */
export function telegramFromEnv(env: Record<string, string | undefined> = process.env): TelegramCfg | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  return token && chatId ? { token, chatId } : null;
}

function scrub(msg: string, token: string): string {
  return msg.split(token).join("***");
}

export async function sendTelegram(cfg: TelegramCfg, texto: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<{ ok: boolean; erro?: string }> {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${cfg.token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: cfg.chatId, text: texto.slice(0, TELEGRAM_MAX_CHARS) }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    return res.ok ? { ok: true } : { ok: false, erro: `Telegram respondeu ${res.status}` };
  } catch (err) {
    return { ok: false, erro: scrub((err as Error)?.message ?? String(err), cfg.token) };
  }
}
