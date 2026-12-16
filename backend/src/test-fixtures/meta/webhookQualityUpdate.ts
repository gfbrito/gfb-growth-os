// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const webhookQualityFlagged = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "102290129340398",
      time: 1765800400,
      changes: [
        {
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "FLAGGED",
            current_limit: "TIER_1K",
            max_daily_conversation_per_phone: 1000,
          },
        },
      ],
    },
  ],
} as const;

export const webhookQualityYellow = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "102290129340398",
      time: 1765800410,
      changes: [
        {
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "YELLOW",
            current_quality_rating: "YELLOW",
            current_limit: "TIER_1K",
            max_daily_conversation_per_phone: 1000,
          },
        },
      ],
    },
  ],
} as const;

export const webhookQualityRed = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "102290129340398",
      time: 1765800415,
      changes: [
        {
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "RED",
            current_quality_rating: "RED",
            current_limit: "TIER_1K",
            max_daily_conversation_per_phone: 1000,
          },
        },
      ],
    },
  ],
} as const;

export const webhookQualityDowngrade = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "102290129340398",
      time: 1765800420,
      changes: [
        {
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "DOWNGRADE",
            current_limit: "TIER_250",
            old_limit: "TIER_1K",
            max_daily_conversation_per_phone: 250,
          },
        },
      ],
    },
  ],
} as const;

export const webhookQualityUpgrade = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "102290129340398",
      time: 1765800480,
      changes: [
        {
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "UPGRADE",
            current_limit: "TIER_10K",
            max_daily_conversation_per_phone: 10000,
          },
        },
      ],
    },
  ],
} as const;

export const webhookQualityOnboarding = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "102290129340398",
      time: 1765800300,
      changes: [
        {
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "ONBOARDING",
            current_limit: "TIER_250",
            max_daily_conversation_per_phone: 250,
          },
        },
      ],
    },
  ],
} as const;

export const webhookQualityUnflagged = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "102290129340398",
      time: 1765800500,
      changes: [
        {
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "UNFLAGGED",
            current_limit: "TIER_1K",
            max_daily_conversation_per_phone: 1000,
          },
        },
      ],
    },
  ],
} as const;
