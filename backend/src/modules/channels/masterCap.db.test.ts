/**
 * V3.14b (C3): testes contra o Postgres real:
 * - Chave desligada: nada muda (MARKETING passa, sem teto, rotas respondem 404).
 * - Recusa de MARKETING no número mestre (inclusive após reclassificação na sincronização); CLIENT não é barrado.
 * - Teto diário com padrão conservador (250), ajuste só para baixo pelo ADMIN, ajuste por OWNER, trilha em governance_events.
 * - Alerta único ao cruzar 80% do teto no dia e virada de dia BRT.
 * - Concorrência real no teto: 20 envios simultâneos (Promise.all) com teto 5 -> exatamente 5 passam, 15 recusados, 1 alerta 80%.
 * - Isolamento por organização (teto, contagem, consulta e alteração HTTP).
 * - Nenhum telefone completo, texto de parâmetro ou token nos logs.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import express, { type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { setEncryptionKeyForTests } from "../../utils/crypto.js";
import { metaFixtures } from "../../test-fixtures/meta/fixtures.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v314b${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const TOKEN_A = `EAA${randomBytes(16).toString("hex")}`;
const TOKEN_B = `EAA${randomBytes(16).toString("hex")}`;
const PHONE_TEST = "5511988776655";
const SECRET_PARAM = "ConteudoPrivadoLeadXYZ";
const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
let p: Prisma;
let orgA = "";
let orgB = "";
let cliAId = "";
let waMasterA = "";
let caMasterA = "";
let waClientA = "";
let caClientA = "";
let waMasterB = "";
let caMasterB = "";

function makeFakeRes() {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, out };
}

function makeLogCapture() {
  const lines: string[] = [];
  const log = {
    info: (o: Record<string, unknown>, m: string) => lines.push(JSON.stringify(o) + " " + m),
    warn: (o: Record<string, unknown>, m: string) => lines.push(JSON.stringify(o) + " " + m),
  };
  return { lines, log, joined: () => lines.join("\n") };
}

function fakeMetaOkFetch() {
  let calls = 0;
  const fn: typeof fetch = async () => {
    calls++;
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fn, count: () => calls };
}

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "teste-v314b" });
  p = (await import("../../services/db.js")).prisma;

  const cliA = (await f!.cliente()) as unknown as { id: string; organizationId: string };
  const cliB = (await f!.cliente()) as unknown as { id: string; organizationId: string };
  orgA = cliA.organizationId;
  orgB = cliB.organizationId;
  cliAId = cliA.id;
  assert.notEqual(orgA, orgB);

  caMasterA = `${RUN}-ca-ma`;
  waMasterA = `${RUN}-wa-ma`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caMasterA}, 'whatsapp', '100000000010001', NULL, ${orgA}, 'MASTER', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waMasterA}, ${caMasterA}, '102290129340398', 'CONNECTED', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: waMasterA }, data: { accessToken: TOKEN_A } });

  caClientA = `${RUN}-ca-ca`;
  waClientA = `${RUN}-wa-ca`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caClientA}, 'whatsapp', '100000000010002', ${cliAId}, ${orgA}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waClientA}, ${caClientA}, '102290129340399', 'CONNECTED', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: waClientA }, data: { accessToken: TOKEN_A } });

  caMasterB = `${RUN}-ca-mb`;
  waMasterB = `${RUN}-wa-mb`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caMasterB}, 'whatsapp', '100000000010003', NULL, ${orgB}, 'MASTER', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waMasterB}, ${caMasterB}, '202290129340398', 'CONNECTED', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: waMasterB }, data: { accessToken: TOKEN_B } });

  const now = new Date();
  const baseTpl = {
    language: "pt_BR",
    status: "APPROVED",
    components: [{ type: "BODY", text: "Aviso {{1}}" }],
    parameterSpec: [{ component: "body", params: [{ accept: ["text", "currency", "date_time"] }] }],
    contentHash: "h-init",
    syncedAt: now,
  };
  await p.whatsAppTemplate.createMany({
    data: [
      { id: `${RUN}-t-ma-u`, organizationId: orgA, clientId: null, whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", category: "UTILITY", ...baseTpl },
      { id: `${RUN}-t-ma-m`, organizationId: orgA, clientId: null, whatsappCloudAccountId: waMasterA, name: "promo_mestre", category: "MARKETING", ...baseTpl },
      { id: `${RUN}-t-ca-m`, organizationId: orgA, clientId: cliAId, whatsappCloudAccountId: waClientA, name: "promo_cliente", category: "MARKETING", ...baseTpl },
      { id: `${RUN}-t-mb-u`, organizationId: orgB, clientId: null, whatsappCloudAccountId: waMasterB, name: "aviso_lead_novo", category: "UTILITY", ...baseTpl },
    ],
  });
});

after(async () => {
  if (!enabled) return;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id IN (${orgA}, ${orgB}) AND (key LIKE 'whatsapp.master.cap:%' OR key LIKE 'whatsapp.master.count:%')`;
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  setEncryptionKeyForTests(undefined);
  await p.$disconnect();
});

test("chave desligada: nada muda (MARKETING no mestre passa, sem teto, rotas HTTP dão 404)", { skip }, async () => {
  const { sendTemplateByChannelAccount } = await import("./cloudApiGateway.js");
  const { getMasterDailyCap, putMasterDailyCap } = await import("./masterCap.controller.js");
  const prev = process.env.WHATSAPP_MASTER_CAP_ENABLED;
  try {
    delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    const meta = fakeMetaOkFetch();
    const res = await sendTemplateByChannelAccount(
      caMasterA,
      {
        to: PHONE_TEST,
        templateName: "promo_mestre",
        languageCode: "pt_BR",
        components: [{ type: "body", parameters: [{ type: "text", text: SECRET_PARAM }] }],
      },
      { fetch: meta.fn, sendAllowed: async () => ({ ok: true }), templatesEnabled: () => true },
    );
    assert.equal(res.ok, true);
    assert.equal(meta.count(), 1);

    // Rotas HTTP com chave desligada devolvem 404
    const rGet = makeFakeRes();
    await getMasterDailyCap(
      { user: { id: "u1", role: UserRole.OWNER, organizationId: orgA, access: null }, params: { cloudAccountId: waMasterA } } as unknown as Request,
      rGet.res,
    );
    assert.equal(rGet.out.status, 404);

    const rPut = makeFakeRes();
    await putMasterDailyCap(
      {
        user: { id: "u1", role: UserRole.ADMIN, organizationId: orgA, access: null },
        params: { cloudAccountId: waMasterA },
        body: { dailyCap: 50, motivo: "teste" },
      } as unknown as Request,
      rPut.res,
    );
    assert.equal(rPut.out.status, 404);
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    else process.env.WHATSAPP_MASTER_CAP_ENABLED = prev;
  }
});

test("recusa MARKETING no mestre (e reclassificação na sincronização); conta CLIENT continua enviando MARKETING", { skip }, async () => {
  const { sendTemplateByChannelAccount } = await import("./cloudApiGateway.js");
  const { syncWhatsAppTemplates } = await import("./whatsappTemplates.js");
  const { log, joined } = makeLogCapture();
  const meta = fakeMetaOkFetch();
  const on = () => true;

  // 1. MARKETING no mestre é recusado antes de chamar a Meta
  const rMkt = await sendTemplateByChannelAccount(
    caMasterA,
    {
      to: PHONE_TEST,
      templateName: "promo_mestre",
      languageCode: "pt_BR",
      components: [{ type: "body", parameters: [{ type: "text", text: SECRET_PARAM }] }],
    },
    { fetch: meta.fn, log, sendAllowed: async () => ({ ok: true }), templatesEnabled: on, masterCapEnabled: on },
  );
  assert.equal(rMkt.ok, false);
  if (!rMkt.ok) {
    assert.equal(rMkt.type, "TEMPLATE_MARKETING_BLOCKED");
    assert.equal(rMkt.ambiguo, false);
    assert.match(rMkt.message, /MARKETING/);
  }
  assert.equal(meta.count(), 0);

  // 2. MARKETING em conta CLIENT não é recusado pela regra do mestre
  const rCli = await sendTemplateByChannelAccount(
    caClientA,
    {
      to: PHONE_TEST,
      templateName: "promo_cliente",
      languageCode: "pt_BR",
      components: [{ type: "body", parameters: [{ type: "text", text: SECRET_PARAM }] }],
    },
    { fetch: meta.fn, log, sendAllowed: async () => ({ ok: true }), templatesEnabled: on, masterCapEnabled: on },
  );
  assert.equal(rCli.ok, true);
  assert.equal(meta.count(), 1);

  // 3. Meta reclassifica aviso_lead_novo de UTILITY para MARKETING na sincronização -> alerta dispara e envio é bloqueado
  const alerts: Array<{ key: string; msg: string }> = [];
  const syncFetch = (async () =>
    new Response(
      JSON.stringify({
        data: [
          {
            id: "meta-reclass-1",
            name: "aviso_lead_novo",
            language: "pt_BR",
            category: "MARKETING",
            status: "APPROVED",
            components: [{ type: "BODY", text: "Aviso {{1}}" }],
          },
          {
            id: "meta-promo-1",
            name: "promo_mestre",
            language: "pt_BR",
            category: "MARKETING",
            status: "APPROVED",
            components: [{ type: "BODY", text: "Aviso {{1}}" }],
          },
        ],
      }),
      { status: 200 },
    )) as unknown as typeof fetch;

  const synced = await syncWhatsAppTemplates(waMasterA, {
    fetch: syncFetch,
    log,
    enabled: on,
    masterCapEnabled: on,
    alertOps: (key, msg) => {
      alerts.push({ key, msg });
    },
  });
  assert.equal(synced.ok, true);
  assert.equal(alerts.length, 1, "só o modelo que mudou de UTILITY para MARKETING dispara alerta");
  assert.match(alerts[0].key, /^master-marketing:/);
  assert.match(alerts[0].msg, /aviso_lead_novo/);

  const rAfterReclass = await sendTemplateByChannelAccount(
    caMasterA,
    {
      to: PHONE_TEST,
      templateName: "aviso_lead_novo",
      languageCode: "pt_BR",
      components: [{ type: "body", parameters: [{ type: "text", text: SECRET_PARAM }] }],
    },
    { fetch: meta.fn, log, sendAllowed: async () => ({ ok: true }), templatesEnabled: on, masterCapEnabled: on },
  );
  assert.equal(rAfterReclass.ok, false);
  if (!rAfterReclass.ok) assert.equal(rAfterReclass.type, "TEMPLATE_MARKETING_BLOCKED");
  assert.equal(meta.count(), 1);

  // Volta aviso_lead_novo para UTILITY para os próximos testes
  await p.whatsAppTemplate.update({
    where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
    data: { category: "UTILITY", status: "APPROVED" },
  });

  // Logs nunca contêm telefone completo, texto de parâmetro nem token
  const out = joined();
  assert.ok(!out.includes(PHONE_TEST), "telefone completo vazou no log");
  assert.ok(!out.includes(SECRET_PARAM), "texto do parâmetro vazou no log");
  assert.ok(!out.includes(TOKEN_A), "token vazou no log");
});

test("ADMIN só reduz teto, OWNER pode subir/baixar, grava governance_events e bloqueia outros papéis", { skip }, async () => {
  const { MASTER_DAILY_CAP_DEFAULT, readMasterDailyStatus, setMasterDailyCap } = await import("./masterCap.js");
  const { log } = makeLogCapture();
  const on = () => true;
  const day1 = new Date("2026-12-16T15:00:00Z");

  // Padrão conservador = 250
  const initial = await readMasterDailyStatus(orgA, waMasterA, { now: () => day1 });
  assert.ok(initial);
  assert.equal(initial.dailyCap, MASTER_DAILY_CAP_DEFAULT);
  assert.equal(initial.dailyCap, 250);
  assert.equal(initial.sentToday, 0);

  // ADMIN reduz 250 -> 5
  const rDown = await setMasterDailyCap(
    {
      organizationId: orgA,
      cloudAccountId: waMasterA,
      actorUserId: "admin-a",
      role: UserRole.ADMIN,
      scoped: false,
      requestedCap: 5,
      motivo: "redução preventiva para o piloto",
    },
    { log, enabled: on, now: () => day1 },
  );
  assert.equal(rDown.ok, true);
  if (rDown.ok) {
    assert.equal(rDown.previousCap, 250);
    assert.equal(rDown.dailyCap, 5);
  }

  // ADMIN tenta subir 5 -> 10: 403
  const rUpAdmin = await setMasterDailyCap(
    {
      organizationId: orgA,
      cloudAccountId: waMasterA,
      actorUserId: "admin-a",
      role: UserRole.ADMIN,
      scoped: false,
      requestedCap: 10,
      motivo: "tentativa de subida",
    },
    { log, enabled: on, now: () => day1 },
  );
  assert.equal(rUpAdmin.ok, false);
  if (!rUpAdmin.ok) {
    assert.equal(rUpAdmin.status, 403);
    assert.equal(rUpAdmin.code, "CAP_INCREASE_FORBIDDEN");
  }

  // GESTOR e CLIENT recebem 403
  for (const [role, scoped] of [[UserRole.GESTOR, false], [UserRole.CLIENT, true]] as const) {
    const r = await setMasterDailyCap(
      { organizationId: orgA, cloudAccountId: waMasterA, actorUserId: "u-x", role, scoped, requestedCap: 3, motivo: "x" },
      { log, enabled: on, now: () => day1 },
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.status, 403);
  }

  // OWNER pode subir 5 -> 20 e depois baixar de volta para 5
  const rOwnerUp = await setMasterDailyCap(
    { organizationId: orgA, cloudAccountId: waMasterA, actorUserId: "owner-a", role: UserRole.OWNER, scoped: false, requestedCap: 20, motivo: "aprovação do dono" },
    { log, enabled: on, now: () => day1 },
  );
  assert.equal(rOwnerUp.ok, true);
  const rOwnerDown = await setMasterDailyCap(
    { organizationId: orgA, cloudAccountId: waMasterA, actorUserId: "owner-a", role: UserRole.OWNER, scoped: false, requestedCap: 5, motivo: "volta ao teto de teste" },
    { log, enabled: on, now: () => day1 },
  );
  assert.equal(rOwnerDown.ok, true);

  // Conferência da trilha em governance_events (3 alterações aceitas: 250->5, 5->20, 20->5)
  const evs = await p.$queryRaw<Array<{ kind: string; target: string; actor_user_id: string; before: { dailyCap: number }; after: { dailyCap: number }; motivo: string }>>`
    SELECT kind, target, actor_user_id, before, after, motivo
    FROM governance_events
    WHERE organization_id = ${orgA} AND target = ${`master.dailyCap:${waMasterA}`}
    ORDER BY id ASC`;
  assert.equal(evs.length, 3);
  assert.deepEqual(
    evs.map((e) => [e.kind, e.actor_user_id, e.before.dailyCap, e.after.dailyCap]),
    [
      ["teto", "admin-a", 250, 5],
      ["teto", "owner-a", 5, 20],
      ["teto", "owner-a", 20, 5],
    ],
  );
});

test("concorrência no teto diário (20 envios simultâneos com teto 5), alerta único em 80% e virada de dia BRT", { skip }, async () => {
  const { sendTemplateByChannelAccount } = await import("./cloudApiGateway.js");
  const { readMasterDailyStatus } = await import("./masterCap.js");
  const { log, joined } = makeLogCapture();
  const on = () => true;
  const day1 = new Date("2026-12-17T15:00:00Z"); // 12:00 BRT
  const day2 = new Date("2026-12-18T03:05:00Z"); // 00:05 BRT do dia seguinte

  const meta = fakeMetaOkFetch();
  const alerts: Array<{ key: string; msg: string }> = [];
  const input = {
    to: PHONE_TEST,
    templateName: "aviso_lead_novo",
    languageCode: "pt_BR",
    components: [{ type: "body" as const, parameters: [{ type: "text" as const, text: SECRET_PARAM }] }],
  };

  // Dispara 20 envios simultâneos contra o teto 5 no Postgres real
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      sendTemplateByChannelAccount(caMasterA, input, {
        fetch: meta.fn,
        log,
        sendAllowed: async () => ({ ok: true }),
        templatesEnabled: on,
        masterCapEnabled: on,
        now: () => day1,
        alertOps: (key, msg) => {
          alerts.push({ key, msg });
        },
      }),
    ),
  );

  const okCount = results.filter((r) => r.ok).length;
  const capCount = results.filter((r) => !r.ok && r.type === "MASTER_DAILY_CAP").length;
  assert.equal(okCount, 5, "exatamente 5 envios devem passar no teto 5 sob concorrência");
  assert.equal(capCount, 15, "exatamente 15 envios devem ser recusados pelo teto diário");
  assert.equal(meta.count(), 5, "Meta deve ser chamada exatamente 5 vezes");

  // Alerta de 80% dispara exatamente 1 vez (4 de 5 = 80%)
  assert.equal(alerts.length, 1, "alerta de 80% deve disparar exatamente 1 vez no dia");
  assert.match(alerts[0].key, /^master-cap:/);
  assert.equal(
    alerts[0].msg,
    "Número da agência: 80% do teto de hoje (4 de 5 envios). Ao atingir o teto, novos envios pelo mestre ficam recusados até a meia-noite.",
  );

  const st1 = await readMasterDailyStatus(orgA, waMasterA, { now: () => day1 });
  assert.equal(st1?.sentToday, 5);
  assert.equal(st1?.remaining, 0);

  // Virada de dia em Brasília: contador zera e volta a enviar
  const rDay2 = await sendTemplateByChannelAccount(caMasterA, input, {
    fetch: meta.fn,
    log,
    sendAllowed: async () => ({ ok: true }),
    templatesEnabled: on,
    masterCapEnabled: on,
    now: () => day2,
    alertOps: (key, msg) => {
      alerts.push({ key, msg });
    },
  });
  assert.equal(rDay2.ok, true);
  assert.equal(meta.count(), 6);
  const st2 = await readMasterDailyStatus(orgA, waMasterA, { now: () => day2 });
  assert.equal(st2?.sentToday, 1);
  assert.equal(st2?.remaining, 4);

  // Sem telefone completo, texto de parâmetro ou token nos logs
  const out = joined();
  assert.ok(!out.includes(PHONE_TEST), "telefone completo vazou no log");
  assert.ok(!out.includes(SECRET_PARAM), "texto do parâmetro vazou no log");
  assert.ok(!out.includes(TOKEN_A), "token vazou no log");
});

test("isolamento por organização: teto e contagem da org A não afetam org B; org B recebe 404 na conta da org A", { skip }, async () => {
  const { sendTemplateByChannelAccount } = await import("./cloudApiGateway.js");
  const { readMasterDailyStatus } = await import("./masterCap.js");
  const { getMasterDailyCap, putMasterDailyCap } = await import("./masterCap.controller.js");
  const prevCap = process.env.WHATSAPP_MASTER_CAP_ENABLED;
  const prevTpl = process.env.WHATSAPP_TEMPLATES_ENABLED;
  try {
    // Só WHATSAPP_MASTER_CAP_ENABLED=1 sem WHATSAPP_TEMPLATES_ENABLED=1: rotas respondem 404 (dependência)
    process.env.WHATSAPP_MASTER_CAP_ENABLED = "1";
    delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    const rHalf = makeFakeRes();
    await getMasterDailyCap(
      { user: { id: "admin-a", role: UserRole.ADMIN, organizationId: orgA, access: null }, params: { id: waMasterA } } as unknown as Request,
      rHalf.res,
    );
    assert.equal(rHalf.out.status, 404);

    // Ambas ligadas: rotas e teto ativos
    process.env.WHATSAPP_TEMPLATES_ENABLED = "1";
    const day1 = new Date("2026-12-17T15:00:00Z"); // Org A já esgotou 5/5 neste dia

    // Org B ainda tem padrão 250 e 0 envios no mesmo dia -> envia normalmente
    const stB = await readMasterDailyStatus(orgB, waMasterB, { now: () => day1 });
    assert.equal(stB?.dailyCap, 250);
    assert.equal(stB?.sentToday, 0);

    const meta = fakeMetaOkFetch();
    const resB = await sendTemplateByChannelAccount(
      caMasterB,
      {
        to: PHONE_TEST,
        templateName: "aviso_lead_novo",
        languageCode: "pt_BR",
        components: [{ type: "body", parameters: [{ type: "text", text: SECRET_PARAM }] }],
      },
      { fetch: meta.fn, sendAllowed: async () => ({ ok: true }), templatesEnabled: () => true, masterCapEnabled: () => true, now: () => day1 },
    );
    assert.equal(resB.ok, true);
    assert.equal(meta.count(), 1);

    // Org B tentando ler ou alterar o teto da conta mestre da Org A via controller HTTP -> 404
    const rCrossGet = makeFakeRes();
    await getMasterDailyCap(
      { user: { id: "owner-b", role: UserRole.OWNER, organizationId: orgB, access: null }, params: { cloudAccountId: waMasterA } } as unknown as Request,
      rCrossGet.res,
    );
    assert.equal(rCrossGet.out.status, 404);

    const rCrossPut = makeFakeRes();
    await putMasterDailyCap(
      {
        user: { id: "owner-b", role: UserRole.OWNER, organizationId: orgB, access: null },
        params: { cloudAccountId: waMasterA },
        body: { dailyCap: 1, motivo: "tentativa cruzada" },
      } as unknown as Request,
      rCrossPut.res,
    );
    assert.equal(rCrossPut.out.status, 404);

    // Própria Org A via HTTP: GET devolve teto 5; PUT por ADMIN para 4 funciona; PUT por ADMIN para 10 dá 403
    const rOwnGet = makeFakeRes();
    await getMasterDailyCap(
      { user: { id: "admin-a", role: UserRole.ADMIN, organizationId: orgA, access: null }, params: { cloudAccountId: waMasterA } } as unknown as Request,
      rOwnGet.res,
    );
    assert.equal(rOwnGet.out.status, 200);
    assert.equal(rOwnGet.out.body.dailyCap, 5);

    const rAdminUp = makeFakeRes();
    await putMasterDailyCap(
      {
        user: { id: "admin-a", role: UserRole.ADMIN, organizationId: orgA, access: null },
        params: { cloudAccountId: waMasterA },
        body: { dailyCap: 10, motivo: "tentativa de aumento" },
      } as unknown as Request,
      rAdminUp.res,
    );
    assert.equal(rAdminUp.out.status, 403);
    assert.equal(rAdminUp.out.body.code, "CAP_INCREASE_FORBIDDEN");

    const rAdminDown = makeFakeRes();
    await putMasterDailyCap(
      {
        user: { id: "admin-a", role: UserRole.ADMIN, organizationId: orgA, access: null },
        params: { cloudAccountId: waMasterA },
        body: { dailyCap: 4, motivo: "redução via rota" },
      } as unknown as Request,
      rAdminDown.res,
    );
    assert.equal(rAdminDown.out.status, 200);
    assert.equal(rAdminDown.out.body.dailyCap, 4);
  } finally {
    if (prevCap === undefined) delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    else process.env.WHATSAPP_MASTER_CAP_ENABLED = prevCap;
    if (prevTpl === undefined) delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    else process.env.WHATSAPP_TEMPLATES_ENABLED = prevTpl;
  }
});

test("webhook da Meta: template_category_update (MARKETING) e message_template_status_update atualizam só a WABA certa e bloqueiam o mestre", { skip }, async () => {
  const { sendTemplateByChannelAccount } = await import("./cloudApiGateway.js");
  const { createWhatsAppCloudRouter, whatsappCloudDeps, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
  const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");

  const prevWh = process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
  const prevSec = process.env.META_APP_SECRET_WHATSAPP;
  const prevTpl = process.env.WHATSAPP_TEMPLATES_ENABLED;
  const prevCap = process.env.WHATSAPP_MASTER_CAP_ENABLED;
  const secret = "segredo-v314b-webhook";
  const wabaA = "102290129340398";
  const wabaB = "202290129340398";
  const wabaOutra = `999${Date.now()}`;
  const dayWh = new Date("2026-12-19T15:00:00Z");

  process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
  process.env.META_APP_SECRET_WHATSAPP = secret;
  process.env.WHATSAPP_TEMPLATES_ENABLED = "1";
  process.env.WHATSAPP_MASTER_CAP_ENABLED = "1";

  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(createWhatsAppCloudRouter(whatsappCloudDeps()));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;

  const postWebhook = async (payloadObj: unknown) => {
    const raw = JSON.stringify(payloadObj);
    const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    return fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body: raw });
  };

  const meta = fakeMetaOkFetch();
  const sendInput = {
    to: PHONE_TEST,
    templateName: "aviso_lead_novo",
    languageCode: "pt_BR",
    components: [{ type: "body" as const, parameters: [{ type: "text" as const, text: SECRET_PARAM }] }],
  };

  try {
    // Garante UTILITY/APPROVED na conta A e na conta B antes do webhook
    await p.whatsAppTemplate.update({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      data: { category: "UTILITY", status: "APPROVED", statusReason: null },
    });
    const beforeA = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { category: true, status: true, version: true },
    });
    const beforeB = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterB, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { category: true, status: true, version: true },
    });

    // Antes do webhook: envio UTILITY pelo mestre A passa
    const rOk = await sendTemplateByChannelAccount(caMasterA, sendInput, {
      fetch: meta.fn,
      sendAllowed: async () => ({ ok: true }),
      now: () => dayWh,
    });
    assert.equal(rOk.ok, true);
    assert.equal(meta.count(), 1);

    // 1. Webhook de outra WABA desconhecida ou da WABA B não altera a conta A
    const otherPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: wabaOutra,
          changes: [{
            field: "template_category_update",
            value: { message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", previous_category: "UTILITY", new_category: "MARKETING" },
          }],
        },
        {
          id: wabaB,
          changes: [{
            field: "template_category_update",
            value: { message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", previous_category: "UTILITY", new_category: "MARKETING" },
          }],
        },
      ],
    };
    assert.equal((await postWebhook(otherPayload)).status, 200);
    const stillA = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { category: true, version: true },
    });
    assert.equal(stillA.category, "UTILITY", "evento de outra WABA não pode alterar a conta A");
    assert.equal(stillA.version, beforeA.version);
    const updatedB = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterB, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { category: true, version: true },
    });
    assert.equal(updatedB.category, "MARKETING");
    assert.equal(updatedB.version, beforeB.version + 1);

    // 2. Webhook reclassificando aviso_lead_novo na WABA A para MARKETING -> bloqueia próximo envio pelo mestre A
    const reclassA = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaA,
        changes: [{
          field: "template_category_update",
          value: { message_template_id: 445566, message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", previous_category: "UTILITY", new_category: "MARKETING" },
        }],
      }],
    };
    assert.equal((await postWebhook(reclassA)).status, 200);
    const afterReclassA = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { category: true, version: true },
    });
    assert.equal(afterReclassA.category, "MARKETING");
    assert.equal(afterReclassA.version, beforeA.version + 1);

    // Reentrega idempotente: não sobe versão de novo
    assert.equal((await postWebhook(reclassA)).status, 200);
    const afterRedeliver = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { category: true, version: true },
    });
    assert.equal(afterRedeliver.version, afterReclassA.version, "reentrega do webhook deve ser idempotente");

    // Próximo envio pelo mestre A é recusado antes de chamar a Meta
    const rBlocked = await sendTemplateByChannelAccount(caMasterA, sendInput, {
      fetch: meta.fn,
      sendAllowed: async () => ({ ok: true }),
      now: () => dayWh,
    });
    assert.equal(rBlocked.ok, false);
    if (!rBlocked.ok) assert.equal(rBlocked.type, "TEMPLATE_MARKETING_BLOCKED");
    assert.equal(meta.count(), 1);

    // 3. Webhook message_template_status_update (PAUSED) atualiza status e motivo; REINSTATED libera envio; FLAGGED e desconhecido são ignorados
    const statusUpdateA = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaA,
        changes: [{
          field: "message_template_status_update",
          value: { event: "PAUSED", message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", reason: "LOW_QUALITY" },
        }],
      }],
    };
    assert.equal((await postWebhook(statusUpdateA)).status, 200);
    const afterPauseA = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { status: true, statusReason: true, version: true },
    });
    assert.equal(afterPauseA.status, "PAUSED");
    assert.equal(afterPauseA.statusReason, "LOW_QUALITY");
    assert.equal(afterPauseA.version, afterReclassA.version + 1);

    // Volta categoria para UTILITY, mantém PAUSED -> envio continua recusado até REINSTATED
    await p.whatsAppTemplate.update({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      data: { category: "UTILITY" },
    });
    const rPaused = await sendTemplateByChannelAccount(caMasterA, sendInput, {
      fetch: meta.fn,
      sendAllowed: async () => ({ ok: true }),
      now: () => dayWh,
    });
    assert.equal(rPaused.ok, false);
    assert.equal(meta.count(), 1);

    // REINSTATED vira APPROVED e volta a liberar o envio
    const reinstatedA = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaA,
        changes: [{
          field: "message_template_status_update",
          value: { event: "REINSTATED", message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", reason: "NONE" },
        }],
      }],
    };
    assert.equal((await postWebhook(reinstatedA)).status, 200);
    const afterReinstated = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { status: true, statusReason: true, version: true },
    });
    assert.equal(afterReinstated.status, "APPROVED");
    assert.equal(afterReinstated.statusReason, null);
    const rAfterReinstated = await sendTemplateByChannelAccount(caMasterA, sendInput, {
      fetch: meta.fn,
      sendAllowed: async () => ({ ok: true }),
      now: () => dayWh,
    });
    assert.equal(rAfterReinstated.ok, true);
    assert.equal(meta.count(), 2);

    // FLAGGED e evento desconhecido são ignorados e NÃO bloqueiam o envio
    const flaggedAndUnknown = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaA,
        changes: [
          {
            field: "message_template_status_update",
            value: { event: "FLAGGED", message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", reason: "NONE" },
          },
          {
            field: "message_template_status_update",
            value: { event: "EVENTO_DESCONHECIDO_META", message_template_name: "aviso_lead_novo", message_template_language: "pt_BR" },
          },
        ],
      }],
    };
    assert.equal((await postWebhook(flaggedAndUnknown)).status, 200);
    const afterFlagged = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { status: true, version: true },
    });
    assert.equal(afterFlagged.status, "APPROVED");
    assert.equal(afterFlagged.version, afterReinstated.version);
    const rAfterFlagged = await sendTemplateByChannelAccount(caMasterA, sendInput, {
      fetch: meta.fn,
      sendAllowed: async () => ({ ok: true }),
      now: () => dayWh,
    });
    assert.equal(rAfterFlagged.ok, true);
    assert.equal(meta.count(), 3);

    // 4. Concorrência: categoria (MARKETING) e situação (PAUSED) ao mesmo tempo não se apagam, e não mexem em syncedAt nem missingSince
    const syncedFix = new Date("2026-12-01T10:00:00.000Z");
    const missingFix = new Date("2026-12-02T10:00:00.000Z");
    await p.whatsAppTemplate.update({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      data: { category: "UTILITY", status: "APPROVED", statusReason: null, syncedAt: syncedFix, missingSince: missingFix },
    });
    const concurrentCat = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaA,
        changes: [{
          field: "template_category_update",
          value: { message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", previous_category: "UTILITY", new_category: "MARKETING" },
        }],
      }],
    };
    const concurrentStatus = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaA,
        changes: [{
          field: "message_template_status_update",
          value: { event: "PAUSED", message_template_name: "aviso_lead_novo", message_template_language: "pt_BR", reason: "QUALITY_CONCURRENT" },
        }],
      }],
    };
    const [resCat, resSt] = await Promise.all([postWebhook(concurrentCat), postWebhook(concurrentStatus)]);
    assert.equal(resCat.status, 200);
    assert.equal(resSt.status, 200);
    const afterConcurrent = await p.whatsAppTemplate.findUniqueOrThrow({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      select: { category: true, status: true, statusReason: true, syncedAt: true, missingSince: true },
    });
    assert.equal(afterConcurrent.category, "MARKETING");
    assert.equal(afterConcurrent.status, "PAUSED");
    assert.equal(afterConcurrent.statusReason, "QUALITY_CONCURRENT");
    assert.equal(afterConcurrent.syncedAt.getTime(), syncedFix.getTime(), "webhook não deve sobrescrever syncedAt");
    assert.equal(afterConcurrent.missingSince?.getTime(), missingFix.getTime(), "webhook não deve limpar missingSince");

    // Restaura UTILITY/APPROVED na conta A para os próximos testes
    await p.whatsAppTemplate.update({
      where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: waMasterA, name: "aviso_lead_novo", language: "pt_BR" } },
      data: { category: "UTILITY", status: "APPROVED", statusReason: null, missingSince: null },
    });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id IN (${wabaA}, ${wabaB}, ${wabaOutra})`;
    await p.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ${`%${wabaA}%`} OR body::text LIKE ${`%${wabaB}%`} OR body::text LIKE ${`%${wabaOutra}%`}`;
    if (prevWh === undefined) delete process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
    else process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = prevWh;
    if (prevSec === undefined) delete process.env.META_APP_SECRET_WHATSAPP;
    else process.env.META_APP_SECRET_WHATSAPP = prevSec;
    if (prevTpl === undefined) delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    else process.env.WHATSAPP_TEMPLATES_ENABLED = prevTpl;
    if (prevCap === undefined) delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    else process.env.WHATSAPP_MASTER_CAP_ENABLED = prevCap;
  }
});

test("devolução de vaga no Postgres (4xx definitivo devolve; ambíguo e limite não) e limpeza de contadores > 7 dias", { skip }, async () => {
  const { sendTemplateByChannelAccount } = await import("./cloudApiGateway.js");
  const { masterCapKey, masterCountKey, readMasterDailyStatus, setMasterDailyCap } = await import("./masterCap.js");
  const { runRetentionOnce } = await import("../ops/dataRetention.js");
  const on = () => true;
  const dayRefund = new Date("2026-12-20T15:00:00Z"); // 2026-12-20 BRT
  const input = {
    to: PHONE_TEST,
    templateName: "aviso_lead_novo",
    languageCode: "pt_BR",
    components: [{ type: "body" as const, parameters: [{ type: "text" as const, text: SECRET_PARAM }] }],
  };

  // Ajusta teto para 2
  const set2 = await setMasterDailyCap(
    { organizationId: orgA, cloudAccountId: waMasterA, actorUserId: "owner-a", role: UserRole.OWNER, scoped: false, requestedCap: 2, motivo: "teste devolução" },
    { enabled: on, now: () => dayRefund },
  );
  assert.equal(set2.ok, true);

  // 1. Recusa definitiva 4xx sem limite (131026) -> devolve vaga (sentToday volta a 0)
  const fx131026 = metaFixtures.apiErrors[131026];
  const rDef = await sendTemplateByChannelAccount(caMasterA, input, {
    fetch: async () => new Response(JSON.stringify(fx131026.body), { status: fx131026.status }),
    sendAllowed: async () => ({ ok: true }),
    templatesEnabled: on,
    masterCapEnabled: on,
    now: () => dayRefund,
  });
  assert.equal(rDef.ok, false);
  assert.equal((await readMasterDailyStatus(orgA, waMasterA, { now: () => dayRefund }))?.sentToday, 0);

  // 2. Erro ambíguo (rede) -> NÃO devolve vaga (sentToday = 1)
  const rAmb = await sendTemplateByChannelAccount(caMasterA, input, {
    fetch: async () => { throw new Error("ECONNRESET"); },
    sendAllowed: async () => ({ ok: true }),
    templatesEnabled: on,
    masterCapEnabled: on,
    now: () => dayRefund,
  });
  assert.equal(rAmb.ok, false);
  if (!rAmb.ok) assert.equal(rAmb.ambiguo, true);
  assert.equal((await readMasterDailyStatus(orgA, waMasterA, { now: () => dayRefund }))?.sentToday, 1);

  // 3. Erro de limite da Meta (131048) -> NÃO devolve vaga (sentToday = 2, teto fechado)
  const fx131048 = metaFixtures.apiErrors[131048];
  const rLim = await sendTemplateByChannelAccount(caMasterA, input, {
    fetch: async () => new Response(JSON.stringify(fx131048.body), { status: fx131048.status }),
    sendAllowed: async () => ({ ok: true }),
    templatesEnabled: on,
    masterCapEnabled: on,
    now: () => dayRefund,
  });
  assert.equal(rLim.ok, false);
  assert.equal((await readMasterDailyStatus(orgA, waMasterA, { now: () => dayRefund }))?.sentToday, 2);

  // 4. Próximo envio é bloqueado pelo teto
  const meta = fakeMetaOkFetch();
  const rBlocked = await sendTemplateByChannelAccount(caMasterA, input, {
    fetch: meta.fn,
    sendAllowed: async () => ({ ok: true }),
    templatesEnabled: on,
    masterCapEnabled: on,
    now: () => dayRefund,
  });
  assert.equal(rBlocked.ok, false);
  if (!rBlocked.ok) assert.equal(rBlocked.type, "MASTER_DAILY_CAP");
  assert.equal(meta.count(), 0);

  // 5. Limpeza diária (dataRetention.ts): apaga só contadores > 7 dias, só com as chaves ligadas, preserva teto e <= 7 dias
  const old8 = masterCountKey(waMasterA, "2026-12-12"); // 8 dias antes de 2026-12-20
  const old15 = masterCountKey(waMasterA, "2026-12-05"); // 15 dias antes
  const keep7 = masterCountKey(waMasterA, "2026-12-13"); // exatamente 7 dias -> fica
  const keepToday = masterCountKey(waMasterA, "2026-12-20"); // hoje -> fica
  await p.appSetting.createMany({
    data: [
      { organizationId: orgA, key: old8, value: { count: 10, alert80At: null } },
      { organizationId: orgA, key: old15, value: { count: 20, alert80At: null } },
      { organizationId: orgA, key: keep7, value: { count: 3, alert80At: null } },
    ],
    skipDuplicates: true,
  });

  // Desligada: não apaga nada
  const sOff = await runRetentionOnce({ now: dayRefund, deleteEnabled: false, masterCapEnabled: false });
  assert.equal("masterCountsDeleted" in sOff, false);
  assert.equal(await p.appSetting.count({ where: { organizationId: orgA, key: { in: [old8, old15, keep7, keepToday] } } }), 4);

  // Ligada: apaga só > 7 dias (old8 e old15); mantém keep7, keepToday e a linha do teto
  const sOn = await runRetentionOnce({ now: dayRefund, deleteEnabled: false, masterCapEnabled: true });
  assert.ok((sOn.masterCountsDeleted ?? 0) >= 2);
  const remaining = await p.appSetting.findMany({
    where: { organizationId: orgA, key: { in: [old8, old15, keep7, keepToday, masterCapKey(waMasterA)] } },
    select: { key: true },
  });
  const remKeys = new Set(remaining.map((r) => r.key));
  assert.equal(remKeys.has(old8), false);
  assert.equal(remKeys.has(old15), false);
  assert.equal(remKeys.has(keep7), true);
  assert.equal(remKeys.has(keepToday), true);
  assert.equal(remKeys.has(masterCapKey(waMasterA)), true);
});
