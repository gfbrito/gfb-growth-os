import { Router } from "express";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import {
  serveSnippet,
  receiveEvent,
  receiveCheckoutIntent,
} from "./tracking.controller.js";

// Erros async (rejeições) vão para o handler global em vez de derrubar o processo
const router = wrapAsyncRouter(Router());

// Public Snippet Route
router.get("/s/:pixel_key.js", serveSnippet);

// Public Tracking Ingestion Routes
router.post("/api/events", receiveEvent);
router.post("/api/checkout-intent", receiveCheckoutIntent);

export const trackingRoutes = router;
