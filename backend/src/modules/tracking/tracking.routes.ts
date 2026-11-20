import { Router } from "express";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { parseBeaconBody } from "../../middlewares/bodyPolicy.js";
import {
  serveSnippet,
  receiveEvent,
  receiveCheckoutIntent,
} from "./tracking.controller.js";

// Erros async (rejeições) vão para o handler global em vez de derrubar o processo
const router = wrapAsyncRouter(Router());

// Rate limit da coleta pública (TRK-7): por IP do visitante e por pixel (em memória, por processo).
// CORS próprio, sem credenciais, e text/plain ficam em server.ts (antes do CORS do painel).
const TRACKING_IP_PER_MIN = Number(process.env.TRACKING_RATE_IP_PER_MIN) || 120;
const TRACKING_PIXEL_PER_MIN = Number(process.env.TRACKING_RATE_PIXEL_PER_MIN) || 3000;
const limitByIp = rateLimit({ windowMs: 60_000, max: TRACKING_IP_PER_MIN, key: (req) => `ip:${req.ip ?? ""}`, code: "TRACKING_RATE_LIMIT" });
const limitByPixel = rateLimit({
  windowMs: 60_000,
  max: TRACKING_PIXEL_PER_MIN,
  key: (req) => {
    const k = parseBeaconBody(req.body).pixelKey;
    return typeof k === "string" && k ? `px:${k.slice(0, 100)}` : `ip:${req.ip ?? ""}`;
  },
  code: "TRACKING_RATE_LIMIT",
});

// Public Snippet Route
router.get("/s/:pixel_key.js", serveSnippet);

// Public Tracking Ingestion Routes
router.post("/api/events", limitByIp, limitByPixel, receiveEvent);
router.post("/api/checkout-intent", limitByIp, limitByPixel, receiveCheckoutIntent);

export const trackingRoutes = router;
