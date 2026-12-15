// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const error131048ApiResponse = {
  status: 400,
  body: {
    error: {
      message: "(#131048) Spam Rate limit hit",
      type: "OAuthException",
      code: 131048,
      error_data: {
        messaging_product: "whatsapp",
        details: "Message failed to send because there are restrictions on how many messages can be sent from this phone number.",
      },
      fbtrace_id: "fbtrace-example-131048",
    },
  },
} as const;

export const error131048Webhook = {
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
                id: "wamid.example-err-131048",
                status: "failed",
                timestamp: "1734264100",
                recipient_id: "5511999990001",
                errors: [
                  {
                    code: 131048,
                    title: "Spam Rate limit hit",
                    message: "Spam Rate limit hit",
                    error_data: {
                      details: "Message failed to send because there are restrictions on how many messages can be sent from this phone number.",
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
