/**
 * 1B.14: testes unitários puros da qualidade e nível de envio do número mestre.
 * Não importa services/db.js nem config/env.ts (roda em `npm test` sem variáveis).
 *   cd backend && node --import tsx --test src/modules/channels/masterQuality.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OTHER_ENV } from "../../config/flags.js";
import { nivelDaChave, primeiraAcao } from "../ops/alertLevels.js";
import {
  webhookQualityDowngrade,
  webhookQualityFlagged,
  webhookQualityOnboarding,
  webhookQualityRed,
  webhookQualityUnflagged,
  webhookQualityUpgrade,
  webhookQualityYellow,
} from "../../test-fixtures/meta/webhookQualityUpdate.js";
import {
  MASTER_QUALITY_KEY_PREFIX,
  dispatchMasterQualityPostActions,
  evaluateMasterQualityTransition,
  extractPhoneQualityUpdates,
  isCriticalQualityEventWithoutUniqueAccount,
  masterQualityAmbiguousAlertText,
  masterQualityCriticalAlertText,
  masterQualityEnabled,
  masterQualityKey,
  masterQualityOwnerPushPayload,
  masterQualityUnknownWabaAlertText,
  masterQualityYellowAlertText,
  messagingLimitRank,
  normalizeMessagingLimit,
  normalizeQualityRating,
  validateMasterSendSwitchChange,
  type MasterQualityPostAction,
  type MasterQualityState,
} from "./masterQuality.js";

const AQUI = dirname(fileURLToPath(import.meta.url));

test("masterQuality.ts não importa services/db.js nem config/env.ts no topo", () => {
  const src = readFileSync(join(AQUI, "masterQuality.ts"), "utf8");
  assert.doesNotMatch(src, /^import\s+.*services\/db/m);
  assert.doesNotMatch(src, /^import\s+.*config\/env/m);
  assert.doesNotMatch(src, /^import\s+.*push\.vapid/m);
});

test("WHATSAPP_MASTER_QUALITY_ENABLED nasce desligada e está registrada em OTHER_ENV", () => {
  assert.ok("WHATSAPP_MASTER_QUALITY_ENABLED" in OTHER_ENV, "flag nova precisa estar em config/flags.ts (OTHER_ENV)");
  const prev = process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
  try {
    delete process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
    assert.equal(masterQualityEnabled(), false);
    process.env.WHATSAPP_MASTER_QUALITY_ENABLED = "0";
    assert.equal(masterQualityEnabled(), false);
    process.env.WHATSAPP_MASTER_QUALITY_ENABLED = "true";
    assert.equal(masterQualityEnabled(), false);
    process.env.WHATSAPP_MASTER_QUALITY_ENABLED = "1";
    assert.equal(masterQualityEnabled(), true);
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_MASTER_QUALITY_ENABLED;
    else process.env.WHATSAPP_MASTER_QUALITY_ENABLED = prev;
  }
});

test("chave em app_settings usa prefixo whatsapp.master.quality:<cloudAccountId>", () => {
  assert.equal(MASTER_QUALITY_KEY_PREFIX, "whatsapp.master.quality:");
  assert.equal(masterQualityKey("wca_1"), "whatsapp.master.quality:wca_1");
});

test("normalização de qualidade e ranking de níveis de envio da Meta", () => {
  assert.equal(normalizeQualityRating("GREEN"), "GREEN");
  assert.equal(normalizeQualityRating("high"), "GREEN");
  assert.equal(normalizeQualityRating("YELLOW"), "YELLOW");
  assert.equal(normalizeQualityRating("Medium"), "YELLOW");
  assert.equal(normalizeQualityRating("RED"), "RED");
  assert.equal(normalizeQualityRating("low"), "RED");
  assert.equal(normalizeQualityRating("UNKNOWN"), "UNKNOWN");
  assert.equal(normalizeQualityRating("qualquer"), null);

  assert.equal(normalizeMessagingLimit("tier_250"), "TIER_250");
  assert.equal(normalizeMessagingLimit("TIER_1K"), "TIER_1K");
  assert.equal(normalizeMessagingLimit("TIER_10K"), "TIER_10K");
  assert.equal(normalizeMessagingLimit("TIER_UNLIMITED"), "TIER_UNLIMITED");
  assert.equal(normalizeMessagingLimit("INVALID"), null);

  assert.ok(messagingLimitRank("TIER_50")! < messagingLimitRank("TIER_250")!);
  assert.ok(messagingLimitRank("TIER_250")! < messagingLimitRank("TIER_1K")!);
  assert.ok(messagingLimitRank("TIER_1K")! < messagingLimitRank("TIER_2K")!);
  assert.ok(messagingLimitRank("TIER_2K")! < messagingLimitRank("TIER_10K")!);
  assert.ok(messagingLimitRank("TIER_10K")! < messagingLimitRank("TIER_100K")!);
  assert.ok(messagingLimitRank("TIER_100K")! < messagingLimitRank("TIER_UNLIMITED")!);
  assert.equal(messagingLimitRank("INVALID"), null);
});

test("extractPhoneQualityUpdates: FLAGGED conta como RED (decisão provisória); amarelo só para YELLOW/MEDIUM; aceita singular e plural", () => {
  // FLAGGED (DECISAO PROVISÓRIA até V3.12): conta como RED
  const flagged = extractPhoneQualityUpdates(webhookQualityFlagged);
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].wabaId, "102290129340398");
  assert.equal(flagged[0].event, "FLAGGED");
  assert.equal(flagged[0].qualityRating, "RED");
  assert.equal(flagged[0].messagingLimit, "TIER_1K");
  assert.equal(flagged[0].maxDailyConversations, 1000);
  assert.equal(flagged[0].entryTime, 1765800400);
  assert.equal(flagged[0].phoneNumberId, null);
  assert.ok(flagged[0].eventHash.length === 64);
  assert.equal(flagged[0].dedupeKey, `account:phone_number_quality_update:${flagged[0].eventHash}`);
  assert.ok(!JSON.stringify(flagged[0]).includes("5511999990000"), "display_phone_number não pode aparecer no objeto extraído");

  // RED explícito
  const red = extractPhoneQualityUpdates(webhookQualityRed);
  assert.equal(red.length, 1);
  assert.equal(red[0].qualityRating, "RED");
  assert.equal(red[0].entryTime, 1765800415);

  // YELLOW e MEDIUM explícitos
  const yellow = extractPhoneQualityUpdates(webhookQualityYellow);
  assert.equal(yellow.length, 1);
  assert.equal(yellow[0].qualityRating, "YELLOW");

  const medium = extractPhoneQualityUpdates({
    object: "whatsapp_business_account",
    entry: [{
      id: "waba_m",
      time: 1765800411,
      changes: [{
        field: "phone_number_quality_update",
        value: { quality_rating: "MEDIUM", current_limit: "TIER_1K", max_daily_conversation_per_phone: 1000 },
      }],
    }],
  });
  assert.equal(medium.length, 1);
  assert.equal(medium[0].qualityRating, "YELLOW");

  // DOWNGRADE + singular max_daily_conversation_per_phone
  const down = extractPhoneQualityUpdates(webhookQualityDowngrade);
  assert.equal(down.length, 1);
  assert.equal(down[0].event, "DOWNGRADE");
  assert.equal(down[0].qualityRating, null);
  assert.equal(down[0].messagingLimit, "TIER_250");
  assert.equal(down[0].previousLimit, "TIER_1K");
  assert.equal(down[0].maxDailyConversations, 250);

  // UPGRADE, ONBOARDING, UNFLAGGED
  const upgrade = extractPhoneQualityUpdates(webhookQualityUpgrade);
  assert.equal(upgrade[0].event, "UPGRADE");
  assert.equal(upgrade[0].qualityRating, null);
  assert.equal(upgrade[0].maxDailyConversations, 10000);

  const onboarding = extractPhoneQualityUpdates(webhookQualityOnboarding);
  assert.equal(onboarding[0].event, "ONBOARDING");
  assert.equal(onboarding[0].qualityRating, null);
  assert.equal(onboarding[0].maxDailyConversations, 250);

  const unflagged = extractPhoneQualityUpdates(webhookQualityUnflagged);
  assert.equal(unflagged[0].event, "UNFLAGGED");
  assert.equal(unflagged[0].qualityRating, "GREEN");

  // Também aceita a forma plural `max_daily_conversations_per_phone`
  const plural = extractPhoneQualityUpdates({
    object: "whatsapp_business_account",
    entry: [{
      id: "waba_99",
      time: 1765800999,
      changes: [{
        field: "phone_number_quality_update",
        value: {
          phone_number_id: "100000000010001",
          event: "ONBOARDING",
          current_limit: "TIER_250",
          max_daily_conversations_per_phone: 250,
        },
      }],
    }],
  });
  assert.equal(plural.length, 1);
  assert.equal(plural[0].maxDailyConversations, 250);
  assert.equal(plural[0].phoneNumberId, "100000000010001");
  assert.equal(plural[0].entryTime, 1765800999);

  // Outros campos e payloads inválidos são ignorados
  assert.deepEqual(extractPhoneQualityUpdates(null), []);
  assert.deepEqual(extractPhoneQualityUpdates({ entry: [{ id: "w", changes: [{ field: "messages", value: {} }] }] }), []);
  assert.deepEqual(extractPhoneQualityUpdates({ entry: [{ id: "w", changes: [{ field: "phone_number_quality_update", value: {} }] }] }), []);
});

test("evaluateMasterQualityTransition: YELLOW->FLAGGED(RED)->YELLOW corta o teto UMA única vez; só limpa ao voltar para GREEN", () => {
  const uYellow1 = extractPhoneQualityUpdates(webhookQualityYellow)[0]; // time 1765800410
  const uFlagged = { ...extractPhoneQualityUpdates(webhookQualityFlagged)[0], entryTime: 1765800415 }; // FLAGGED -> RED
  const uYellow2 = {
    ...uYellow1,
    entryTime: 1765800430,
    eventHash: "2".repeat(64),
    dedupeKey: `account:phone_number_quality_update:${"2".repeat(64)}`,
  };
  const uGreen = extractPhoneQualityUpdates(webhookQualityUnflagged)[0]; // time 1765800500
  const uYellowAfterGreen = {
    ...uYellow1,
    entryTime: 1765800600,
    eventHash: "3".repeat(64),
    dedupeKey: `account:phone_number_quality_update:${"3".repeat(64)}`,
  };

  // 1. Primeiro YELLOW -> corta teto
  const t1 = evaluateMasterQualityTransition(null, uYellow1, "2026-12-16T10:00:00.000Z");
  assert.equal(t1.shouldCutCapInHalf, true);
  assert.equal(t1.shouldAlertYellow, true);
  assert.equal(t1.shouldDisableMasterSend, false);
  assert.equal(t1.nextState.yellowCapCutAt, "2026-12-16T10:00:00.000Z");

  // 2. Passa por FLAGGED (RED) -> desliga master.send e PRESERVA yellowCapCutAt
  const t2 = evaluateMasterQualityTransition(t1.nextState, uFlagged, "2026-12-16T10:05:00.000Z");
  assert.equal(t2.becameRed, true);
  assert.equal(t2.shouldDisableMasterSend, true);
  assert.equal(t2.shouldCutCapInHalf, false);
  assert.equal(t2.nextState.qualityRating, "RED");
  assert.equal(t2.nextState.yellowCapCutAt, "2026-12-16T10:00:00.000Z", "yellowCapCutAt preservado em RED");

  // 3. Volta para YELLOW (sem ter passado por GREEN) -> NÃO corta o teto de novo!
  const t3 = evaluateMasterQualityTransition(t2.nextState, uYellow2, "2026-12-16T10:10:00.000Z");
  assert.equal(t3.idempotentNoop, false);
  assert.equal(t3.nextState.qualityRating, "YELLOW");
  assert.equal(t3.shouldCutCapInHalf, false, "YELLOW->RED->YELLOW não pode cortar o teto duas vezes");
  assert.equal(t3.shouldAlertYellow, false);
  assert.equal(t3.nextState.yellowCapCutAt, "2026-12-16T10:00:00.000Z");

  // 4. Volta para GREEN (UNFLAGGED) -> limpa yellowCapCutAt, não religa master.send
  const t4 = evaluateMasterQualityTransition(t3.nextState, uGreen, "2026-12-16T11:00:00.000Z");
  assert.equal(t4.nextState.qualityRating, "GREEN");
  assert.equal(t4.nextState.yellowCapCutAt, null);
  assert.equal(t4.shouldDisableMasterSend, false);
  assert.equal(t4.shouldCutCapInHalf, false);

  // 5. Nova degradação futura (YELLOW após GREEN) -> agora corta novamente
  const t5 = evaluateMasterQualityTransition(t4.nextState, uYellowAfterGreen, "2026-12-16T12:00:00.000Z");
  assert.equal(t5.shouldCutCapInHalf, true);
  assert.equal(t5.shouldAlertYellow, true);
});

test("evaluateMasterQualityTransition: entry.time só cresce (evento antigo é ignorado e não sobrescreve estado mais novo)", () => {
  const uGreenNew = extractPhoneQualityUpdates(webhookQualityUnflagged)[0]; // time 1765800500
  const uFlaggedOld = extractPhoneQualityUpdates(webhookQualityFlagged)[0]; // time 1765800400 (< 1765800500)
  const uDownOld = extractPhoneQualityUpdates(webhookQualityDowngrade)[0]; // time 1765800420 (< 1765800500)

  const tNew = evaluateMasterQualityTransition(null, uGreenNew, "2026-12-16T12:00:00.000Z");
  assert.equal(tNew.nextState.qualityRating, "GREEN");
  assert.equal(tNew.nextState.lastEntryTime, 1765800500);

  const tOldFlagged = evaluateMasterQualityTransition(tNew.nextState, uFlaggedOld, "2026-12-16T12:05:00.000Z");
  assert.equal(tOldFlagged.idempotentNoop, true);
  assert.equal(tOldFlagged.ignoredOutOfOrder, true);
  assert.equal(tOldFlagged.shouldDisableMasterSend, false);
  assert.equal(tOldFlagged.nextState.qualityRating, "GREEN");

  const tOldDown = evaluateMasterQualityTransition(tNew.nextState, uDownOld, "2026-12-16T12:06:00.000Z");
  assert.equal(tOldDown.idempotentNoop, true);
  assert.equal(tOldDown.ignoredOutOfOrder, true);
  assert.equal(tOldDown.shouldDisableMasterSend, false);
  assert.equal(tOldDown.nextState.messagingLimit, "TIER_1K");
});

test("evaluateMasterQualityTransition: FLAGGED e DOWNGRADE desligam master.send; UNFLAGGED/UPGRADE não religam", () => {
  const uFlagged = extractPhoneQualityUpdates(webhookQualityFlagged)[0]; // time 1765800400
  const tFlagged = evaluateMasterQualityTransition(null, uFlagged, "2026-12-16T10:00:00.000Z");
  assert.equal(tFlagged.nextState.qualityRating, "RED");
  assert.equal(tFlagged.becameRed, true);
  assert.equal(tFlagged.shouldDisableMasterSend, true);
  assert.equal(tFlagged.shouldAlertCritical, true);
  assert.equal(tFlagged.shouldCutCapInHalf, false);

  const uDown = extractPhoneQualityUpdates(webhookQualityDowngrade)[0]; // time 1765800420
  const tDown = evaluateMasterQualityTransition(tFlagged.nextState, uDown, "2026-12-16T10:05:00.000Z");
  assert.equal(tDown.limitDowngraded, true);
  assert.equal(tDown.shouldDisableMasterSend, true);
  assert.equal(tDown.shouldAlertCritical, true);
  assert.equal(tDown.nextState.messagingLimit, "TIER_250");
  assert.equal(tDown.nextState.previousMessagingLimit, "TIER_1K");

  const uUpgrade = extractPhoneQualityUpdates(webhookQualityUpgrade)[0]; // time 1765800480
  const tUp = evaluateMasterQualityTransition(tDown.nextState, uUpgrade, "2026-12-16T10:10:00.000Z");
  assert.equal(tUp.shouldDisableMasterSend, false);
  assert.equal(tUp.shouldAlertCritical, false);
  assert.equal(tUp.nextState.messagingLimit, "TIER_10K");

  // Eventos críticos para 2+ contas MASTER no mesmo WABA
  assert.equal(isCriticalQualityEventWithoutUniqueAccount(uFlagged), true);
  assert.equal(isCriticalQualityEventWithoutUniqueAccount(extractPhoneQualityUpdates(webhookQualityRed)[0]), true);
  assert.equal(isCriticalQualityEventWithoutUniqueAccount(uDown), true);
  assert.equal(isCriticalQualityEventWithoutUniqueAccount(extractPhoneQualityUpdates(webhookQualityYellow)[0]), false);
  assert.equal(isCriticalQualityEventWithoutUniqueAccount(extractPhoneQualityUpdates(webhookQualityUnflagged)[0]), false);
  assert.equal(isCriticalQualityEventWithoutUniqueAccount(uUpgrade), false);
});

test("validateMasterSendSwitchChange: só SUPER_ADMIN irrestrito altera/religa master.send; OWNER e ADMIN recebem 403", () => {
  const superOn = validateMasterSendSwitchChange({ role: "SUPER_ADMIN", scoped: false, desligado: false, motivo: "Liberado após revisão" });
  assert.equal(superOn.ok, true);

  const superOff = validateMasterSendSwitchChange({ role: "SUPER_ADMIN", scoped: false, desligado: true, motivo: "Contenção de incidente" });
  assert.equal(superOff.ok, true);

  // OWNER recebe 403 com texto verdadeiro
  const ownerOn = validateMasterSendSwitchChange({ role: "OWNER", scoped: false, desligado: false, motivo: "Qualidade voltou a verde" });
  assert.equal(ownerOn.ok, false);
  if (!ownerOn.ok) {
    assert.equal(ownerOn.status, 403);
    assert.equal(ownerOn.code, "MASTER_SEND_SUPER_ADMIN_ONLY");
    assert.equal(ownerOn.error, "Só o administrador da plataforma religa o envio pelo número mestre.");
  }

  const ownerOff = validateMasterSendSwitchChange({ role: "OWNER", scoped: false, desligado: true, motivo: "pausa" });
  assert.equal(ownerOff.ok, false);
  if (!ownerOff.ok) {
    assert.equal(ownerOff.status, 403);
    assert.equal(ownerOff.error, "Só o administrador da plataforma altera o envio pelo número mestre.");
  }

  // ADMIN também recebe 403 tanto para religar quanto para desligar
  for (const desligado of [false, true]) {
    const adm = validateMasterSendSwitchChange({ role: "ADMIN", scoped: false, desligado, motivo: "x" });
    assert.equal(adm.ok, false);
    if (!adm.ok) assert.equal(adm.status, 403);
  }

  // SUPER_ADMIN scoped -> 403
  const scopedSuper = validateMasterSendSwitchChange({ role: "SUPER_ADMIN", scoped: true, desligado: false, motivo: "x" });
  assert.equal(scopedSuper.ok, false);
  if (!scopedSuper.ok) assert.equal(scopedSuper.status, 403);

  // Sem motivo -> 400
  const noReason = validateMasterSendSwitchChange({ role: "SUPER_ADMIN", scoped: false, desligado: false, motivo: "   " });
  assert.equal(noReason.ok, false);
  if (!noReason.ok) {
    assert.equal(noReason.status, 400);
    assert.equal(noReason.code, "MOTIVO_OBRIGATORIO");
  }

  // desligado não booleano -> 400
  const badBool = validateMasterSendSwitchChange({ role: "SUPER_ADMIN", scoped: false, desligado: "false", motivo: "ok" });
  assert.equal(badBool.ok, false);
  if (!badBool.ok) assert.equal(badBool.status, 400);
});

test("alertLevels classifica os 4 prefixos de qualidade e todos os textos ficam sem travessão", () => {
  assert.equal(nivelDaChave("master-quality-critical:org1:acc1"), "critico");
  assert.equal(nivelDaChave("master-quality-yellow:org1:acc1"), "aviso");
  assert.equal(nivelDaChave("master-quality-ambiguous:waba1"), "critico");
  assert.equal(nivelDaChave("master-quality-unknown-waba:waba1"), "aviso");
  assert.ok(primeiraAcao("master-quality-critical:org1:acc1").includes("master.send"));
  assert.ok(primeiraAcao("master-quality-yellow:org1:acc1").includes("teto diário"));
  assert.ok(primeiraAcao("master-quality-ambiguous:waba1").includes("sem conta mestre única"));
  assert.ok(primeiraAcao("master-quality-unknown-waba:waba1").includes("nenhuma pausa"));

  const textos = [
    masterQualityCriticalAlertText({ becameRed: true, limitDowngraded: false, messagingLimit: "TIER_1K", previousLimit: null }),
    masterQualityCriticalAlertText({ becameRed: false, limitDowngraded: true, messagingLimit: "TIER_250", previousLimit: "TIER_1K" }),
    masterQualityCriticalAlertText({ becameRed: true, limitDowngraded: true, messagingLimit: "TIER_250", previousLimit: "TIER_1K" }),
    masterQualityYellowAlertText({ messagingLimit: "TIER_1K", capBefore: 250, capAfter: 125 }),
    masterQualityYellowAlertText({ messagingLimit: null, capBefore: 1, capAfter: 1 }),
    masterQualityAmbiguousAlertText({ reason: "multiple_masters", wabaId: "w1", candidateCount: 2, masterSendDisabledNow: true }),
    masterQualityAmbiguousAlertText({ reason: "multiple_masters", wabaId: "w1", candidateCount: 2, masterSendDisabledNow: false }),
    masterQualityAmbiguousAlertText({ reason: "inactive_master", wabaId: "w1", candidateCount: 1, masterSendDisabledNow: false }),
    masterQualityUnknownWabaAlertText({ wabaId: "w_desconhecido", event: "FLAGGED", messagingLimit: "TIER_1K" }),
    masterQualityOwnerPushPayload("acc_1", "msg").title,
    primeiraAcao("master-quality-critical:org1:acc1"),
    primeiraAcao("master-quality-yellow:org1:acc1"),
    primeiraAcao("master-quality-ambiguous:waba1"),
    primeiraAcao("master-quality-unknown-waba:waba1"),
  ];
  for (const t of textos) {
    assert.ok(!t.includes("—"), `texto não pode ter travessão: ${t}`);
    assert.ok(t.length > 5);
  }
});

test("dispatchMasterQualityPostActions dispara crítico, amarelo, ambíguo, mestre inativo e WABA desconhecido sem lançar erro", async () => {
  const alerts: Array<{ key: string; message: string }> = [];
  const pushes: Array<{ orgId: string; title: string; body: string; url: string; tag: string }> = [];
  const logs: string[] = [];
  const log = {
    info: (o: Record<string, unknown>, m: string) => logs.push(JSON.stringify(o) + " " + m),
    warn: (o: Record<string, unknown>, m: string) => logs.push(JSON.stringify(o) + " " + m),
  };

  const actions: MasterQualityPostAction[] = [
    {
      kind: "account",
      organizationId: "org_1",
      cloudAccountId: "wca_1",
      qualityRating: "RED",
      previousQualityRating: "GREEN",
      messagingLimit: "TIER_1K",
      previousMessagingLimit: "TIER_1K",
      event: "FLAGGED",
      becameRed: true,
      limitDowngraded: false,
      masterSendDisabledNow: true,
      disableReason: "Qualidade do número mestre caiu para vermelha (webhook da Meta).",
      disabledAtIso: "2026-12-16T12:00:00.000Z",
      shouldAlertCritical: true,
      shouldAlertYellow: false,
      capBefore: null,
      capAfter: null,
    },
    {
      kind: "account",
      organizationId: "org_2",
      cloudAccountId: "wca_2",
      qualityRating: "YELLOW",
      previousQualityRating: "GREEN",
      messagingLimit: "TIER_1K",
      previousMessagingLimit: "TIER_1K",
      event: "YELLOW",
      becameRed: false,
      limitDowngraded: false,
      masterSendDisabledNow: false,
      disableReason: null,
      disabledAtIso: null,
      shouldAlertCritical: false,
      shouldAlertYellow: true,
      capBefore: 250,
      capAfter: 125,
    },
    {
      kind: "ambiguous",
      reason: "multiple_masters",
      wabaId: "waba_dup",
      candidateCount: 2,
      candidateOrgIds: ["org_1", "org_2"],
      qualityRating: "RED",
      messagingLimit: "TIER_1K",
      event: "FLAGGED",
      masterSendDisabledNow: true,
      disableReason: "Evento de qualidade sem conta única (WABA waba_dup, evento FLAGGED); master.send desligada por segurança.",
      disabledAtIso: "2026-12-16T12:01:00.000Z",
    },
    {
      kind: "ambiguous",
      reason: "inactive_master",
      wabaId: "waba_inat",
      candidateCount: 1,
      candidateOrgIds: ["org_1"],
      qualityRating: "RED",
      messagingLimit: "TIER_1K",
      event: "FLAGGED",
      masterSendDisabledNow: false,
      disableReason: null,
      disabledAtIso: null,
    },
    {
      kind: "unknown_waba",
      wabaId: "waba_desconhecido",
      qualityRating: "RED",
      messagingLimit: "TIER_1K",
      event: "FLAGGED",
    },
  ];

  await dispatchMasterQualityPostActions(actions, {
    log,
    alertOps: async (key, message) => { alerts.push({ key, message }); },
    notifyOwners: async (orgId, payload) => { pushes.push({ orgId, ...payload }); },
  });

  assert.equal(alerts.length, 5);
  assert.equal(alerts[0].key, "master-quality-critical:org_1:wca_1");
  assert.equal(alerts[1].key, "master-quality-yellow:org_2:wca_2");
  assert.equal(alerts[2].key, "master-quality-ambiguous:waba_dup");
  assert.match(alerts[2].message, /evento de qualidade sem conta única/);
  assert.equal(alerts[3].key, "master-quality-ambiguous:waba_inat");
  assert.match(alerts[3].message, /conta mestre inativa/);
  assert.equal(alerts[4].key, "master-quality-unknown-waba:waba_desconhecido");
  assert.match(alerts[4].message, /Nenhuma pausa foi acionada/);

  assert.equal(pushes.length, 3); // 1 do account crítico + 2 do multiple_masters; inactive_master e unknown_waba não disparam push de pausa
  const joinedLogs = logs.join("\n");
  assert.match(joinedLogs, /whatsapp_master_qualidade_sem_conta_unica/);
  assert.match(joinedLogs, /whatsapp_master_qualidade_mestre_inativo/);
  assert.match(joinedLogs, /whatsapp_master_qualidade_waba_sem_mestre/);
  assert.match(joinedLogs, /"gov":"switch"/);

  // Falha no alertOps/notifyOwners não derruba o webhook
  await dispatchMasterQualityPostActions([actions[0], actions[4]], {
    log,
    alertOps: async () => { throw new Error("smtp fora"); },
    notifyOwners: async () => { throw new Error("push fora"); },
  });
});

test("estado inicial de MasterQualityState suporta lastEntryTime e preservação de yellowCapCutAt", () => {
  const prev: MasterQualityState = {
    qualityRating: "RED",
    previousQualityRating: "YELLOW",
    messagingLimit: "TIER_250",
    previousMessagingLimit: "TIER_1K",
    maxDailyConversations: 250,
    lastEvent: "FLAGGED",
    lastEventHash: "a".repeat(64),
    lastEntryTime: 1765800415,
    yellowCapCutAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:05:00.000Z",
  };
  const next = evaluateMasterQualityTransition(
    prev,
    {
      wabaId: "102290129340398",
      phoneNumberId: null,
      event: "YELLOW",
      qualityRating: "YELLOW",
      messagingLimit: "TIER_250",
      previousLimit: null,
      maxDailyConversations: 250,
      entryTime: 1765800425,
      eventHash: "f".repeat(64),
      dedupeKey: `account:phone_number_quality_update:${"f".repeat(64)}`,
    },
    "2026-12-16T10:10:00.000Z",
  );
  assert.equal(next.shouldCutCapInHalf, false);
  assert.equal(next.nextState.yellowCapCutAt, "2026-12-16T10:00:00.000Z");
});
