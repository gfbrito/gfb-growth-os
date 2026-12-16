// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0
// GET /<waba_id>/message_templates?fields=id,name,language,category,status,components,rejected_reason,parameter_format
// Duas páginas; a segunda vem pelo paging.next da primeira.

export const MESSAGE_TEMPLATES_PAGE2_URL =
  "https://graph.facebook.com/v22.0/102290129340398/message_templates?fields=id%2Cname%2Clanguage%2Ccategory%2Cstatus%2Ccomponents%2Crejected_reason%2Cparameter_format&limit=100&after=QVFIUmFr";

export const messageTemplatesPage1 = {
  status: 200,
  body: {
    data: [
      {
        id: "1407680676729941",
        name: "aviso_novo_lead",
        language: "pt_BR",
        category: "UTILITY",
        status: "APPROVED",
        parameter_format: "POSITIONAL",
        components: [
          { type: "HEADER", format: "TEXT", text: "Novo lead de {{1}}", example: { header_text: ["Campanha Exemplo"] } },
          {
            type: "BODY",
            text: "Chegou um lead: {{1}}, pela campanha {{2}}. As respostas a este número não são lidas.",
            example: { body_text: [["Maria Exemplo", "Campanha Exemplo"]] },
          },
          { type: "FOOTER", text: "GFB Growth OS" },
          {
            type: "BUTTONS",
            buttons: [
              { type: "URL", text: "Abrir no painel", url: "https://cliente.example.com/leads/{{1}}", example: ["https://cliente.example.com/leads/abc"] },
              { type: "QUICK_REPLY", text: "Parar avisos" },
            ],
          },
        ],
      },
      {
        id: "1407680676729942",
        name: "relatorio_mensal",
        language: "pt_BR",
        category: "UTILITY",
        status: "PENDING",
        parameter_format: "NAMED",
        components: [
          { type: "HEADER", format: "DOCUMENT", example: { header_handle: ["4::YXBwbGljYXRpb24vcGRm:ARZ"] } },
          {
            type: "BODY",
            text: "Olá {{nome}}, o relatório de {{mes}} está anexo.",
            example: { body_text_named_params: [{ param_name: "nome", example: "Maria" }, { param_name: "mes", example: "novembro" }] },
          },
        ],
      },
    ],
    paging: {
      cursors: { before: "QVFIUmJl", after: "QVFIUmFr" },
      next: MESSAGE_TEMPLATES_PAGE2_URL,
    },
  },
} as const;

export const messageTemplatesPage2 = {
  status: 200,
  body: {
    data: [
      {
        id: "1407680676729943",
        name: "promo_rejeitada",
        language: "pt_BR",
        category: "MARKETING",
        status: "REJECTED",
        rejected_reason: "INVALID_FORMAT",
        parameter_format: "POSITIONAL",
        components: [{ type: "BODY", text: "Oferta só hoje!" }],
      },
    ],
    paging: { cursors: { before: "QVFIUmFr", after: "QVFIUmZp" } },
  },
} as const;
