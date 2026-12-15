// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const sendTemplateRequest = {
  messaging_product: "whatsapp",
  to: "5511999990001",
  type: "template",
  template: {
    name: "aviso_novo_lead",
    language: { code: "pt_BR" },
    components: [
      {
        type: "body",
        parameters: [
          { type: "text", text: "Maria Exemplo" },
          { type: "text", text: "Campanha Exemplo" },
        ],
      },
    ],
  },
} as const;

export const sendTemplateOkResponse = {
  status: 200,
  body: {
    messaging_product: "whatsapp",
    contacts: [
      {
        input: "5511999990001",
        wa_id: "5511999990001",
      },
    ],
    messages: [
      {
        id: "wamid.example-template-ok-001",
        message_status: "accepted",
      },
    ],
  },
} as const;
