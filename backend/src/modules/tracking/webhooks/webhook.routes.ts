import { Router } from "express";
import { wrapAsyncRouter } from "../../../utils/asyncHandler.js";
import { handleKiwifyWebhook } from "./webhook.controller.js";
import { createLeadgenRouter, leadgenDeps } from "../../traffic/leadgen.webhook.js";
import { createWhatsAppCloudRouter, whatsappCloudDeps } from "../../channels/whatsappCloud.webhook.js";
import { createInstagramRouter, instagramDeps } from "../../instagram/instagram.webhook.js";

import { createEvolutionRouter, evolutionDeps } from "../../channels/evolution.webhook.js";
import { createEvogoRouter, evogoDeps } from "../../channels/evogo.webhook.js";

// Erros async (rejeições) vão para o handler global em vez de derrubar o processo
const router = wrapAsyncRouter(Router());

// Payment Webhooks
router.post("/api/webhook/kiwify/:pixel_key", handleKiwifyWebhook);

// Webhook leadgen da Meta (V2a/b). Fechado até ligar o grupo meta_webhooks e o segredo (D57).
router.use(createLeadgenRouter(leadgenDeps()));

// Webhook do Instagram (IG.2r). Fechado do mesmo jeito: grupo meta_webhooks e segredo (D92).
router.use(createInstagramRouter(instagramDeps()));
router.use(createWhatsAppCloudRouter(whatsappCloudDeps()));
router.use(createEvogoRouter(evogoDeps()));
router.use(createEvolutionRouter(evolutionDeps()));

export const webhookRoutes = router;
