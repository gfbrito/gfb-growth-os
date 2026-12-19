/**
 * 1.10b-2 com banco: SAIR velho descadastra direto (ou fica pedido_antigo marcado sem a chave), varredor do SAIR
 * sem SIM em 24 h, botão "Parar promoções" da Meta (cliente e mestre), cancelamento da fila e do motor no
 * descadastro, SAIR no mestre (V3.17/D28) e o contador da entrada. Sem ALLOW_DB_TESTS=1 pula.
 */
import { describe, test, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const KEYS = [
  "WHATSAPP_SUPPRESSION_REVOKE_ENABLED", "WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_INBOUND_CYCLE_ENABLED", "APP_ENCRYPTION_KEY",
  "WHATSAPP_OPTOUT_DIRECT_ENABLED", "WHATSAPP_MASTER_REPLIES_ENABLED", "WHATSAPP_CLOUD_WEBHOOK_ENABLED",
] as const;
const orig = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const H = 3600_000;

describe("1.10b-2 com banco: descadastro direto", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  const f = novaFabrica();
  let prisma: typeof import("../../services/db.js").prisma;
  const contasExt: string[] = [];
  let seq = 0;
  let cli: { id: string; organizationId: string };
  let org: { id: string };

  const restoreEnv = () => {
    for (const k of KEYS) {
      if (orig[k] === undefined) delete process.env[k];
      else process.env[k] = orig[k];
    }
  };
  /** 1.10b-1 sempre ligada; `direto` liga a chave nova. */
  const ligar = (direto = true) => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
    process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
    if (direto) process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "1";
    else delete process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED;
  };
  afterEach(async () => {
    restoreEnv();
    // item pendente de um teste não cai no ciclo nem no varredor do seguinte
    if (contasExt.length) await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contasExt})`;
  });

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
    ({ prisma } = await import("../../services/db.js"));
    org = await f.organizacao();
  });

  beforeEach(async () => {
    cli = { id: (await f.cliente(org)).id, organizationId: org.id };
    (await import("./descadastroDireto.js")).zerarRelogioVarreduraParaTeste();
    await desdeDaChave(new Date(Date.now() - 30 * 24 * H));
  });

  /** Virada da chave do varredor (app_settings _system); null apaga (próxima passada grava "agora"). */
  async function desdeDaChave(d: Date | null) {
    const { ORG_SISTEMA, CHAVE_DESDE } = await import("./descadastroDireto.js");
    await prisma.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${ORG_SISTEMA} AND key = ${CHAVE_DESDE}`;
    if (d) await prisma.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at)
      VALUES (${ORG_SISTEMA}, ${CHAVE_DESDE}, jsonb_build_object('desde', ${d.toISOString()}::text), now())`;
  }

  after(async () => {
    restoreEnv();
    if (!prisma) return;
    const pre = `${f.prefixo}%`;
    if (contasExt.length) await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contasExt})`;
    await prisma.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ${`%${f.prefixo}%`}`;
    await prisma.$executeRaw`DELETE FROM automation_run_steps WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`UPDATE automation_flows SET current_version_id = NULL WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
    await prisma.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM tasks WHERE organization_id LIKE ${pre}`;
    await prisma.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
    await prisma.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE channel_account_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM governance_events WHERE organization_id LIKE ${pre}`;
    await desdeDaChave(null);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
      await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${pre}`;
      await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
    });
    await f.limpar();
    await prisma.$disconnect();
  });

  async function criarConta(c: { id: string; organizationId: string }, o: { scope?: "CLIENT" | "MASTER"; cloud?: string } = {}) {
    const ext = `76${Date.now()}${++seq}`;
    contasExt.push(ext);
    const id = `${f.prefixo}-dd-${seq}`;
    const scope = o.scope ?? "CLIENT";
    await prisma.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${id}, 'whatsapp', ${ext}, ${scope === "CLIENT" ? c.id : null}, ${c.organizationId}, ${scope},
        ${o.cloud ? "whatsapp_cloud" : "nenhum"}, ${o.cloud ? "whatsapp" : "evogo"})`;
    if (o.cloud) await prisma.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, updated_at) VALUES (${`${id}-w`}, ${id}, ${o.cloud}, now())`;
    if (scope === "CLIENT") await f.chip(c as any, { status: "CONNECTED", organizationId: c.organizationId, channelAccountId: id });
    return { id, ext };
  }

  async function item(conta: { id: string; ext: string }, fone: string, o: {
    optout?: boolean; kind?: string; state?: string; em?: Date; lastError?: string | null; scope?: string; legacy?: boolean; c?: { id: string; organizationId: string } | null;
  } = {}): Promise<string> {
    const em = o.em ?? new Date();
    const c = o.c === undefined ? cli : o.c;
    const chave = o.legacy ? `legacy:${Date.now()}${++seq}` : `message:DD${Date.now()}${++seq}`;
    const [r] = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at, updated_at, last_error)
      VALUES ('whatsapp', ${conta.id}, ${conta.ext}, ${fone}, ${c?.id ?? null}, ${org.id}, ${o.scope ?? "CLIENT"}, ${o.kind ?? "message"},
        ${chave}, ${o.state ?? "recebido"}, ${em}, ${o.optout ?? true}, ${em}, ${em}, ${o.lastError ?? null}) RETURNING id`;
    return r.id.toString();
  }

  async function fila(c: { id: string }, conta: string, fone: string, source: string, status = "PENDING", kind = "CONTACT"): Promise<string> {
    const id = `${f.prefixo}-q-${++seq}`;
    await prisma.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, status,
        next_attempt_at, expires_at, created_at, channel_account_id)
      VALUES (${id}, ${c.id}, 'x', ${source}, ${`src-${seq}`}, ${fone}, ${kind}, 'oi', ${status}, now(), now() + interval '6 hours', now(), ${conta})`;
    return id;
  }
  const statusDe = async (id: string) => (await prisma.$queryRaw<Array<{ status: string; status_reason: string | null }>>`
    SELECT status, status_reason FROM whatsapp_outbox WHERE id = ${id}`)[0];
  const supressoes = async (fone: string, escopo: "client" | "organization" = "client", c = cli) => {
    const { contactHash } = await import("../channels/suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    const h = contactHash("whatsapp", contactKey(`+${fone}`)!);
    return escopo === "client"
      ? prisma.$queryRaw<Array<{ origin: string; source_item_id: bigint | null; revoked_at: Date | null }>>`
          SELECT origin, source_item_id, revoked_at FROM contact_suppressions WHERE scope = 'client' AND client_id = ${c.id} AND contact_hash = ${h} ORDER BY created_at`
      : prisma.$queryRaw<Array<{ origin: string; source_item_id: bigint | null; revoked_at: Date | null }>>`
          SELECT origin, source_item_id, revoked_at FROM contact_suppressions WHERE scope = 'organization' AND organization_id = ${org.id} AND contact_hash = ${h} ORDER BY created_at`;
  };
  const revogar = async (fone: string) => {
    const { contactHash } = await import("../channels/suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    await prisma.$executeRaw`UPDATE contact_suppressions SET revoked_at = now(), revoked_by_user_id = 'self', revoked_reason = 'teste'
      WHERE client_id = ${cli.id} AND contact_hash = ${contactHash("whatsapp", contactKey(`+${fone}`)!)} AND revoked_at IS NULL`;
  };
  const itemDe = async (id: string) => (await prisma.$queryRaw<Array<{ state: string; last_error: string | null }>>`
    SELECT state, last_error FROM inbound_items WHERE id = ${BigInt(id)}`)[0];
  const filaDoContato = (fone: string) => prisma.$queryRaw<Array<{ source_type: string; source_id: string }>>`
    SELECT source_type, source_id FROM whatsapp_outbox WHERE client_id = ${cli.id} AND recipient = ${fone} AND source_type LIKE 'OPTOUT_%' ORDER BY created_at`;

  test("motivo da fila é o mesmo do portão", async () => {
    const { MOTIVO_FILA_DESCADASTRO } = await import("./descadastroFila.js");
    const { notSentText, NOT_SENT_WHY } = await import("./sendGate.js");
    assert.equal(MOTIVO_FILA_DESCADASTRO, notSentText(NOT_SENT_WHY.OPT_OUT));
  });

  test("SAIR com mais de 6 h: sem a chave nova fecha pedido_antigo marcado; com ela descadastra direto, confirma na janela e cancela a fila", async () => {
    const conta = await criarConta(cli);
    const { processarItemWhatsapp, processarEntrada } = await import("./entradaMensagem.js");
    const { isOptedOut } = await import("./sendGate.js");
    const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");

    // chave nova desligada: igual ao main, só que a marca vai para o item (contador)
    ligar(false);
    const velho = "5511955550001";
    const i1 = await item(conta, velho, { em: new Date(Date.now() - 7 * H) });
    const r1 = await processarEntrada({ id: i1 }, prisma);
    assert.equal(r1.descadastro?.acao, "pedido_antigo");
    assert.equal(r1.marca, "optout:pedido_antigo");
    assert.equal(await isOptedOut(cli.id, `+${velho}`), false);
    assert.equal((await filaDoContato(velho)).length, 0);

    // chave ligada: pelo ciclo; massa e automação canceladas, resposta da caixa fica
    ligar(true);
    const fone = "5511955550002";
    const massa = await fila(cli, conta.id, fone, "LAUNCH_MESSAGE");
    const crm = await fila(cli, conta.id, "11955550002", "CRM_BROADCAST", "RETRY");
    const chat = await fila(cli, conta.id, fone, "CHAT");
    const i2 = await item(conta, fone, { em: new Date(Date.now() - 7 * H) });
    const out = await runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
    assert.ok(out.feitos >= 1);
    assert.deepEqual(await itemDe(i2), { state: "feito", last_error: "optout:atrasado" });
    assert.equal(await isOptedOut(cli.id, `+${fone}`), true);
    const s = await supressoes(fone);
    assert.equal(s.length, 1);
    assert.equal(s[0].origin, "mensagem");
    assert.equal(String(s[0].source_item_id), i2);
    assert.deepEqual((await filaDoContato(fone)).map((x) => [x.source_type, x.source_id]), [["OPTOUT_DONE", `item:${i2}`]], "confirmação na janela de 24 h");
    assert.equal((await statusDe(massa)).status, "SKIPPED");
    assert.equal((await statusDe(crm)).status, "SKIPPED", "outra grafia do telefone (sem 55)");
    assert.equal((await statusDe(chat)).status, "PENDING", "resposta da caixa fica para o portão");

    // reprocesso do mesmo item: já descadastrado, nada duplica
    await prisma.$executeRaw`UPDATE inbound_items SET state = 'recebido', attempts = 0 WHERE id = ${BigInt(i2)}`;
    const r3 = await processarEntrada({ id: i2 }, prisma);
    assert.equal(r3.descadastro?.acao, "ja_descadastrado");
    assert.equal((await supressoes(fone)).length, 1);
    assert.equal((await filaDoContato(fone)).length, 1);
  });

  test("SAIR velho com descadastro revogado depois dele (ENTRAR ou dono): não descadastra de novo", async () => {
    ligar();
    const conta = await criarConta(cli);
    const fone = "5511955550003";
    const { processarEntrada } = await import("./entradaMensagem.js");
    const i1 = await item(conta, fone, { em: new Date(Date.now() - 8 * H) });
    const { recordSuppression } = await import("../channels/suppressions.js");
    await recordSuppression(prisma, { channel: "whatsapp", scope: "client", clientId: cli.id, organizationId: org.id, contactKey: `+${fone}`.slice(1), origin: "mensagem", sourceItemId: null });
    await revogar(fone);
    const r = await processarEntrada({ id: i1 }, prisma);
    assert.equal(r.descadastro?.acao, "pedido_resolvido");
    assert.equal((await supressoes(fone)).filter((x) => !x.revoked_at).length, 0);
  });

  test("varredor: SAIR sem SIM em 24 h descadastra uma vez; SIM, revogação, prazo e marcas são respeitados", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { varrerPedidosSemResposta } = await import("./descadastroDireto.js");
    const { isOptedOut } = await import("./sendGate.js");
    const { recordSuppression } = await import("../channels/suppressions.js");
    const agora = new Date();
    const ha = (h: number) => new Date(agora.getTime() - h * H);

    // (a) perguntou e não teve resposta
    const a = "5511955550010";
    const ia = await item(conta, a, { state: "feito", em: ha(25) });
    await fila(cli, conta.id, a, "OPTOUT_ASK", "SENT");
    const massaA = await fila(cli, conta.id, a, "AUTOMATION");
    // (b) respondeu SIM: supressão posterior ao SAIR
    const b = "5511955550011";
    const ib = await item(conta, b, { state: "feito", em: ha(26) });
    await recordSuppression(prisma, { channel: "whatsapp", scope: "client", clientId: cli.id, organizationId: org.id, contactKey: b, origin: "mensagem", sourceItemId: null });
    // (c) ainda no prazo do SIM
    const c = "5511955550012";
    const ic = await item(conta, c, { state: "feito", em: ha(23) });
    // (d) pedido_antigo de antes da chave e adiado:optout que passou de 24 h: não se perdem
    const d = "5511955550013";
    const id = await item(conta, d, { state: "feito", em: ha(30), lastError: "optout:pedido_antigo" });
    const e = "5511955550014";
    const ie = await item(conta, e, { state: "ignorado", em: ha(40), lastError: "adiado:optout" });
    // (f) item que falhou de vez e (g) SAIR do caminho antigo
    const g = "5511955550015";
    const ig = await item(conta, g, { state: "falhou", em: ha(30), lastError: "passou de 24 h" });
    const h = "5511955550016";
    const ih = await item(conta, h, { state: "feito", em: ha(27), legacy: true });
    // (i) revogado (ENTRAR ou dono) depois do SAIR: não volta a descadastrar
    const i = "5511955550017";
    const ii = await item(conta, i, { state: "feito", em: ha(30) });
    await recordSuppression(prisma, { channel: "whatsapp", scope: "client", clientId: cli.id, organizationId: org.id, contactKey: i, origin: "mensagem", sourceItemId: null });
    await revogar(i);
    // (j) mensagem comum velha: não é SAIR
    const j = "5511955550018";
    const ij = await item(conta, j, { state: "feito", em: ha(30), optout: false });

    const v1 = await varrerPedidosSemResposta(prisma, agora, 1000);
    assert.ok(v1.descadastrados >= 5, JSON.stringify(v1));
    for (const [fone, it] of [[a, ia], [d, id], [e, ie], [g, ig], [h, ih]] as const) {
      assert.equal(await isOptedOut(cli.id, `+${fone}`), true, fone);
      const s = await supressoes(fone);
      assert.equal(s.length, 1, fone);
      assert.equal(String(s[0].source_item_id), it, fone);
      assert.deepEqual(await itemDe(it), { state: "feito", last_error: "optout:sem_resposta" }, fone);
    }
    assert.equal((await statusDe(massaA)).status, "SKIPPED");
    assert.deepEqual(await itemDe(ib), { state: "feito", last_error: "optout:resolvido" });
    assert.equal((await supressoes(b)).length, 1, "o SIM já tinha gravado");
    assert.deepEqual(await itemDe(ii), { state: "feito", last_error: "optout:resolvido" });
    assert.equal(await isOptedOut(cli.id, `+${i}`), false, "revogação depois do SAIR vale");
    assert.deepEqual(await itemDe(ic), { state: "feito", last_error: null }, "ainda dá para responder SIM");
    assert.equal(await isOptedOut(cli.id, `+${c}`), false);
    assert.deepEqual(await itemDe(ij), { state: "feito", last_error: null });
    assert.equal(await isOptedOut(cli.id, `+${j}`), false);
    assert.equal((await filaDoContato(a)).filter((x) => x.source_type === "OPTOUT_DONE").length, 0, "fora da janela, nada sai");

    // idempotente: a segunda passada não acha mais nada destes itens
    const v2 = await varrerPedidosSemResposta(prisma, agora, 1000);
    const nossos = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM contact_suppressions WHERE client_id = ${cli.id}`;
    assert.equal(v2.descadastrados, 0);
    assert.equal(Number(nossos[0].n), 7, "5 do varredor + SIM + revogada");
  });

  test("varredor no ciclo: só com as duas chaves e no máximo a cada 5 min", async () => {
    const conta = await criarConta(cli);
    const { processarItemWhatsapp } = await import("./entradaMensagem.js");
    const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
    const { isOptedOut } = await import("./sendGate.js");
    const { zerarRelogioVarreduraParaTeste } = await import("./descadastroDireto.js");
    const fone = "5511955550020";
    await item(conta, fone, { state: "feito", em: new Date(Date.now() - 25 * H) });
    const handlers = new Map([["whatsapp" as const, processarItemWhatsapp]]);

    ligar(false);
    await runInboundCycleOnce({ handlers });
    assert.equal(await isOptedOut(cli.id, `+${fone}`), false, "chave nova desligada: igual ao main");

    ligar(true);
    const t = new Date();
    await runInboundCycleOnce({ handlers, now: t });
    assert.equal(await isOptedOut(cli.id, `+${fone}`), true);

    const f2 = "5511955550021";
    await item(conta, f2, { state: "feito", em: new Date(Date.now() - 25 * H) });
    await runInboundCycleOnce({ handlers, now: new Date(t.getTime() + 60_000) });
    assert.equal(await isOptedOut(cli.id, `+${f2}`), false, "1 min depois não varre de novo");
    await runInboundCycleOnce({ handlers, now: new Date(t.getTime() + 6 * 60_000) });
    assert.equal(await isOptedOut(cli.id, `+${f2}`), true);
    zerarRelogioVarreduraParaTeste();
  });

  test("SIM confirmado cancela a fila e as execuções do motor do contato (chave nova ligada)", async () => {
    ligar();
    const conta = await criarConta(cli);
    const fone = "5511955550030";
    const { processarEntrada } = await import("./entradaMensagem.js");
    // motor: fluxo, versão, contato e uma execução aberta com passo aguardando e linha na fila
    const flow = `${f.prefixo}-fl-${++seq}`;
    await prisma.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
      VALUES (${flow}, ${cli.id}, ${org.id}, ${conta.id}, 'fluxo', 'no_ar')`;
    await prisma.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
      VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${org.id}, 1, 1, '{"nos":[]}'::jsonb, 'h1', now())`;
    const ct = `${f.prefixo}-ct-${++seq}`;
    await prisma.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
      VALUES (${ct}, ${conta.id}, ${cli.id}, ${org.id}, 'whatsapp', ${fone}, now())`;
    const run = `${f.prefixo}-run-${++seq}`;
    await prisma.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, updated_at)
      VALUES (${run}, ${cli.id}, ${org.id}, ${flow}, ${`${flow}-v1`}, ${conta.id}, ${ct}, 'aguardando', now())`;
    const chave = `${f.prefixo}-k-${++seq}`;
    await prisma.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, updated_at)
      VALUES (${run}, ${cli.id}, ${org.id}, 'n1', 1, ${chave}, 'aguardando', now())`;
    const auto = `${f.prefixo}-q-${++seq}`;
    await prisma.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, status, next_attempt_at, expires_at, created_at, channel_account_id)
      VALUES (${auto}, ${cli.id}, 'x', 'AUTOMATION', ${chave}, ${fone}, 'CONTACT', 'oi', 'PENDING', now(), now() + interval '6 hours', now(), ${conta.id})`;
    const enviando = await fila(cli, conta.id, fone, "LAUNCH_MESSAGE", "SENDING");
    const util = await fila(cli, conta.id, fone, "UTILITY_TEMPLATE");
    const aviso = await fila(cli, conta.id, fone, "LEAD_NOTIFY", "PENDING", "TEAM");
    const outroCli = { id: (await f.cliente(org)).id, organizationId: org.id };
    const outra = await fila(outroCli, conta.id, fone, "LAUNCH_MESSAGE");

    const sair = await item(conta, fone, { em: new Date(Date.now() - 60_000) });
    assert.equal((await processarEntrada({ id: sair }, prisma)).descadastro?.acao, "perguntou");
    assert.equal((await statusDe(auto)).status, "PENDING", "pergunta não cancela nada");
    const sim = await item(conta, fone, { optout: false, kind: "message_sim" });
    const r = await processarEntrada({ id: sim }, prisma);
    assert.equal(r.descadastro?.acao, "descadastrou");

    assert.deepEqual(await statusDe(auto), { status: "SKIPPED", status_reason: "não enviado: contato pediu para não receber (opt-out)" });
    const [rr] = await prisma.$queryRaw<Array<{ status: string; reason: string }>>`SELECT status, reason FROM automation_runs WHERE id = ${run}`;
    assert.deepEqual(rr, { status: "cancelada", reason: "descadastro" });
    const [st] = await prisma.$queryRaw<Array<{ state: string }>>`SELECT state FROM automation_run_steps WHERE idempotency_key = ${chave}`;
    assert.equal(st.state, "cancelado");
    assert.equal((await statusDe(enviando)).status, "SENDING", "linha já no provedor não é desfeita (D22)");
    assert.equal((await statusDe(util)).status, "PENDING", "utilidade fica");
    assert.equal((await statusDe(aviso)).status, "PENDING", "aviso de lead fica");
    assert.equal((await statusDe(outra)).status, "PENDING", "outro cliente não é tocado");

    // chave nova desligada: SIM descadastra como no main, sem cancelar
    ligar(false);
    const f2 = "5511955550031";
    const massa2 = await fila(cli, conta.id, f2, "LAUNCH_MESSAGE");
    await item(conta, f2, { em: new Date(Date.now() - 60_000), state: "feito" });
    const sim2 = await item(conta, f2, { optout: false, kind: "message_sim" });
    assert.equal((await processarEntrada({ id: sim2 }, prisma)).descadastro?.acao, "descadastrou");
    assert.equal((await statusDe(massa2)).status, "PENDING");
  });

  test("botão Parar promoções da Meta: o webhook grava o item só com a chave; a entrada descadastra direto sem mensagem", async () => {
    ligar();
    process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
    const waba = `${f.prefixo}-waba-${++seq}`;
    const conta = await criarConta(cli, { cloud: waba });
    const fone = "5511955550040";
    const massa = await fila(cli, conta.id, fone, "CRM_BROADCAST");
    const { splitWhatsAppBody, whatsappCloudDeps } = await import("../channels/whatsappCloud.webhook.js");
    const corpo = (wamid: string) => ({ object: "whatsapp_business_account", entry: [{ id: waba, changes: [{ field: "messages", value: {
      metadata: { phone_number_id: conta.ext },
      messages: [{ id: wamid, from: fone, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { payload: "Parar promoções", text: "Parar promoções" } }],
      statuses: [{ id: `${wamid}.st`, recipient_id: fone, status: "failed", timestamp: String(Math.floor(Date.now() / 1000)), errors: [{ code: 131050, title: "x" }] }],
    } }] }] });
    const salvar = async (b: ReturnType<typeof corpo>, optoutMeta: boolean) => {
      const { items, invalidos } = splitWhatsAppBody(b, { optoutMeta });
      return whatsappCloudDeps().save(b, 100, items, invalidos);
    };
    const meta = () => prisma.$queryRaw<Array<{ id: bigint; dedupe_key: string; optout_candidate: boolean; state: string }>>`
      SELECT id, dedupe_key, optout_candidate, state FROM inbound_items WHERE external_account_id = ${conta.ext} AND kind = 'optout_meta' ORDER BY id`;

    assert.equal(await salvar(corpo(`wamid.A${seq}`), false), 2, "sem a chave: só mensagem e status");
    assert.equal((await meta()).length, 0);
    const wamid = `wamid.B${seq}`;
    assert.equal(await salvar(corpo(wamid), true), 4);
    const itens = await meta();
    assert.deepEqual(itens.map((x) => [x.dedupe_key, x.optout_candidate, x.state]), [
      [`optout_meta:botao:${wamid}`, true, "recebido"], [`optout_meta:131050:${wamid}.st`, true, "recebido"],
    ]);

    const { processarEntrada, processarItemWhatsapp } = await import("./entradaMensagem.js");
    const r1 = await processarEntrada({ id: itens[0].id.toString() }, prisma);
    assert.equal(r1.resultado, "feito");
    assert.deepEqual(r1.optoutMeta, { acao: "descadastrou", gravou: true, fila: 1 });
    assert.equal(r1.marca, "optout:botao_meta");
    const s = await supressoes(fone);
    assert.deepEqual(s.map((x) => [x.origin, String(x.source_item_id)]), [["botao", itens[0].id.toString()]]);
    assert.equal((await statusDe(massa)).status, "SKIPPED");
    assert.equal((await filaDoContato(fone)).length, 0, "nada é mandado: a Meta confirma");
    const r2 = await processarItemWhatsapp({ id: itens[1].id.toString() } as any);
    assert.deepEqual(r2, { feito: "optout:botao_meta" });
    assert.equal((await supressoes(fone)).length, 1, "131050 do mesmo contato não duplica");

    // ENTRAR não revoga a supressão do botão (só a de mensagem)
    const ent = await item(conta, fone, { optout: false, kind: "message_entrar" });
    const re = await processarEntrada({ id: ent }, prisma);
    assert.notEqual(re.descadastro?.acao, "reativou");

    // chave nova desligada depois de gravado: o item espera (adiado:optout), não se perde
    ligar(false);
    const it3 = await item(conta, "5511955550041", { kind: "optout_meta" });
    const r3 = await processarEntrada({ id: it3 }, prisma);
    assert.equal(r3.motivo, "adiado:optout");
  });

  test("user_preferences stop da Meta vira item; resume e outra categoria não", async () => {
    const { splitWhatsAppBody } = await import("../channels/whatsappCloud.webhook.js");
    const b = { object: "whatsapp_business_account", entry: [{ id: "waba1", changes: [{ field: "user_preferences", value: {
      metadata: { phone_number_id: "pn1" },
      user_preferences: [
        { wa_id: "5511955550050", category: "marketing_messages", value: "stop", timestamp: 1765000000 },
        { wa_id: "5511955550051", category: "marketing_messages", value: "resume", timestamp: 1765000000 },
        { wa_id: "5511955550052", category: "outra", value: "stop", timestamp: 1765000000 },
      ],
    } }] }] };
    const it = splitWhatsAppBody(b, { optoutMeta: true }).items;
    assert.equal(it.length, 1);
    assert.equal(it[0].kind, "optout_meta");
    assert.equal(it[0].sender, "5511955550050");
    assert.match(it[0].key, /^optout_meta:pref:[0-9a-f]{32}$/);
    assert.equal(it[0].optout, true);
    assert.equal(splitWhatsAppBody(b).items.length, 0);
  });

  test("mestre (V3.17/D28): botão da Meta e SAIR gravam no escopo da organização e cancelam a fila de todos os clientes", async () => {
    ligar();
    const mestre = await criarConta(cli, { scope: "MASTER" });
    const cliB = { id: (await f.cliente(org)).id, organizationId: org.id };
    const contaA = await criarConta(cli);
    const fone = "5511955550060";
    const qa = await fila(cli, contaA.id, fone, "LAUNCH_MESSAGE");
    const qb = await fila(cliB, contaA.id, fone, "CRM_BROADCAST");
    const { processarEntrada } = await import("./entradaMensagem.js");

    // FIX-cloud-sair: sem WHATSAPP_MASTER_REPLIES_ENABLED o botão no mestre também descadastra a organização
    // (antes ficava ignorado "mestre" e o pedido se perdia)
    const i1 = await item(mestre, fone, { kind: "optout_meta", scope: "MASTER", c: null });
    const r = await processarEntrada({ id: i1 }, prisma);
    assert.equal(r.optoutMeta?.acao, "descadastrou");
    assert.deepEqual((await supressoes(fone, "organization")).map((x) => x.origin), ["botao"]);
    assert.equal((await statusDe(qa)).status, "SKIPPED");
    assert.equal((await statusDe(qb)).status, "SKIPPED");

    process.env.WHATSAPP_MASTER_REPLIES_ENABLED = "1";
    const i2 = await item(mestre, fone, { kind: "optout_meta", scope: "MASTER", c: null });
    assert.equal((await processarEntrada({ id: i2 }, prisma)).optoutMeta?.acao, "ja_descadastrado");
    assert.equal((await supressoes(fone, "organization")).length, 1);

    // SAIR por texto no mestre: mesma organização, cancela a fila (chave nova)
    const f2 = "5511955550061";
    const qc = await fila(cliB, contaA.id, f2, "LAUNCH_MESSAGE");
    const { handleMasterInboundReply } = await import("../channels/masterReplies.js");
    const ev = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_events (channel, meta_app_key, body) VALUES ('whatsapp', 'whatsapp_cloud',
        ${JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: "wamid.M1", type: "text", text: { body: "SAIR" } }] } }] }] })}::jsonb) RETURNING id`;
    const out = await handleMasterInboundReply(prisma, {
      id: 1n, organizationId: org.id, externalAccountId: mestre.ext, senderExternalId: f2, dedupeKey: "message:wamid.M1", optoutCandidate: false, eventId: ev[0].id,
    }, { ensure: async () => undefined });
    await prisma.$executeRaw`DELETE FROM inbound_events WHERE id = ${ev[0].id}`;
    assert.equal(out.optout, true);
    assert.equal((await supressoes(f2, "organization")).length, 1);
    assert.equal((await statusDe(qc)).status, "SKIPPED");
  });

  test("varredor: ENTRAR depois do SAIR é desistência e não descadastra; ENTRAR antes do SAIR não conta", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { varrerPedidosSemResposta } = await import("./descadastroDireto.js");
    const { isOptedOut } = await import("./sendGate.js");
    const agora = new Date();
    const a = "5511955550080";
    const ia = await item(conta, a, { state: "feito", em: new Date(agora.getTime() - 25 * H) });
    await item(conta, a, { state: "feito", optout: false, kind: "message_entrar", em: new Date(agora.getTime() - 20 * H) });
    const b = "5511955550081";
    await item(conta, b, { state: "feito", optout: false, kind: "message_entrar", em: new Date(agora.getTime() - 30 * H) });
    const ib = await item(conta, b, { state: "feito", em: new Date(agora.getTime() - 25 * H) });
    const v = await varrerPedidosSemResposta(prisma, agora, 1000);
    assert.equal(v.desistiram, 1);
    assert.deepEqual(await itemDe(ia), { state: "feito", last_error: "optout:desistiu" });
    assert.equal(await isOptedOut(cli.id, `+${a}`), false, "desistiu: segue recebendo");
    assert.equal((await supressoes(a)).length, 0);
    assert.deepEqual(await itemDe(ib), { state: "feito", last_error: "optout:sem_resposta" });
    assert.equal(await isOptedOut(cli.id, `+${b}`), true);
  });

  test("varredor: item que falha não trava o seguinte; depois de 5 falhas sai do varredor e vai para o contador", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { varrerPedidosSemResposta, FALHAS_MAX } = await import("./descadastroDireto.js");
    const { contarEntrada } = await import("./entradaRetencao.js");
    const { isOptedOut } = await import("./sendGate.js");
    const agora = new Date();
    const ruim = "5511955550090";
    const bom = "5511955550091";
    const ir = await item(conta, ruim, { state: "feito", em: new Date(agora.getTime() - 26 * H) });
    const ib = await item(conta, bom, { state: "feito", em: new Date(agora.getTime() - 25 * H) });
    // banco que derruba a 1ª transação de cada passada (sempre o item ruim: ele vem primeiro, depois só ele sobra)
    const sabotado = () => {
      let n = 0;
      return new Proxy(prisma, {
        get(t, k) {
          if (k === "$transaction") return (fn: never) => (n++ === 0 ? Promise.reject(new Error("falha forçada")) : t.$transaction(fn));
          const v = Reflect.get(t, k);
          return typeof v === "function" ? v.bind(t) : v;
        },
      }) as typeof prisma;
    };
    const v1 = await varrerPedidosSemResposta(sabotado(), agora, 1000);
    assert.equal(v1.falhas, 1);
    assert.ok(v1.descadastrados >= 1);
    assert.equal(await isOptedOut(cli.id, `+${bom}`), true, "o item bom passou mesmo com o ruim antes");
    assert.deepEqual(await itemDe(ir), { state: "falhou", last_error: "optout:falha_1" });
    assert.deepEqual(await itemDe(ib), { state: "feito", last_error: "optout:sem_resposta" });
    for (let i = 2; i <= FALHAS_MAX; i++) await varrerPedidosSemResposta(sabotado(), agora, 1000);
    assert.deepEqual(await itemDe(ir), { state: "falhou", last_error: "optout:falha_final" });
    const v6 = await varrerPedidosSemResposta(prisma, agora, 1000);
    assert.equal(v6.vistos, 0, "falha final não volta");
    assert.equal(await isOptedOut(cli.id, `+${ruim}`), false);
    const c = await contarEntrada(prisma, { organizationId: org.id, desde: new Date(agora.getTime() - H), ate: new Date(Date.now() + H) });
    assert.equal(c.descadastros.falha_final, 1);
  });

  test("virada da chave: o varredor só pega SAIR recebido depois da primeira passada com a chave ligada", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { varrerPedidosSemResposta, varredorDesde } = await import("./descadastroDireto.js");
    const { isOptedOut } = await import("./sendGate.js");
    const agora = new Date();
    const velho = "5511955550095";
    const novo = "5511955550096";
    await item(conta, velho, { state: "feito", em: new Date(agora.getTime() - 30 * H) });
    await item(conta, novo, { state: "feito", em: new Date(agora.getTime() - 25 * H) });

    // primeira passada sem marca: grava "agora" e não pega nada antigo
    await desdeDaChave(null);
    await varrerPedidosSemResposta(prisma, agora, 1000);
    assert.equal((await varredorDesde(prisma, new Date(agora.getTime() + 9 * H))).getTime(), agora.getTime(), "gravado uma vez, depois só lido");
    assert.equal(await isOptedOut(cli.id, `+${velho}`), false);
    assert.equal(await isOptedOut(cli.id, `+${novo}`), false);

    // chave ligada há 26 h: só o SAIR de depois
    await desdeDaChave(new Date(agora.getTime() - 26 * H));
    await varrerPedidosSemResposta(prisma, agora, 1000);
    assert.equal(await isOptedOut(cli.id, `+${velho}`), false, "SAIR de antes da chave não é descadastrado de uma vez");
    assert.equal(await isOptedOut(cli.id, `+${novo}`), true);
  });

  test("contador da entrada: descadastros pela hora do desfecho", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { contarEntrada } = await import("./entradaRetencao.js");
    const agora = new Date();
    for (const [m, fone] of [["optout:pedido_antigo", "5511955550070"], ["optout:atrasado", "5511955550071"], ["optout:sem_resposta", "5511955550072"], ["optout:sem_resposta", "5511955550073"], ["optout:botao_meta", "5511955550074"], ["optout:resolvido", "5511955550075"]] as const) {
      const id = await item(conta, fone, { state: "feito", em: new Date(agora.getTime() - 30 * H), lastError: m });
      await prisma.$executeRaw`UPDATE inbound_items SET updated_at = ${new Date(agora.getTime() - H)} WHERE id = ${BigInt(id)}`;
    }
    const c = await contarEntrada(prisma, { organizationId: org.id, desde: new Date(agora.getTime() - 24 * H), ate: agora });
    assert.deepEqual(c.descadastros, { pedido_antigo: 1, atrasado: 1, sem_resposta: 2, botao_meta: 1, desistiu: 0, falha_final: 0, direto: 0, mestre_direto: 0 });
    assert.equal(c.entraram, 0, "os itens entraram antes da janela");
  });
});
