import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma, toJson } from "../../services/db.js";
import { generateSnippet } from "./snippet/snippetBuilder.js";
import { enqueueCapiEventTx, kickCapiSender } from "../capi/capi.outbox.js";
import { buildUserData } from "../capi/capi.userData.js";
import { logger } from "../../utils/logger.js";
import { parseBeaconBody } from "../../middlewares/bodyPolicy.js";
import { hashIp, hashedUserData, parseBrowserEvent, parseCheckoutIntent, trackingBaseUrl } from "./tracking.ingest.js";
import { env } from "../../config/env.js";

/** Pixel cadastrado em client_pixels e ativo; senão null. */
async function activePixel(pixelKey: string) {
  const pixel = await prisma.clientPixel.findUnique({
    where: { pixelKey },
    select: { pixelId: true, pixelKey: true, isActive: true, clientId: true, firePageView: true },
  });
  return pixel?.isActive ? pixel : null;
}

/**
 * Serves dynamic JavaScript tracking snippet /s/:pixel_key.js
 * Só para pixel cadastrado na tela (client_pixels) e ativo (TRK-3): sem fallback para
 * Client.pixelKey, porque a coleta exige o ClientPixel e descartaria tudo.
 */
export async function serveSnippet(req: Request, res: Response): Promise<void> {
  const pixelKey = String(req.params.pixel_key);

  try {
    const pixel = /^[A-Za-z0-9_-]{1,100}$/.test(pixelKey) ? await activePixel(pixelKey) : null;
    if (!pixel) {
      res.status(404).type("text/javascript").send("/* GFB Pixel not found or inactive */");
      return;
    }

    const script = generateSnippet(pixel.pixelKey, pixel.pixelId, trackingBaseUrl({ PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL, API_BASE_URL: env.API_BASE_URL }), { firePageView: pixel.firePageView });

    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600"); // Cache 1 hour
    res.send(script);
  } catch (err: any) {
    logger.error({ pixelKey, err: err.message }, "Error serving CAPI snippet");
    res.status(500).type("text/javascript").send("/* Snippet generation error */");
  }
}

/**
 * Ingests browser events from the snippet (POST /api/events).
 * Corpo JSON ou text/plain (sendBeacon). Allowlist de eventos, pixel ativo, dedupe por
 * (pixel, event_id, evento), PII só em hash no banco; o envio sai pela fila única da Meta.
 */
export async function receiveEvent(req: Request, res: Response): Promise<void> {
  const parsed = parseBrowserEvent(parseBeaconBody(req.body), new Date());
  if (!parsed.ok) {
    res.status(parsed.status).json({ error: parsed.error, code: parsed.code });
    return;
  }
  const ev = parsed.event;
  // req.ip já respeita o trust proxy (X-Forwarded-For só dos proxies confiáveis)
  const ipAddress = req.ip || null;
  const userAgent = String(req.headers["user-agent"] || "").slice(0, 500) || null;

  const pixel = await activePixel(ev.pixelKey);
  if (!pixel) {
    res.status(404).json({ error: "Pixel não encontrado ou inativo", code: "PIXEL_INACTIVE" });
    return;
  }

  const clientId = pixel.clientId;
  try {
    // Evento bruto + linha na fila única da Meta (SA-1), na mesma transação.
    // O envio sai pelo worker de modules/capi (timeout, reenvio, disjuntor por pixel).
    await prisma.$transaction(async (tx) => {
      const raw = await tx.eventRaw.create({
        data: {
          pixelKey: ev.pixelKey,
          eventName: ev.eventName,
          eventId: ev.eventId,
          eventSource: "website",
          url: ev.url,
          referrer: ev.referrer,
          fbp: ev.fbp,
          fbc: ev.fbc,
          capiUid: ev.capiIdx,
          externalId: ev.externalId,
          ipAddress: hashIp(ipAddress),
          userAgent,
          customData: toJson(ev.customData),
          userData: toJson(hashedUserData({ email: ev.email, phone: ev.phone })),
          utms: Object.keys(ev.utms).length ? toJson(ev.utms) : undefined,
          capiStatus: "PENDING",
        },
      });
      await enqueueCapiEventTx(tx, {
        clientId,
        kind: "web",
        source: "EVENT_RAW",
        sourceId: raw.id,
        eventId: ev.eventId,
        eventName: ev.eventName,
        eventTime: ev.eventTime,
        datasetId: pixel.pixelId,
        event: {
          action_source: "website",
          ...(ev.url ? { event_source_url: ev.url } : {}),
          user_data: buildUserData({ email: ev.email, phone: ev.phone, fbp: ev.fbp, fbc: ev.fbc, ip: ipAddress, userAgent, externalId: ev.externalId }),
          ...(Object.keys(ev.customData).length ? { custom_data: ev.customData } : {}),
        },
      });
    });
  } catch (err: any) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      // Beacon repetido: o evento já foi gravado e enfileirado (TRK-12)
      res.status(200).json({ success: true, eventId: ev.eventId, duplicate: true });
      return;
    }
    logger.error({ err: err.message, eventId: ev.eventId, pixelKey: ev.pixelKey }, "Falha ao gravar evento do site");
    res.status(500).json({ error: "Falha ao gravar o evento", code: "EVENT_STORE_FAILED" });
    return;
  }
  res.status(200).json({ success: true, eventId: ev.eventId });
  kickCapiSender(clientId);
}

/**
 * Ingests checkout intent token from landing page (POST /api/checkout-intent).
 * Guarda fbp/fbc/IP/UA/landing do clique para o Purchase do webhook de venda (SA-2).
 */
export async function receiveCheckoutIntent(req: Request, res: Response): Promise<void> {
  const parsed = parseCheckoutIntent(parseBeaconBody(req.body));
  if (!parsed.ok) {
    res.status(parsed.status).json({ error: parsed.error, code: parsed.code });
    return;
  }
  const it = parsed.intent;
  const ipAddress = req.ip || null;
  const userAgent = String(req.headers["user-agent"] || "").slice(0, 500) || null;

  const pixel = await activePixel(it.pixelKey);
  if (!pixel) {
    res.status(404).json({ error: "Pixel não encontrado ou inativo", code: "PIXEL_INACTIVE" });
    return;
  }

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  const utms = Object.keys(it.utms).length ? toJson(it.utms) : undefined;
  try {
    await prisma.checkoutIntent.upsert({
      where: { capiIdx: it.capiIdx },
      // O clique mais recente vale (IP/UA/landing atualizados para o match do Purchase)
      update: {
        fbp: it.fbp ?? undefined,
        fbc: it.fbc ?? undefined,
        externalId: it.externalId ?? undefined,
        checkoutUrl: it.checkoutUrl ?? undefined,
        landingUrl: it.landingUrl ?? undefined,
        ipAddress: ipAddress ?? undefined,
        userAgent: userAgent ?? undefined,
        utms,
        expiresAt,
      },
      create: {
        capiIdx: it.capiIdx,
        pixelKey: it.pixelKey,
        fbp: it.fbp,
        fbc: it.fbc,
        externalId: it.externalId,
        ipAddress,
        userAgent,
        landingUrl: it.landingUrl,
        checkoutUrl: it.checkoutUrl,
        utms,
        expiresAt,
      },
    });
  } catch (err: any) {
    logger.error({ err: err.message, capiIdx: it.capiIdx }, "Failed to record checkout intent");
    res.status(500).json({ error: "Falha ao gravar o checkout", code: "INTENT_STORE_FAILED" });
    return;
  }
  res.status(200).json({ success: true, capiIdx: it.capiIdx });
}
