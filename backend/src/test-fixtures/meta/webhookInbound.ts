// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const webhookInboundText = {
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
            contacts: [
              {
                profile: { name: "Contato Exemplo" },
                wa_id: "5511999990001",
              },
            ],
            messages: [
              {
                from: "5511999990001",
                id: "wamid.example-inbound-text-001",
                timestamp: "1734264000",
                type: "text",
                text: { body: "Oi, quero saber mais" },
              },
            ],
          },
        },
      ],
    },
  ],
} as const;

export const webhookInboundMedia = {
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
            contacts: [
              {
                profile: { name: "Contato Exemplo" },
                wa_id: "5511999990001",
              },
            ],
            messages: [
              {
                from: "5511999990001",
                id: "wamid.example-inbound-media-001",
                timestamp: "1734264010",
                type: "image",
                image: {
                  id: "media-example-001",
                  mime_type: "image/jpeg",
                  sha256: "sha256-example-001",
                  caption: "Foto exemplo",
                },
              },
            ],
          },
        },
      ],
    },
  ],
} as const;

export const webhookVerificationQuery = {
  "hub.mode": "subscribe",
  "hub.verify_token": "example-verify-token",
  "hub.challenge": "challenge-example-001",
} as const;
