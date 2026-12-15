// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const error131051ApiResponse = {
  status: 400,
  body: {
    error: {
      message: "(#131051) Unsupported message type",
      type: "OAuthException",
      code: 131051,
      error_data: {
        messaging_product: "whatsapp",
        details: "Message type is not currently supported.",
      },
      fbtrace_id: "fbtrace-example-131051",
    },
  },
} as const;

export const error131051Webhook = {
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
                id: "wamid.example-err-131051",
                status: "failed",
                timestamp: "1734264110",
                recipient_id: "5511999990001",
                errors: [
                  {
                    code: 131051,
                    title: "Unsupported message type",
                    message: "Unsupported message type",
                    error_data: {
                      details: "Message type is not currently supported.",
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
