// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

import { sendTemplateRequest, sendTemplateOkResponse } from "./sendTemplateOk.js";
import { error131048ApiResponse, error131048Webhook } from "./error131048.js";
import { error131051ApiResponse, error131051Webhook } from "./error131051.js";
import { error131026ApiResponse, error131026Webhook } from "./error131026.js";
import { error470ApiResponse, error470Webhook } from "./error470.js";
import { error131047ApiResponse, error131047Webhook } from "./error131047.js";
import { error190ApiResponse } from "./error190.js";
import { webhookStatusSent, webhookStatusDelivered, webhookStatusRead, webhookStatusFailed } from "./webhookStatus.js";
import { webhookInboundText, webhookInboundMedia, webhookVerificationQuery } from "./webhookInbound.js";
import { messageTemplatesPage1, messageTemplatesPage2, MESSAGE_TEMPLATES_PAGE2_URL } from "./messageTemplatesList.js";
import {
  webhookQualityDowngrade,
  webhookQualityFlagged,
  webhookQualityOnboarding,
  webhookQualityRed,
  webhookQualityUnflagged,
  webhookQualityUpgrade,
  webhookQualityYellow,
} from "./webhookQualityUpdate.js";

export {
  sendTemplateRequest,
  sendTemplateOkResponse,
  error131048ApiResponse,
  error131048Webhook,
  error131051ApiResponse,
  error131051Webhook,
  error131026ApiResponse,
  error131026Webhook,
  error470ApiResponse,
  error470Webhook,
  error131047ApiResponse,
  error131047Webhook,
  error190ApiResponse,
  webhookStatusSent,
  webhookStatusDelivered,
  webhookStatusRead,
  webhookStatusFailed,
  webhookInboundText,
  webhookInboundMedia,
  webhookVerificationQuery,
  messageTemplatesPage1,
  messageTemplatesPage2,
  MESSAGE_TEMPLATES_PAGE2_URL,
  webhookQualityFlagged,
  webhookQualityYellow,
  webhookQualityRed,
  webhookQualityDowngrade,
  webhookQualityUpgrade,
  webhookQualityOnboarding,
  webhookQualityUnflagged,
};

export const META_FIXTURE_HEADER = "PROVISÓRIA, não capturada; trocar pela captura real (V3.12)";
export const META_FIXTURE_DATE = "2026-12-15";
export const META_FIXTURE_GRAPH_VERSION = "v22.0";

export const metaFixtures = {
  sendTemplateRequest,
  sendTemplateOkResponse,
  apiErrors: {
    131048: error131048ApiResponse,
    131051: error131051ApiResponse,
    131026: error131026ApiResponse,
    470: error470ApiResponse,
    131047: error131047ApiResponse,
    190: error190ApiResponse,
  },
  webhooks: {
    statusSent: webhookStatusSent,
    statusDelivered: webhookStatusDelivered,
    statusRead: webhookStatusRead,
    statusFailed: webhookStatusFailed,
    error131048: error131048Webhook,
    error131051: error131051Webhook,
    error131026: error131026Webhook,
    error470: error470Webhook,
    error131047: error131047Webhook,
    inboundText: webhookInboundText,
    inboundMedia: webhookInboundMedia,
    qualityFlagged: webhookQualityFlagged,
    qualityYellow: webhookQualityYellow,
    qualityRed: webhookQualityRed,
    qualityDowngrade: webhookQualityDowngrade,
    qualityUpgrade: webhookQualityUpgrade,
    qualityOnboarding: webhookQualityOnboarding,
    qualityUnflagged: webhookQualityUnflagged,
  },
  verification: webhookVerificationQuery,
  templatesList: { page1: messageTemplatesPage1, page2: messageTemplatesPage2, page2Url: MESSAGE_TEMPLATES_PAGE2_URL },
} as const;
