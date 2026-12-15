// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const webhookStatusSent = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "100000000000001",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: {
              display_phone_number: "5511900000001",
              phone_number_id: "100000000000002",
            },
            statuses: [
              {
                id: "wamid.example-status-001",
                status: "sent",
                timestamp: "1734264200",
                recipient_id: "5511999990001",
                conversation: {
                  id: "conv-example-001",
                  expiration_timestamp: "1734350600",
                  origin: { type: "utility" },
                },
                pricing: {
                  billable: true,
                  pricing_model: "CBP",
                  category: "utility",
                },
              },
            ],
          },
        },
      ],
    },
  ],
} as const;

export const webhookStatusDelivered = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "100000000000001",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: {
              display_phone_number: "5511900000001",
              phone_number_id: "100000000000002",
            },
            statuses: [
              {
                id: "wamid.example-status-001",
                status: "delivered",
                timestamp: "1734264205",
                recipient_id: "5511999990001",
                conversation: {
                  id: "conv-example-001",
                  origin: { type: "utility" },
                },
                pricing: {
                  billable: true,
                  pricing_model: "CBP",
                  category: "utility",
                },
              },
            ],
          },
        },
      ],
    },
  ],
} as const;

export const webhookStatusRead = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "100000000000001",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: {
              display_phone_number: "5511900000001",
              phone_number_id: "100000000000002",
            },
            statuses: [
              {
                id: "wamid.example-status-001",
                status: "read",
                timestamp: "1734264230",
                recipient_id: "5511999990001",
              },
            ],
          },
        },
      ],
    },
  ],
} as const;

export const webhookStatusFailed = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "100000000000001",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: {
              display_phone_number: "5511900000001",
              phone_number_id: "100000000000002",
            },
            statuses: [
              {
                id: "wamid.example-status-002",
                status: "failed",
                timestamp: "1734264240",
                recipient_id: "5511999990001",
                errors: [
                  {
                    code: 131026,
                    title: "Message undeliverable",
                    message: "Message undeliverable",
                    error_data: {
                      details: "Message Undeliverable.",
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  ],
} as const;
