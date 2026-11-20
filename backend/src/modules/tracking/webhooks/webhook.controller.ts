import { Request, Response } from "express";
import { logger } from "../../../utils/logger.js";

/**
 * Rota legada POST /api/webhook/kiwify/:pixel_key (SA-2).
 *
 * A única rota de venda é /api/webhooks/{kiwify,hotmart,eduzz}?client=<id>&key=<segredo>
 * (modules/webhooks). Ela já faz o que esta fazia (casamento com o CheckoutIntent por capiIdx,
 * status, Purchase na Meta pela fila), com autenticação. Esta responde 410 Gone para a
 * plataforma parar de reenviar e o log mostrar quem ainda aponta para cá.
 */
export async function handleKiwifyWebhook(req: Request, res: Response): Promise<void> {
  logger.warn({ path: "/api/webhook/kiwify/:pixel_key", ip: req.ip }, "Webhook Kiwify legado chamado: responde 410 (use a URL da tela do CRM)");
  res.status(410).json({
    error: "Esta URL foi desativada. Copie a URL do webhook na tela de configurações do CRM.",
    code: "WEBHOOK_URL_GONE",
  });
}
