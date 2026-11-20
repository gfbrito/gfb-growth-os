import { Router } from "express";
import { wrapAsyncRouter } from "../../../utils/asyncHandler.js";
import { handleKiwifyWebhook } from "./webhook.controller.js";

// Erros async (rejeições) vão para o handler global em vez de derrubar o processo
const router = wrapAsyncRouter(Router());

// Payment Webhooks
router.post("/api/webhook/kiwify/:pixel_key", handleKiwifyWebhook);

export const webhookRoutes = router;
