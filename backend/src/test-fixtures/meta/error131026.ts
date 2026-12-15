// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const error131026ApiResponse = {
  status: 400,
  body: {
    error: {
      message: "(#131026) Message undeliverable",
      type: "OAuthException",
      code: 131026,
      error_data: {
        messaging_product: "whatsapp",
        details: "Message Undeliverable.",
      },
      fbtrace_id: "fbtrace-example-131026",
    },
  },
} as const;

export const error131026Webhook = {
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
                id: "wamid.example-err-131026",
                status: "failed",
                timestamp: "1734264120",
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
