// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const error470ApiResponse = {
  status: 400,
  body: {
    error: {
      message: "(#470) Message failed to send because more than 24 hours have passed since the customer last replied to this number.",
      type: "OAuthException",
      code: 470,
      error_data: {
        messaging_product: "whatsapp",
        details: "Outside the 24-hour customer service window.",
      },
      fbtrace_id: "fbtrace-example-470",
    },
  },
} as const;

export const error470Webhook = {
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
                id: "wamid.example-err-470",
                status: "failed",
                timestamp: "1734264130",
                recipient_id: "5511999990001",
                errors: [
                  {
                    code: 470,
                    title: "Outside 24-hour customer service window",
                    message: "Message failed to send because more than 24 hours have passed since the customer last replied.",
                    error_data: {
                      details: "Outside the 24-hour customer service window.",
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
