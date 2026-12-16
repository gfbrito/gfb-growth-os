/**
 * V3.14b (C3): testes unitários puros do teto diário do número mestre e da recusa de MARKETING.
 * Sem banco, sem services/db.js e sem config/env.ts (roda em `npm test` sem variáveis de ambiente).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTemplateForSend } from "./templateParams.js";
import {
  MASTER_CAP_ALERT_PCT,
  MASTER_COUNT_RETENTION_DAYS,
  MASTER_DAILY_CAP_DEFAULT,
  MASTER_DAILY_CAP_HARD_MAX,
  MASTER_DAILY_CAP_MIN,
  MASTER_MARKETING_REFUSED_TEXT,
  brtDayKey,
  extractTemplateWebhookUpdates,
  mapTemplateWebhookStatus,
  masterCapAlertText,
  masterCapAlertThreshold,
  masterCapEnabled,
  masterCapReachedText,
  masterGuardActive,
  masterMarketingReclassifiedText,
  resetMasterCapWarnForTests,
  shouldRefundMasterCapSlot,
  validateMasterCapChange,
  warnMasterCapMissingTemplatesOnce,
} from "./masterCap.js";
import { OTHER_ENV } from "../../config/flags.js";
import { nivelDaChave, primeiraAcao } from "../ops/alertLevels.js";

test("WHATSAPP_MASTER_CAP_ENABLED nasce desligada, depende de WHATSAPP_TEMPLATES_ENABLED e avisa uma vez sem ela", () => {
  assert.ok("WHATSAPP_MASTER_CAP_ENABLED" in OTHER_ENV, "flag nova precisa estar em config/flags.ts (OTHER_ENV)");
  assert.match(OTHER_ENV.WHATSAPP_MASTER_CAP_ENABLED, /WHATSAPP_TEMPLATES_ENABLED/);
  const prevCap = process.env.WHATSAPP_MASTER_CAP_ENABLED;
  const prevTpl = process.env.WHATSAPP_TEMPLATES_ENABLED;
  try {
    delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    assert.equal(masterCapEnabled(), false);
    assert.equal(masterGuardActive(), false);

    process.env.WHATSAPP_MASTER_CAP_ENABLED = "true";
    assert.equal(masterCapEnabled(), false);
    process.env.WHATSAPP_MASTER_CAP_ENABLED = "0";
    assert.equal(masterCapEnabled(), false);

    // Só WHATSAPP_MASTER_CAP_ENABLED=1 sem WHATSAPP_TEMPLATES_ENABLED=1 -> inativa
    process.env.WHATSAPP_MASTER_CAP_ENABLED = "1";
    assert.equal(masterCapEnabled(), true);
    assert.equal(masterGuardActive(), false);

    // Com as duas ligadas -> ativa
    process.env.WHATSAPP_TEMPLATES_ENABLED = "1";
    assert.equal(masterGuardActive(), true);

    // Aviso único no log
    resetMasterCapWarnForTests();
    const warns: string[] = [];
    const log = { info: () => {}, warn: (o: object, m: string) => warns.push(JSON.stringify(o) + m) };
    assert.equal(warnMasterCapMissingTemplatesOnce(log), true);
    assert.equal(warnMasterCapMissingTemplatesOnce(log), false);
    assert.equal(warns.length, 1);
    assert.match(warns[0], /WHATSAPP_TEMPLATES_ENABLED/);
  } finally {
    resetMasterCapWarnForTests();
    if (prevCap === undefined) delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    else process.env.WHATSAPP_MASTER_CAP_ENABLED = prevCap;
    if (prevTpl === undefined) delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    else process.env.WHATSAPP_TEMPLATES_ENABLED = prevTpl;
  }
});

test("padrão conservador do teto diário, limiar de 80%, retenção de 7 dias e virada de dia em Brasília (UTC-3)", () => {
  assert.equal(MASTER_DAILY_CAP_DEFAULT, 250);
  assert.equal(MASTER_DAILY_CAP_MIN, 1);
  assert.equal(MASTER_CAP_ALERT_PCT, 80);
  assert.equal(MASTER_COUNT_RETENTION_DAYS, 7);
  assert.equal(masterCapAlertThreshold(250), 200);
  assert.equal(masterCapAlertThreshold(500), 400);
  assert.equal(masterCapAlertThreshold(5), 4);
  assert.equal(masterCapAlertThreshold(1), 1);

  assert.equal(brtDayKey(new Date("2026-12-16T02:59:59.999Z")), "2026-12-15");
  assert.equal(brtDayKey(new Date("2026-12-16T03:00:00.000Z")), "2026-12-16");
});

test("ADMIN só pode configurar o teto do mestre para baixo; OWNER pode subir e baixar; demais papéis recebem 403", () => {
  assert.deepEqual(
    validateMasterCapChange({ role: "ADMIN", scoped: false, currentCap: 250, requestedCap: 100, motivo: "contenção de volume" }),
    { ok: true, nextCap: 100 },
  );
  assert.deepEqual(
    validateMasterCapChange({ role: "ADMIN", scoped: false, currentCap: 100, requestedCap: 50, motivo: "teste piloto" }),
    { ok: true, nextCap: 50 },
  );

  const sobePadrao = validateMasterCapChange({ role: "ADMIN", scoped: false, currentCap: 250, requestedCap: 251, motivo: "mais envios" });
  assert.equal(sobePadrao.ok, false);
  if (!sobePadrao.ok) {
    assert.equal(sobePadrao.status, 403);
    assert.equal(sobePadrao.code, "CAP_INCREASE_FORBIDDEN");
  }
  const sobeReduzido = validateMasterCapChange({ role: "ADMIN", scoped: false, currentCap: 100, requestedCap: 150, motivo: "voltar teto" });
  assert.equal(sobeReduzido.ok, false);
  if (!sobeReduzido.ok) {
    assert.equal(sobeReduzido.status, 403);
    assert.equal(sobeReduzido.code, "CAP_INCREASE_FORBIDDEN");
  }

  assert.deepEqual(
    validateMasterCapChange({ role: "OWNER", scoped: false, currentCap: 100, requestedCap: 250, motivo: "fim do piloto" }),
    { ok: true, nextCap: 250 },
  );
  assert.deepEqual(
    validateMasterCapChange({ role: "SUPER_ADMIN", scoped: false, currentCap: 250, requestedCap: 500, motivo: "aumento aprovado" }),
    { ok: true, nextCap: 500 },
  );

  for (const [role, scoped] of [
    ["GESTOR", false],
    ["GESTOR", true],
    ["CLIENT", true],
    ["COLLABORATOR", true],
    ["ADMIN", true],
    ["OWNER", true],
  ] as const) {
    const r = validateMasterCapChange({ role, scoped, currentCap: 250, requestedCap: 50, motivo: "motivo" });
    assert.equal(r.ok, false, `${role} scoped=${scoped}`);
    if (!r.ok) assert.equal(r.status, 403);
  }

  for (const bad of [0, -1, 1.5, Number.NaN, MASTER_DAILY_CAP_HARD_MAX + 1, "abc"]) {
    const r = validateMasterCapChange({ role: "OWNER", scoped: false, currentCap: 250, requestedCap: bad, motivo: "motivo" });
    assert.equal(r.ok, false, `cap=${String(bad)}`);
    if (!r.ok) assert.equal(r.status, 400);
  }
  const semMotivo = validateMasterCapChange({ role: "OWNER", scoped: false, currentCap: 250, requestedCap: 100, motivo: "   " });
  assert.equal(semMotivo.ok, false);
  if (!semMotivo.ok) {
    assert.equal(semMotivo.status, 400);
    assert.equal(semMotivo.code, "MOTIVO_OBRIGATORIO");
  }
});

test("shouldRefundMasterCapSlot: devolve só em 4xx definitivo sem limite; ambíguo, 5xx, 429 e limites não devolvem", () => {
  // Recusa definitiva 4xx sem limite -> devolve
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: false, httpStatus: 400, code: 131026 }), true);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: false, httpStatus: 401, code: 190 }), true);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: false, httpStatus: 400, code: 132000 }), true);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: false, httpStatus: 400, code: null }), true);

  // Sucesso, ambíguo, 5xx, 429 e códigos de limite -> NÃO devolvem
  assert.equal(shouldRefundMasterCapSlot({ ok: true, ambiguo: false, httpStatus: 200, code: null }), false);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: true, httpStatus: null, code: null }), false);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: true, httpStatus: 200, code: null }), false);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: true, httpStatus: 400, code: 131026 }), false);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: false, httpStatus: 500, code: 131000 }), false);
  assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: false, httpStatus: 429, code: 130429 }), false);
  for (const limitCode of [4, 80007, 130429, 131048, 131049, 131056]) {
    assert.equal(shouldRefundMasterCapSlot({ ok: false, ambiguo: false, httpStatus: 400, code: limitCode }), false, `code=${limitCode}`);
  }
});

test("mapTemplateWebhookStatus e extractTemplateWebhookUpdates: REINSTATED vira APPROVED; FLAGGED e desconhecidos são ignorados", () => {
  assert.equal(mapTemplateWebhookStatus("REINSTATED"), "APPROVED");
  assert.equal(mapTemplateWebhookStatus("reinstated"), "APPROVED");
  for (const ok of ["APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED"]) {
    assert.equal(mapTemplateWebhookStatus(ok), ok);
  }
  for (const ignored of ["FLAGGED", "flagged", "IN_APPEAL", "LIMIT_EXCEEDED", "PENDING_DELETION", "QUALQUER_COISA", "", null]) {
    assert.equal(mapTemplateWebhookStatus(ignored), null, `deveria ignorar ${String(ignored)}`);
  }

  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "102290129340398",
        changes: [
          {
            field: "template_category_update",
            value: {
              message_template_id: 123456789,
              message_template_name: "aviso_lead_novo",
              message_template_language: "pt_BR",
              previous_category: "UTILITY",
              new_category: "marketing",
            },
          },
          {
            field: "message_template_status_update",
            value: {
              event: "paused",
              message_template_id: "987654321",
              message_template_name: "relatorio_mensal",
              message_template_language: "pt_BR",
              reason: "LOW_QUALITY",
            },
          },
          {
            field: "message_template_status_update",
            value: {
              event: "REINSTATED",
              message_template_name: "aviso_teste",
              message_template_language: "pt_BR",
              reason: "NONE",
            },
          },
          {
            field: "message_template_status_update",
            value: {
              event: "FLAGGED",
              message_template_name: "aviso_lead_novo",
              message_template_language: "pt_BR",
              reason: "NONE",
            },
          },
          {
            field: "message_template_status_update",
            value: {
              event: "LIMIT_EXCEEDED",
              message_template_name: "aviso_lead_novo",
              message_template_language: "pt_BR",
            },
          },
          {
            field: "messages",
            value: { metadata: { phone_number_id: "111" }, messages: [{ id: "wamid.1" }] },
          },
          {
            field: "template_category_update",
            value: { message_template_name: "incompleto" },
          },
        ],
      },
    ],
  };

  assert.deepEqual(extractTemplateWebhookUpdates(payload), [
    {
      wabaId: "102290129340398",
      field: "template_category_update",
      name: "aviso_lead_novo",
      language: "pt_BR",
      metaTemplateId: "123456789",
      newCategory: "MARKETING",
      newStatus: null,
      statusReason: null,
    },
    {
      wabaId: "102290129340398",
      field: "message_template_status_update",
      name: "relatorio_mensal",
      language: "pt_BR",
      metaTemplateId: "987654321",
      newCategory: null,
      newStatus: "PAUSED",
      statusReason: "LOW_QUALITY",
    },
    {
      wabaId: "102290129340398",
      field: "message_template_status_update",
      name: "aviso_teste",
      language: "pt_BR",
      metaTemplateId: null,
      newCategory: null,
      newStatus: "APPROVED",
      statusReason: null,
    },
  ]);
});

test("checkTemplateForSend: exige ambas as chaves no padrão; ligada recusa MARKETING só no MASTER", async () => {
  const mkDb = (row: unknown) => ({
    whatsAppTemplate: {
      findUnique: async () => row as never,
    },
  });
  const input = { templateName: "aviso_lead_novo", languageCode: "pt_BR" };
  const masterMarketingRow = {
    status: "APPROVED",
    category: "MARKETING",
    missingSince: null,
    parameterSpec: [],
    whatsappCloudAccount: { channelAccount: { scope: "MASTER" } },
  };
  const masterUtilityRow = {
    status: "APPROVED",
    category: "UTILITY",
    missingSince: null,
    parameterSpec: [],
    whatsappCloudAccount: { channelAccount: { scope: "MASTER" } },
  };
  const clientMarketingRow = {
    status: "APPROVED",
    category: "MARKETING",
    missingSince: null,
    parameterSpec: [],
    whatsappCloudAccount: { channelAccount: { scope: "CLIENT" } },
  };

  const prevCap = process.env.WHATSAPP_MASTER_CAP_ENABLED;
  const prevTpl = process.env.WHATSAPP_TEMPLATES_ENABLED;
  try {
    // Desligadas ou só WHATSAPP_MASTER_CAP_ENABLED=1 sem WHATSAPP_TEMPLATES_ENABLED=1: não recusa
    delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    assert.deepEqual(await checkTemplateForSend("wa-m", input, mkDb(masterMarketingRow)), { ok: true });
    process.env.WHATSAPP_MASTER_CAP_ENABLED = "1";
    assert.deepEqual(await checkTemplateForSend("wa-m", input, mkDb(masterMarketingRow)), { ok: true });

    // Ambas ligadas: recusa MARKETING no MASTER
    process.env.WHATSAPP_TEMPLATES_ENABLED = "1";
    const refused = await checkTemplateForSend("wa-m", input, mkDb(masterMarketingRow));
    assert.equal(refused.ok, false);
    if (!refused.ok) {
      assert.equal(refused.code, "MARKETING_BLOCKED");
      assert.equal(refused.erros[0], MASTER_MARKETING_REFUSED_TEXT);
      assert.match(refused.erros[0], /MARKETING/);
      assert.match(refused.erros[0], /mestre/i);
    }

    const lower = await checkTemplateForSend("wa-m", input, mkDb({ ...masterMarketingRow, category: "marketing" }));
    assert.equal(lower.ok, false);
    if (!lower.ok) assert.equal(lower.code, "MARKETING_BLOCKED");

    // UTILITY no MASTER e MARKETING em CLIENT passam
    assert.deepEqual(await checkTemplateForSend("wa-m", input, mkDb(masterUtilityRow)), { ok: true });
    assert.deepEqual(await checkTemplateForSend("wa-c", input, mkDb(clientMarketingRow)), { ok: true });
  } finally {
    if (prevCap === undefined) delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    else process.env.WHATSAPP_MASTER_CAP_ENABLED = prevCap;
    if (prevTpl === undefined) delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    else process.env.WHATSAPP_TEMPLATES_ENABLED = prevTpl;
  }
});

test("textos verdadeiros (sem prometer desvio EvoGo, sem travessão e sem emoji) e prefixos em alertLevels", () => {
  const textos = [
    MASTER_MARKETING_REFUSED_TEXT,
    masterCapReachedText(250),
    masterCapAlertText(400, 500),
    masterMarketingReclassifiedText("aviso_lead_novo", "pt_BR"),
    primeiraAcao("master-cap:x"),
    primeiraAcao("master-marketing:x"),
  ];
  assert.equal(
    masterCapReachedText(250),
    "Teto diário do número mestre atingido (250 envios hoje). Novos envios pelo mestre ficam recusados até a meia-noite.",
  );
  assert.equal(
    masterCapAlertText(400, 500),
    "Número da agência: 80% do teto de hoje (400 de 500 envios). Ao atingir o teto, novos envios pelo mestre ficam recusados até a meia-noite.",
  );
  for (const t of textos) {
    assert.ok(!/evogo/i.test(t), `texto não pode prometer desvio para EvoGo: ${t}`);
    assert.ok(!t.includes("—"), `travessão proibido em: ${t}`);
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(t), `emoji proibido em: ${t}`);
  }
  assert.equal(nivelDaChave("master-cap:org1:wa1:2026-12-16"), "aviso");
  assert.equal(nivelDaChave("master-marketing:org1:wa1:aviso_lead_novo"), "critico");
});
