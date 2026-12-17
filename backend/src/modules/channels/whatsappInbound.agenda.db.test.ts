/**
 * 1.9-boot com banco, de ponta a ponta: o webhook real da EvoGo grava inbound_items, o boot
 * (iniciarEntradaWhatsapp, com o registro global de processadores) liga a entrada e UMA rodada do ciclo
 * transforma a mensagem em conversa + chat_message e o SAIR em descadastro direto (sem REVOKE).
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { assinarCaminho } from "../webhooks/pathSignature.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const KEYS = [
  "WEBHOOK_PATH_KEY", "WHATSAPP_EVOGO_WEBHOOK_ENABLED", "WHATSAPP_INBOUND_CYCLE_ENABLED", "WHATSAPP_INBOUND_CYCLE_DISABLED",
  "WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_SUPPRESSION_REVOKE_ENABLED", "APP_ENCRYPTION_KEY", "WHATSAPP_OPTOUT_DIRECT_ENABLED",
] as const;
const orig = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const f = enabled ? novaFabrica() : null;

after(async () => {
  for (const k of KEYS) if (orig[k] === undefined) delete process.env[k]; else process.env[k] = orig[k];
  if (!f) return;
  const { prisma } = await import("../../services/db.js");
  const { resetInboundHandlersForTest } = await import("./inbound.cycle.js");
  resetInboundHandlersForTest();
  const pre = `${f.prefixo}%`;
  await prisma.$executeRaw`DELETE FROM inbound_items WHERE channel_account_id LIKE ${pre}`;
  await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
  await prisma.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
  await prisma.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${pre}`;
  await prisma.$executeRaw`DELETE FROM whatsapp_instances WHERE id LIKE ${pre}`;
  await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  // O token do chip fica em app_settings; sobra dele quebra a contagem do rotateKey.db.test
  await prisma.$executeRaw`DELETE FROM app_settings WHERE organization_id LIKE ${pre}`;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${pre}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await f.limpar();
  await prisma.$disconnect();
});

test("boot + uma rodada: mensagem da EvoGo vira conversa e chat_message; SAIR descadastra direto", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.WEBHOOK_PATH_KEY = "x".repeat(32);
  process.env.WHATSAPP_EVOGO_WEBHOOK_ENABLED = "1";
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
  delete process.env.WHATSAPP_INBOUND_CYCLE_DISABLED;
  // R2: com a chave da 1.10b-2, o descadastro direto também cancela a fila de massa e automação do contato
  process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "1";

  const { prisma } = await import("../../services/db.js");
  const { buildApp } = await import("../../app.js");
  const { setPublicIngestForTests } = await import("../../middlewares/auth.js");
  const { chipTokenKey } = await import("../whatsapp/chipToken.js");
  const { contactHash } = await import("./suppressions.js");
  const { iniciarEntradaWhatsapp } = await import("./whatsappInbound.agenda.js");
  const { registerInboundHandler, resetInboundHandlersForTest, runInboundCycleOnce } = await import("./inbound.cycle.js");
  const { registerScheduler } = await import("../ops/heartbeat.js");

  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const id = `${f!.prefixo}-evogo`;
  const instance = `${id}-chip`;
  await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, meta_app_key, login_type, active_since)
    VALUES (${id}, 'whatsapp', ${id}, ${cli.id}, ${org.id}, 'CLIENT', 'active', 'nenhum', 'evogo', ${new Date("2026-01-01T00:00:00Z")})`;
  await prisma.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, provider, organization_id, channel_account_id, scope)
    VALUES (${instance}, ${cli.id}, ${instance}, ${instance}, 'evogo', ${org.id}, ${id}, 'CLIENT')`;
  await prisma.appSetting.create({ data: { organizationId: org.id, key: chipTokenKey(instance), value: { token: "chip-secret" } } });

  const server = buildApp().listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    setPublicIngestForTests("meta_webhooks");
    const url = `http://127.0.0.1:${address.port}/api/webhooks/whatsapp/evogo/${id}/${assinarCaminho(id, process.env.WEBHOOK_PATH_KEY!)}`;
    const post = (chat: string, msgId: string, texto: string) => fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        instanceName: instance, instanceToken: "chip-secret", event: "Message",
        data: { Info: { Chat: `${chat}@s.whatsapp.net`, ID: msgId, IsFromMe: false, Timestamp: new Date().toISOString() }, Message: { conversation: texto } },
      }),
    });
    assert.equal((await post("5511988880001", "BOOTMSG1", "oi, tudo bem?")).status, 200);
    assert.equal((await post("5511988880002", "BOOTSAIR1", "SAIR")).status, 200);
    const itens = await prisma.$queryRaw<Array<{ id: bigint; state: string; optout_candidate: boolean }>>`
      SELECT id, state, optout_candidate FROM inbound_items WHERE channel_account_id = ${id} ORDER BY id`;
    assert.deepEqual(itens.map((i) => [i.state, i.optout_candidate]), [["recebido", false], ["recebido", true]]);
    const linhaFila = async (fonte: string, fone: string) => {
      const oid = `${f!.prefixo}-ob-${fonte}-${fone}`;
      await prisma.$executeRaw`
        INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, status,
          next_attempt_at, expires_at, created_at, channel_account_id)
        VALUES (${oid}, ${cli.id}, 'x', ${fonte}, ${`src-${oid}`}, ${fone}, 'CONTACT', 'oi', 'PENDING', now(), now() + interval '6 hours', now(), ${id})`;
      return oid;
    };
    const massaSair = await linhaFila("LAUNCH_MESSAGE", "5511988880002");
    const massaOutro = await linhaFila("LAUNCH_MESSAGE", "5511988880001");

    // Boot: registro global real, timers falsos (nada fica rodando no teste)
    resetInboundHandlersForTest();
    const timers: number[] = [];
    assert.equal(iniciarEntradaWhatsapp({
      register: registerInboundHandler,
      registerScheduler,
      agendar: (_fn, ms) => { timers.push(ms); return {}; },
      repetir: (_fn, ms) => { timers.push(ms); return {}; },
      rodada: async () => undefined,
    }), true);
    assert.equal(timers.length, 1);

    // Uma rodada do ciclo, com os processadores registrados pelo boot
    await runInboundCycleOnce();

    const depois = await prisma.$queryRaw<Array<{ state: string; last_error: string | null }>>`
      SELECT state, last_error FROM inbound_items WHERE channel_account_id = ${id} ORDER BY id`;
    assert.deepEqual(depois, [{ state: "feito", last_error: null }, { state: "feito", last_error: "optout:direto" }]);

    const convs = await prisma.$queryRaw<Array<{ id: string; contact_key: string; number_id: string; unread_count: number }>>`
      SELECT id, contact_key, number_id, unread_count FROM chat_conversations WHERE client_id = ${cli.id}`;
    assert.equal(convs.length, 1, "só a mensagem vira conversa; o SAIR não");
    assert.equal(convs[0].contact_key, "5511988880001");
    assert.equal(convs[0].number_id, id);
    assert.equal(convs[0].unread_count, 1);
    const msgs = await prisma.$queryRaw<Array<{ direction: string; origin: string; provider_message_id: string; text: string }>>`
      SELECT direction, origin, provider_message_id, text FROM chat_messages WHERE conversation_id = ${convs[0].id}`;
    assert.deepEqual(msgs, [{ direction: "IN", origin: "INBOUND", provider_message_id: "BOOTMSG1", text: "" }]);

    const sup = await prisma.$queryRaw<Array<{ source_item_id: bigint | null; revoked_at: Date | null }>>`
      SELECT source_item_id, revoked_at FROM contact_suppressions
      WHERE client_id = ${cli.id} AND contact_hash = ${contactHash("whatsapp", "5511988880002")}`;
    assert.deepEqual(sup, [{ source_item_id: itens[1].id, revoked_at: null }]);
    const fila = await prisma.$queryRaw<Array<{ id: string; status: string }>>`SELECT id, status FROM whatsapp_outbox WHERE client_id = ${cli.id} ORDER BY id`;
    assert.deepEqual(Object.fromEntries(fila.map((l) => [l.id, l.status])), { [massaSair]: "SKIPPED", [massaOutro]: "PENDING" },
      "não pergunta nem confirma; cancela só a massa de quem saiu (R2)");
    // Contador da entrada (1.10b-2): a marca optout:direto entra em descadastros
    const { contarEntrada } = await import("../whatsapp/entradaRetencao.js");
    const c = await contarEntrada(prisma, { organizationId: org.id, desde: new Date(Date.now() - 3600_000), ate: new Date(Date.now() + 60_000) });
    assert.equal(c.descadastros.direto, 1);
  } finally {
    resetInboundHandlersForTest();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("R1: SAIR parado há mais de 24 h não vira 'falhou': no direto descadastra; mensagem comum velha vira 'falhou'", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
  delete process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED;
  const { prisma } = await import("../../services/db.js");
  const { contactHash } = await import("./suppressions.js");
  const { runInboundCycleOnce } = await import("./inbound.cycle.js");
  const { processarItemWhatsapp } = await import("../whatsapp/entradaMensagem.js");

  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const id = `${f!.prefixo}-velho`;
  await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, meta_app_key, login_type)
    VALUES (${id}, 'whatsapp', ${id}, ${cli.id}, ${org.id}, 'CLIENT', 'active', 'nenhum', 'evogo')`;
  await prisma.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, provider, organization_id, channel_account_id, scope)
    VALUES (${`${id}-chip`}, ${cli.id}, ${`${id}-chip`}, ${`${id}-chip`}, 'evogo', ${org.id}, ${id}, 'CLIENT')`;
  const velho = new Date(Date.now() - 30 * 3600_000);
  const novoItem = async (sender: string, pid: string, optout: boolean) => {
    const [r] = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at)
      VALUES ('whatsapp', ${id}, ${id}, ${sender}, ${cli.id}, ${org.id}, 'CLIENT', 'message', ${`message:${pid}`},
        'recebido', ${velho}, ${optout}, ${velho})
      RETURNING id`;
    return r.id;
  };
  const sair = await novoItem("5511988880011", "VELHOSAIR", true);
  const comum = await novoItem("5511988880012", "VELHOMSG", false);

  await runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });

  const estado = async (i: bigint) => (await prisma.$queryRaw<Array<{ state: string; last_error: string | null }>>`
    SELECT state, last_error FROM inbound_items WHERE id = ${i}`)[0];
  assert.deepEqual(await estado(sair), { state: "feito", last_error: "optout:direto" }, "o SAIR velho é tratado, não expira");
  assert.deepEqual(await estado(comum), { state: "falhou", last_error: "passou de 24 h" }, "o teto de 24 h segue valendo para o resto");
  const sup = await prisma.$queryRaw<Array<{ source_item_id: bigint | null }>>`
    SELECT source_item_id FROM contact_suppressions
    WHERE client_id = ${cli.id} AND contact_hash = ${contactHash("whatsapp", "5511988880011")} AND revoked_at IS NULL`;
  assert.deepEqual(sup, [{ source_item_id: sair }]);

  // Com a pergunta (REVOKE) o teto de 24 h continua valendo para o SAIR (1.10b-1/1.10b-2 tratam esse caso)
  process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
  const sairPergunta = await novoItem("5511988880013", "VELHOSAIR2", true);
  await runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
  assert.equal((await estado(sairPergunta)).state, "falhou");
  delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
});
