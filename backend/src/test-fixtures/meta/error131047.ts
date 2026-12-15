// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const error131047ApiResponse = {
  status: 400,
  body: {
    error: {
      message: "(#131047) Re-engagement message",
      type: "OAuthException",
      code: 131047,
      error_data: {
        messaging_product: "whatsapp",
        details: "Message failed to send because more than 24 hours have passed since the customer last replied to this number.",
      },
      fbtrace_id: "fbtrace-example-131047",
    },
  },
} as const;

export const error131047Webhook = {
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
                id: "wamid.example-err-131047",
                status: "failed",
                timestamp: "1734264135",
                recipient_id: "5511999990001",
                errors: [
                  {
                    code: 131047,
                    title: "Re-engagement message",
                    message: "Re-engagement message",
                    error_data: {
                      details: "Message failed to send because more than 24 hours have passed since the customer last replied to this number.",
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
