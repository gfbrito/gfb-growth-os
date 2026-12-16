/**
 * 1B.14: testes contra o Postgres real para qualidade e nível de envio do número mestre.
 * - Chave WHATSAPP_MASTER_QUALITY_ENABLED desligada: comportamento byte a byte intacto (smb_message_echoes não grava item;
 *   qualidade não altera teto nem master.send; rotas respondem 404).
 * - Assinatura HMAC inválida no webhook: 401 e zero alteração no banco.
 * - Idempotência e ordem:
 *   1) YELLOW(A) -> FLAGGED(B) -> reentrega YELLOW(A): reentrega ignorada por RETURNING dedupe_key; teto permanece 125 (não 62).
 *   2) Evento antigo (entry.time menor que o último aplicado): ignorado, não sobrescreve estado mais novo.
 *   3) YELLOW -> FLAGGED(RED) -> YELLOW (com entry.time crescente): corta teto 1x só; marca só limpa em GREEN (UNFLAGGED).
 * - Nomes da Meta: FLAGGED na conta certa conta como RED (desliga master.send, decisão provisória); YELLOW/MEDIUM explícito corta teto;
 *   DOWNGRADE desliga; UNFLAGGED/UPGRADE não religam; singular/plural aceitos.
 * - Chave global master.send pela rota: só SUPER_ADMIN irrestrito altera/religa (inclusive SUPER_ADMIN SEM organização em GET e PUT);
 *   OWNER da própria org, OWNER de outra org e ADMIN recebem 403; governance_events gravado também na org da conta pausada.
 * - Reentrega antiga de DOWNGRADE depois de SUPER_ADMIN religar NÃO desliga master.send de novo.
 * - WABAs sem conta MASTER única:
 *   - FLAGGED de WABA desconhecido: NÃO pausa master.send (só log e aviso).
 *   - FLAGGED de WABA com conta CLIENT inativa: NÃO pausa master.send (só log e aviso).
 *   - FLAGGED de WABA só com conta MASTER inativa: alerta crítico, NÃO pausa master.send (decisão provisória).
 *   - Duas contas MASTER no mesmo WABA (ativas ou 1 ativa + 1 inativa): alerta crítico + PAUSA master.send.
 * - Nenhum telefone completo nem token em logs, app_settings, alertas ou push.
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
import {
  webhookQualityDowngrade,
  webhookQualityFlagged,
  webhookQualityUnflagged,
  webhookQualityUpgrade,
  webhookQualityYellow,
} from "../../test-fixtures/meta/webhookQualityUpdate.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `q1b14${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const TOKEN_A = `EAA${randomBytes(16).toString("hex")}`;
const PHONE_DEST = "5511988776655";
const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
let p: Prisma;
let orgA = "";
let orgB = "";
let cliAId = "";
let caMasterA = "";
let waMasterA = "";
let caClientA = "";
let waClientA = "";
let caClientInactive = "";
let waClientInactive = "";
let caMasterInactive = "";
let waMasterInactive = "";
let caMasterB = "";
let waMasterB = "";
let caDup1 = "";
let waDup1 = "";
let caDup2 = "";
let waDup2 = "";
let caMixAct = "";
let waMixAct = "";
let caMixInact = "";
let waMixInact = "";
let superAdminId = "";
let superNoOrgId = "";
let ownerAId = "";
let adminAId = "";
let ownerBId = "";
const wabaMasterA = `waba1b14ma${RUN}`;
const wabaClientA = `waba1b14ca${RUN}`;
const wabaClientInactive = `waba1b14ci${RUN}`;
const wabaMasterInactive = `waba1b14mi${RUN}`;
const wabaMasterB = `waba1b14mb${RUN}`;
const wabaDup = `waba1b14dup${RUN}`;
const wabaMix = `waba1b14mix${RUN}`;
const wabaUnknown = `waba1b14unk${RUN}`;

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

function patchFixture<T extends { entry: readonly [{ id: string; time?: number; [k: string]: unknown }] }>(
  fx: T,
  wabaId: string,
  timeOverride?: number,
) {
  const cloned = JSON.parse(JSON.stringify(fx));
  cloned.entry[0].id = wabaId;
  if (timeOverride !== undefined) cloned.entry[0].time = timeOverride;
  return cloned;
}

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "teste-1b14" });
  p = (await import("../../services/db.js")).prisma;

  const cliA = (await f!.cliente()) as unknown as { id: string; organizationId: string };
  const cliB = (await f!.cliente()) as unknown as { id: string; organizationId: string };
  orgA = cliA.organizationId;
  orgB = cliB.organizationId;
  cliAId = cliA.id;
  assert.notEqual(orgA, orgB);

  superAdminId = `${RUN}-super`;
  superNoOrgId = `${RUN}-super-noorg`;
  ownerAId = `${RUN}-owner-a`;
  adminAId = `${RUN}-admin-a`;
  ownerBId = `${RUN}-owner-b`;
  await p.user.createMany({
    data: [
      { id: superAdminId, email: `${superAdminId}@example.test`, name: "Super", passwordHash: "x", isActive: true },
      { id: superNoOrgId, email: `${superNoOrgId}@example.test`, name: "Super Sem Org", passwordHash: "x", isActive: true },
      { id: ownerAId, email: `${ownerAId}@example.test`, name: "Dono A", passwordHash: "x", isActive: true },
      { id: adminAId, email: `${adminAId}@example.test`, name: "Admin A", passwordHash: "x", isActive: true },
      { id: ownerBId, email: `${ownerBId}@example.test`, name: "Dono B", passwordHash: "x", isActive: true },
    ],
  });
  await p.organizationMember.createMany({
    data: [
      { id: `${RUN}-om-sa`, organizationId: orgB, userId: superAdminId, role: UserRole.SUPER_ADMIN },
      { id: `${RUN}-om-oa`, organizationId: orgA, userId: ownerAId, role: UserRole.OWNER },
      { id: `${RUN}-om-aa`, organizationId: orgA, userId: adminAId, role: UserRole.ADMIN },
      { id: `${RUN}-om-ob`, organizationId: orgB, userId: ownerBId, role: UserRole.OWNER },
    ],
  });

  // Conta MASTER ativa Org A
  caMasterA = `${RUN}-ca-ma`;
  waMasterA = `${RUN}-wa-ma`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caMasterA}, 'whatsapp', '200000000010001', NULL, ${orgA}, 'MASTER', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waMasterA}, ${caMasterA}, ${wabaMasterA}, 'CONNECTED', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: waMasterA }, data: { accessToken: TOKEN_A } });

  // Conta CLIENT ativa Org A
  caClientA = `${RUN}-ca-ca`;
  waClientA = `${RUN}-wa-ca`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caClientA}, 'whatsapp', '200000000010002', ${cliAId}, ${orgA}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waClientA}, ${caClientA}, ${wabaClientA}, 'CONNECTED', now())`;

  // Conta CLIENT inativa (released) Org A
  caClientInactive = `${RUN}-ca-ci`;
  waClientInactive = `${RUN}-wa-ci`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, released_at, meta_app_key, login_type)
    VALUES (${caClientInactive}, 'whatsapp', '200000000010004', ${cliAId}, ${orgA}, 'CLIENT', 'released', now(), 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waClientInactive}, ${caClientInactive}, ${wabaClientInactive}, 'DISABLED', now())`;

  // Conta MASTER única mas inativa (released) Org A
  caMasterInactive = `${RUN}-ca-mi`;
  waMasterInactive = `${RUN}-wa-mi`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, released_at, meta_app_key, login_type)
    VALUES (${caMasterInactive}, 'whatsapp', '200000000010005', NULL, ${orgA}, 'MASTER', 'released', now(), 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waMasterInactive}, ${caMasterInactive}, ${wabaMasterInactive}, 'DISABLED', now())`;

  // Conta MASTER ativa Org B
  caMasterB = `${RUN}-ca-mb`;
  waMasterB = `${RUN}-wa-mb`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caMasterB}, 'whatsapp', '200000000010003', NULL, ${orgB}, 'MASTER', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waMasterB}, ${caMasterB}, ${wabaMasterB}, 'CONNECTED', now())`;

  // Duas contas MASTER ativas no mesmo WABA (orgA e orgB)
  caDup1 = `${RUN}-ca-d1`;
  waDup1 = `${RUN}-wa-d1`;
  caDup2 = `${RUN}-ca-d2`;
  waDup2 = `${RUN}-wa-d2`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caDup1}, 'whatsapp', '200000000010011', NULL, ${orgA}, 'MASTER', 'whatsapp_cloud', 'whatsapp'),
           (${caDup2}, 'whatsapp', '200000000010012', NULL, ${orgB}, 'MASTER', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waDup1}, ${caDup1}, ${wabaDup}, 'CONNECTED', now()),
           (${waDup2}, ${caDup2}, ${wabaDup}, 'CONNECTED', now())`;

  // 1 conta MASTER ativa + 1 conta MASTER inativa (released) no mesmo WABA (conta 2+ mestres!)
  caMixAct = `${RUN}-ca-ma2`;
  waMixAct = `${RUN}-wa-ma2`;
  caMixInact = `${RUN}-ca-mi2`;
  waMixInact = `${RUN}-wa-mi2`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, released_at, meta_app_key, login_type)
    VALUES (${caMixAct}, 'whatsapp', '200000000010021', NULL, ${orgA}, 'MASTER', 'active', NULL, 'whatsapp_cloud', 'whatsapp'),
           (${caMixInact}, 'whatsapp', '200000000010022', NULL, ${orgB}, 'MASTER', 'released', now(), 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waMixAct}, ${caMixAct}, ${wabaMix}, 'CONNECTED', now()),
           (${waMixInact}, ${caMixInact}, ${wabaMix}, 'DISABLED', now())`;

  await p.appSetting.deleteMany({ where: { organizationId: "_system", key: "master.send" } });
});

after(async () => {
  if (!enabled) return;
  await p.appSetting.deleteMany({
    where: {
      OR: [
        { organizationId: orgA, key: { startsWith: "whatsapp.master." } },
        { organizationId: orgB, key: { startsWith: "whatsapp.master." } },
        { organizationId: "_system", key: "master.send" },
      ],
    },
  });
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id IN (${wabaMasterA}, ${wabaClientA}, ${wabaClientInactive}, ${wabaMasterInactive}, ${wabaMasterB}, ${wabaDup}, ${wabaMix}, ${wabaUnknown}, '200000000010001')`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ${`%${RUN}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id IN (${waMasterA}, ${waClientA}, ${waClientInactive}, ${waMasterInactive}, ${waMasterB}, ${waDup1}, ${waDup2}, ${waMixAct}, ${waMixInact})`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id IN (${caMasterA}, ${caClientA}, ${caClientInactive}, ${caMasterInactive}, ${caMasterB}, ${caDup1}, ${caDup2}, ${caMixAct}, ${caMixInact})`;
  await p.organizationMember.deleteMany({ where: { userId: { in: [superAdminId, superNoOrgId, ownerAId, adminAId, ownerBId] } } });
  await p.user.deleteMany({ where: { id: { in: [superAdminId, superNoOrgId, ownerAId, adminAId, ownerBId] } } });
  await f?.limpar();
});

test("1B.14 revisão 2: chave desligada intacta, YELLOW->FLAGGED(RED)->reentrega/YELLOW, SUPER_ADMIN sem org (GET/PUT) e downgrade", { skip }, async () => {
  const { createWhatsAppCloudRouter, whatsappCloudDeps, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
  const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
  const { sendTemplateByChannelAccount } = await import("./cloudApiGateway.js");
  const { readMasterDailyStatus } = await import("./masterCap.js");
  const { masterQualityKey, readMasterQualityStatus } = await import("./masterQuality.js");
  const { getMasterQuality, putMasterSendSwitch } = await import("./masterQuality.controller.js");
  const { SYSTEM_ORG } = await import("../push/push.vapid.js");

  const prevWh = process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
  const prevSec = process.env.META_APP_SECRET_WHATSAPP;
  const prevQual = process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
  const prevTpl = process.env.WHATSAPP_TEMPLATES_ENABLED;
  const prevCap = process.env.WHATSAPP_MASTER_CAP_ENABLED;

  const secret = "segredo-1b14-rev2";
  process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
  process.env.META_APP_SECRET_WHATSAPP = secret;
  delete process.env.WHATSAPP_TEMPLATES_ENABLED;
  delete process.env.WHATSAPP_MASTER_CAP_ENABLED;

  const alerts: Array<{ key: string; message: string }> = [];
  const pushes: Array<{ userIds: string[]; title: string; body: string; url: string; tag: string }> = [];
  const logLines: string[] = [];

  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(
    createWhatsAppCloudRouter(
      whatsappCloudDeps({
        masterQualityHooks: {
          log: {
            info: (o, m) => logLines.push(JSON.stringify(o) + " " + m),
            warn: (o, m) => logLines.push(JSON.stringify(o) + " " + m),
          },
          alertOps: async (key, message) => { alerts.push({ key, message }); },
          sendPush: async (userIds, payload) => { pushes.push({ userIds, ...payload }); },
        },
      }),
    ),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;

  const postWebhook = (payload: unknown, sigOverride?: string) => {
    const raw = JSON.stringify(payload);
    const sig = sigOverride ?? "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    return fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sig },
      body: raw,
    });
  };

  try {
    // 1. Chave WHATSAPP_MASTER_QUALITY_ENABLED desligada:
    //    - smb_message_echoes NÃO grava nenhum item em inbound_items
    //    - evento de qualidade não grava estado nem desliga master.send; rotas respondem 404
    delete process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
    const echoPayload = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaMasterA,
        changes: [{
          field: "smb_message_echoes",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "5511999990000", phone_number_id: "200000000010001" },
            message_echoes: [{ id: `wamid.echo.${RUN}`, from: "5511999990000", to: "5511888887777", timestamp: "1765800001", type: "text" }],
          },
        }],
      }],
    };
    assert.equal((await postWebhook(echoPayload)).status, 200);
    const echoItems = await p.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM inbound_items
       WHERE external_account_id IN (${wabaMasterA}, '200000000010001') AND kind = 'smb_message_echoes'`;
    assert.equal(echoItems[0].count, 0, "smb_message_echoes com chave desligada não pode gravar item");

    const offQual = {
      object: "whatsapp_business_account",
      entry: [{ id: wabaMasterA, time: 1765800010, changes: [{ field: "phone_number_quality_update", value: { event: "FLAGGED", current_limit: "TIER_1K", offTest: 1 } }] }],
    };
    assert.equal((await postWebhook(offQual)).status, 200);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: orgA, key: masterQualityKey(waMasterA) } } }), null);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key: "master.send" } } }), null);

    const rGetOff = makeFakeRes();
    await getMasterQuality(
      { params: { id: waMasterA }, user: { id: ownerAId, organizationId: orgA, role: UserRole.OWNER } } as unknown as Request,
      rGetOff.res,
    );
    assert.equal(rGetOff.out.status, 404);

    // 2. Liga WHATSAPP_MASTER_QUALITY_ENABLED=1
    process.env.WHATSAPP_MASTER_QUALITY_ENABLED = "1";

    // Assinatura HMAC errada -> 401 e zero gravação
    assert.equal((await postWebhook(patchFixture(webhookQualityFlagged, wabaMasterA, 1765800100), "sha256=deadbeef")).status, 401);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: orgA, key: masterQualityKey(waMasterA) } } }), null);

    // Conta CLIENT ativa isolada é ignorada (nem alerta nem pausa)
    assert.equal((await postWebhook(patchFixture(webhookQualityFlagged, wabaClientA, 1765800105))).status, 200);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: orgA, key: masterQualityKey(waClientA) } } }), null);
    assert.equal(alerts.length, 0);

    // 3. Sequência: YELLOW(A) -> FLAGGED(B, RED) -> reentrega YELLOW(A) -> novo YELLOW -> UNFLAGGED/UPGRADE -> evento antigo
    //    (a) YELLOW(A) explícito corta 250 -> 125
    const evYellowA = patchFixture(webhookQualityYellow, wabaMasterA, 1765800410);
    assert.equal((await postWebhook(evYellowA)).status, 200);
    assert.equal((await readMasterDailyStatus(orgA, waMasterA))?.dailyCap, 125);
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.qualityRating, "YELLOW");
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.masterSendDisabled, false);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].key, `master-quality-yellow:${orgA}:${waMasterA}`);

    //    (b) FLAGGED(B) na conta mestre certa conta como RED -> desliga master.send em _system, bloqueia sendTemplate, alerta crítico + push só para OWNER da Org A
    const evFlaggedB = patchFixture(webhookQualityFlagged, wabaMasterA, 1765800415);
    assert.equal((await postWebhook(evFlaggedB)).status, 200);
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.qualityRating, "RED");
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.masterSendDisabled, true);
    assert.equal((await readMasterDailyStatus(orgA, waMasterA))?.dailyCap, 125);
    assert.equal(alerts.length, 2);
    assert.equal(alerts[1].key, `master-quality-critical:${orgA}:${waMasterA}`);
    assert.equal(pushes.length, 1);
    assert.deepEqual(pushes[0].userIds, [ownerAId]);

    let fetchCalls = 0;
    const sendBlocked = await sendTemplateByChannelAccount(
      caMasterA,
      { to: PHONE_DEST, templateName: "aviso_lead_novo", languageCode: "pt_BR" },
      { fetch: async () => { fetchCalls++; return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 }); } },
    );
    assert.equal(sendBlocked.ok, false);
    if (!sendBlocked.ok) assert.equal(sendBlocked.type, "SEND_BLOCKED");
    assert.equal(fetchCalls, 0);

    //    (c) Meta reentrega YELLOW(A) depois de FLAGGED(B) -> ignorado por RETURNING dedupe_key, teto continua 125 (NÃO 62!)
    assert.equal((await postWebhook(evYellowA)).status, 200);
    assert.equal((await readMasterDailyStatus(orgA, waMasterA))?.dailyCap, 125, "reentrega de YELLOW(A) não pode cortar teto para 62");
    assert.equal(alerts.length, 2);

    //    (d) YELLOW novo (time=1765800430) após FLAGGED(RED) -> YELLOW->RED->YELLOW corta UMA VEZ SÓ (teto segue 125!)
    const evYellowAfterRed = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaMasterA,
        time: 1765800430,
        changes: [{
          field: "phone_number_quality_update",
          value: { display_phone_number: "5511999990000", event: "YELLOW", current_quality_rating: "YELLOW", current_limit: "TIER_1K", max_daily_conversation_per_phone: 1000, seq: "after-red" },
        }],
      }],
    };
    assert.equal((await postWebhook(evYellowAfterRed)).status, 200);
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.qualityRating, "YELLOW");
    assert.equal((await readMasterDailyStatus(orgA, waMasterA))?.dailyCap, 125, "YELLOW->RED->YELLOW não pode cortar teto de novo");

    //    (e) UNFLAGGED (GREEN, time=1765800500) + UPGRADE (time=1765800510): atualizam estado, NÃO religam master.send nem sobem teto
    assert.equal((await postWebhook(patchFixture(webhookQualityUnflagged, wabaMasterA, 1765800500))).status, 200);
    assert.equal((await postWebhook(patchFixture(webhookQualityUpgrade, wabaMasterA, 1765800510))).status, 200);
    const stGreen = await readMasterQualityStatus(orgA, waMasterA);
    assert.equal(stGreen?.qualityRating, "GREEN");
    assert.equal(stGreen?.messagingLimit, "TIER_10K");
    assert.equal(stGreen?.masterSendDisabled, true, "UNFLAGGED/UPGRADE nunca religam master.send");
    assert.equal((await readMasterDailyStatus(orgA, waMasterA))?.dailyCap, 125);

    //    (f) Evento antigo inédito com entry.time menor (1765800405 < 1765800510) é ignorado e não sobrescreve GREEN/TIER_10K!
    const evOldInedito = {
      object: "whatsapp_business_account",
      entry: [{
        id: wabaMasterA,
        time: 1765800405,
        changes: [{
          field: "phone_number_quality_update",
          value: { display_phone_number: "5511999990000", event: "FLAGGED", current_limit: "TIER_250", seq: "old-inedito" },
        }],
      }],
    };
    assert.equal((await postWebhook(evOldInedito)).status, 200);
    const stAfterOld = await readMasterQualityStatus(orgA, waMasterA);
    assert.equal(stAfterOld?.qualityRating, "GREEN", "evento com entry.time antigo não pode sobrescrever estado mais novo");
    assert.equal(stAfterOld?.messagingLimit, "TIER_10K");

    // 4. Rotas: OWNER/ADMIN tomam 403 no PUT; SUPER_ADMIN SEM organização consegue GET e PUT (Item 3)!
    const rOwnerB = makeFakeRes();
    await putMasterSendSwitch(
      {
        params: { id: waMasterA },
        user: { id: ownerBId, organizationId: orgB, role: UserRole.OWNER },
        body: { desligado: false, motivo: "dono de outra org tentando religar" },
      } as unknown as Request,
      rOwnerB.res,
    );
    assert.equal(rOwnerB.out.status, 403);
    assert.equal(rOwnerB.out.body.code, "MASTER_SEND_SUPER_ADMIN_ONLY");
    assert.equal(rOwnerB.out.body.error, "Só o administrador da plataforma religa o envio pelo número mestre.");

    const rOwnerA = makeFakeRes();
    await putMasterSendSwitch(
      {
        params: { id: waMasterA },
        user: { id: ownerAId, organizationId: orgA, role: UserRole.OWNER },
        body: { desligado: false, motivo: "dono da org tentando religar" },
      } as unknown as Request,
      rOwnerA.res,
    );
    assert.equal(rOwnerA.out.status, 403);

    const rAdminOff = makeFakeRes();
    await putMasterSendSwitch(
      {
        params: { id: waMasterA },
        user: { id: adminAId, organizationId: orgA, role: UserRole.ADMIN },
        body: { desligado: true, motivo: "admin tentando desligar" },
      } as unknown as Request,
      rAdminOff.res,
    );
    assert.equal(rAdminOff.out.status, 403);

    // SUPER_ADMIN SEM organização (organizationId: undefined) usa GET e PUT com sucesso!
    const rSuperNoOrgGet = makeFakeRes();
    await getMasterQuality(
      { params: { id: waMasterA }, user: { id: superNoOrgId, role: UserRole.SUPER_ADMIN } } as unknown as Request,
      rSuperNoOrgGet.res,
    );
    assert.equal(rSuperNoOrgGet.out.status, 200, "SUPER_ADMIN sem organização deve conseguir GET");
    assert.equal(rSuperNoOrgGet.out.body.cloudAccountId, waMasterA);
    assert.equal(rSuperNoOrgGet.out.body.qualityRating, "GREEN");

    const rSuperNoOrgPut = makeFakeRes();
    await putMasterSendSwitch(
      {
        params: { id: waMasterB },
        user: { id: superNoOrgId, role: UserRole.SUPER_ADMIN },
        body: { desligado: false, motivo: "Religado por SUPER_ADMIN sem organização" },
      } as unknown as Request,
      rSuperNoOrgPut.res,
    );
    assert.equal(rSuperNoOrgPut.out.status, 200, "SUPER_ADMIN sem organização deve conseguir PUT");
    assert.equal(rSuperNoOrgPut.out.body.desligado, false);

    // governance_events gravado também na orgA (conta que havia sido pausada!)
    const govReenableOrgA = await p.governanceEvent.findMany({
      where: { organizationId: orgA, kind: "switch", target: "master.send", actorUserId: superNoOrgId },
    });
    assert.equal(govReenableOrgA.length, 1, "governance_events deve ser gravado também na org da conta que foi pausada");

    // sendTemplate volta a passar!
    const sendOk = await sendTemplateByChannelAccount(
      caMasterA,
      { to: PHONE_DEST, templateName: "aviso_lead_novo", languageCode: "pt_BR" },
      { fetch: async () => { fetchCalls++; return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 }); } },
    );
    assert.equal(sendOk.ok, true);
    assert.equal(fetchCalls, 1);

    // 5. DOWNGRADE desliga master.send -> SUPER_ADMIN religa -> reentrega do mesmo DOWNGRADE NÃO desliga de novo
    const evDown = patchFixture(webhookQualityDowngrade, wabaMasterA, 1765800600);
    assert.equal((await postWebhook(evDown)).status, 200);
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.masterSendDisabled, true);

    const rSuperOn2 = makeFakeRes();
    await putMasterSendSwitch(
      {
        params: { id: waMasterA },
        user: { id: superAdminId, organizationId: orgB, role: UserRole.SUPER_ADMIN },
        body: { desligado: false, motivo: "Religado após downgrade" },
      } as unknown as Request,
      rSuperOn2.res,
    );
    assert.equal(rSuperOn2.out.status, 200);
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.masterSendDisabled, false);

    assert.equal((await postWebhook(evDown)).status, 200);
    assert.equal((await readMasterQualityStatus(orgA, waMasterA))?.masterSendDisabled, false, "reentrega antiga de DOWNGRADE depois de religar não pode desligar de novo");

    // 6. Privacidade: nenhum display_phone_number nem token em logs, app_settings, alertas ou push
    const qualRow = await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: orgA, key: masterQualityKey(waMasterA) } } });
    const allText = [logLines.join("\n"), JSON.stringify(alerts), JSON.stringify(pushes), JSON.stringify(qualRow?.value)].join("\n");
    assert.ok(!allText.includes("5511999990000"), "display_phone_number não pode vazar");
    assert.ok(!allText.includes(TOKEN_A), "accessToken não pode vazar");
    assert.ok(!allText.includes(PHONE_DEST), "telefone de destino não pode vazar");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    if (prevWh === undefined) delete process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
    else process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = prevWh;
    if (prevSec === undefined) delete process.env.META_APP_SECRET_WHATSAPP;
    else process.env.META_APP_SECRET_WHATSAPP = prevSec;
    if (prevQual === undefined) delete process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
    else process.env.WHATSAPP_MASTER_QUALITY_ENABLED = prevQual;
    if (prevTpl === undefined) delete process.env.WHATSAPP_TEMPLATES_ENABLED;
    else process.env.WHATSAPP_TEMPLATES_ENABLED = prevTpl;
    if (prevCap === undefined) delete process.env.WHATSAPP_MASTER_CAP_ENABLED;
    else process.env.WHATSAPP_MASTER_CAP_ENABLED = prevCap;
  }
});

test("1B.14 pausa sem conta única só com 2+ contas MASTER (WABA desconhecido, CLIENT inativa e MASTER inativa não pausam)", { skip }, async () => {
  const { createWhatsAppCloudRouter, whatsappCloudDeps, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
  const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
  const { SYSTEM_ORG } = await import("../push/push.vapid.js");

  const prevWh = process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
  const prevSec = process.env.META_APP_SECRET_WHATSAPP;
  const prevQual = process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
  const secret = "segredo-1b14-amb";
  process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
  process.env.META_APP_SECRET_WHATSAPP = secret;
  process.env.WHATSAPP_MASTER_QUALITY_ENABLED = "1";

  await p.appSetting.deleteMany({ where: { organizationId: SYSTEM_ORG, key: "master.send" } });

  const alerts: Array<{ key: string; message: string }> = [];
  const pushes: Array<{ userIds: string[]; title: string; body: string }> = [];
  const logs: string[] = [];

  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(
    createWhatsAppCloudRouter(
      whatsappCloudDeps({
        masterQualityHooks: {
          log: {
            info: (o, m) => logs.push(JSON.stringify(o) + " " + m),
            warn: (o, m) => logs.push(JSON.stringify(o) + " " + m),
          },
          alertOps: async (key, message) => { alerts.push({ key, message }); },
          sendPush: async (userIds, payload) => { pushes.push({ userIds, title: payload.title, body: payload.body }); },
        },
      }),
    ),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;

  const post = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    return fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sig },
      body: raw,
    });
  };

  try {
    // 1. FLAGGED de WABA desconhecido -> só log + aviso (master-quality-unknown-waba:), NÃO pausa master.send!
    assert.equal((await post(patchFixture(webhookQualityFlagged, wabaUnknown, 1765800700))).status, 200);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key: "master.send" } } }), null, "WABA desconhecido não pode pausar master.send");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].key, `master-quality-unknown-waba:${wabaUnknown}`);
    assert.equal(pushes.length, 0);

    // 2. FLAGGED de WABA com conta CLIENT inativa -> só log + aviso, NÃO pausa master.send!
    assert.equal((await post(patchFixture(webhookQualityFlagged, wabaClientInactive, 1765800705))).status, 200);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key: "master.send" } } }), null, "CLIENT inativa não pode pausar master.send");
    assert.equal(alerts.length, 2);
    assert.equal(alerts[1].key, `master-quality-unknown-waba:${wabaClientInactive}`);
    assert.equal(pushes.length, 0);

    // 3. FLAGGED de WABA só com conta MASTER inativa -> alerta crítico (master-quality-ambiguous:), NÃO pausa master.send!
    assert.equal((await post(patchFixture(webhookQualityFlagged, wabaMasterInactive, 1765800710))).status, 200);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key: "master.send" } } }), null, "WABA só com MASTER inativa não pausa master.send");
    assert.equal(alerts.length, 3);
    assert.equal(alerts[2].key, `master-quality-ambiguous:${wabaMasterInactive}`);
    assert.match(alerts[2].message, /conta mestre inativa/);
    assert.equal(pushes.length, 0);

    // 4. Duas contas MASTER (1 ativa + 1 inativa) no mesmo WABA recebendo FLAGGED -> conta 2+ mestres -> PAUSA master.send!
    assert.equal((await post(patchFixture(webhookQualityFlagged, wabaMix, 1765800715))).status, 200);
    const swMix = await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key: "master.send" } } });
    assert.equal((swMix?.value as { desligado?: boolean })?.desligado, true, "1 MASTER ativa + 1 inativa no mesmo WABA deve pausar master.send");
    assert.equal(alerts.length, 4);
    assert.equal(alerts[3].key, `master-quality-ambiguous:${wabaMix}`);
    assert.match(alerts[3].message, /evento de qualidade sem conta única/);
    assert.equal(pushes.length, 2);

    // Reseta master.send para testar duas contas MASTER ativas no mesmo WABA
    await p.appSetting.deleteMany({ where: { organizationId: SYSTEM_ORG, key: "master.send" } });

    // 5. Duas contas MASTER ativas no mesmo WABA: UPGRADE só alerta; FLAGGED pausa master.send!
    assert.equal((await post(patchFixture(webhookQualityUpgrade, wabaDup, 1765800720))).status, 200);
    assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key: "master.send" } } }), null);
    assert.equal(alerts.length, 5);
    assert.equal(alerts[4].key, `master-quality-ambiguous:${wabaDup}`);

    assert.equal((await post(patchFixture(webhookQualityFlagged, wabaDup, 1765800725))).status, 200);
    const swDup = await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key: "master.send" } } });
    assert.equal((swDup?.value as { desligado?: boolean })?.desligado, true, "2 contas MASTER no mesmo WABA deve pausar master.send");
    assert.equal(alerts.length, 6);
    assert.equal(alerts[5].key, `master-quality-ambiguous:${wabaDup}`);
    assert.match(alerts[5].message, /evento de qualidade sem conta única/);
    assert.equal(pushes.length, 4);
    assert.ok(!logs.join("\n").includes("5511999990000"));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    if (prevWh === undefined) delete process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
    else process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = prevWh;
    if (prevSec === undefined) delete process.env.META_APP_SECRET_WHATSAPP;
    else process.env.META_APP_SECRET_WHATSAPP = prevSec;
    if (prevQual === undefined) delete process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
    else process.env.WHATSAPP_MASTER_QUALITY_ENABLED = prevQual;
  }
});

test("1B.14 concorrência no corte de teto em YELLOW explícito (dois eventos simultâneos cortam só 1x)", { skip }, async () => {
  const { createWhatsAppCloudRouter, whatsappCloudDeps, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
  const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
  const { masterCapKey, readMasterDailyStatus } = await import("./masterCap.js");
  const { masterQualityKey, readMasterQualityStatus } = await import("./masterQuality.js");

  const prevWh = process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
  const prevSec = process.env.META_APP_SECRET_WHATSAPP;
  const prevQual = process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
  const secret = "segredo-1b14-conc2";
  process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
  process.env.META_APP_SECRET_WHATSAPP = secret;
  process.env.WHATSAPP_MASTER_QUALITY_ENABLED = "1";

  await p.appSetting.upsert({
    where: { organizationId_key: { organizationId: orgB, key: masterCapKey(waMasterB) } },
    create: { organizationId: orgB, key: masterCapKey(waMasterB), value: { dailyCap: 200 } },
    update: { value: { dailyCap: 200 } },
  });
  await p.appSetting.deleteMany({ where: { organizationId: orgB, key: masterQualityKey(waMasterB) } });

  const alerts: Array<{ key: string; message: string }> = [];
  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(
    createWhatsAppCloudRouter(
      whatsappCloudDeps({
        masterQualityHooks: {
          alertOps: async (key, message) => { alerts.push({ key, message }); },
          sendPush: async () => {},
        },
      }),
    ),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;

  const post = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    return fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sig },
      body: raw,
    });
  };

  try {
    const mkYellow = (seq: number) => ({
      object: "whatsapp_business_account",
      entry: [{
        id: wabaMasterB,
        time: 1765800800 + seq,
        changes: [{
          field: "phone_number_quality_update",
          value: {
            display_phone_number: "5511999990000",
            event: "YELLOW",
            current_quality_rating: "YELLOW",
            current_limit: "TIER_1K",
            max_daily_conversation_per_phone: 1000,
            seq,
          },
        }],
      }],
    });
    const [r1, r2] = await Promise.all([post(mkYellow(1)), post(mkYellow(2))]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    assert.equal((await readMasterDailyStatus(orgB, waMasterB))?.dailyCap, 100, "corte concorrente acontece só uma vez");
    assert.equal((await readMasterQualityStatus(orgB, waMasterB))?.qualityRating, "YELLOW");
    assert.equal(alerts.length, 1);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    if (prevWh === undefined) delete process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
    else process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = prevWh;
    if (prevSec === undefined) delete process.env.META_APP_SECRET_WHATSAPP;
    else process.env.META_APP_SECRET_WHATSAPP = prevSec;
    if (prevQual === undefined) delete process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
    else process.env.WHATSAPP_MASTER_QUALITY_ENABLED = prevQual;
  }
});
