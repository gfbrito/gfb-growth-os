/**
 * 1.10b-1 com banco:
 * - entrada 1.9: SAIR pergunta (fila OPTOUT_ASK) e não descadastra; SIM em 24 h descadastra e confirma
 *   (OPTOUT_DONE); SIM sem pedido e pedido vencido viram mensagem comum; ENTRAR reativa só destinatário
 *   de aviso; isolamento por cliente e organização (D27/D70);
 * - POST /api/whatsapp/suppressions/revoke (com orgScope, OWNER/ADMIN, governance_events e idempotência).
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const KEYS = [
  "WHATSAPP_SUPPRESSION_REVOKE_ENABLED",
  "WHATSAPP_SUPPRESSIONS_ENABLED",
  "WHATSAPP_INBOUND_CYCLE_ENABLED",
  "APP_ENCRYPTION_KEY",
  "WHATSAPP_OPTOUT_DIRECT_ENABLED",
] as const;
const orig = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

describe("1.10b-1 com banco: optout na entrada 1.9 e revogação com governance_events", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  const f = novaFabrica();
  let prisma: typeof import("../../services/db.js").prisma;
  let server: http.Server;
  let base = "";
  const contasExt: string[] = [];
  let seq = 0;

  let orgA: { id: string };
  let orgB: { id: string };
  let cliA1: { id: string; organizationId: string };
  let cliA2: { id: string; organizationId: string };
  let cliB: { id: string; organizationId: string };
  let tokOwnerA = "";
  let tokAdminA = "";
  let tokGestorA = "";
  let tokClientA = "";
  let tokCollabA = "";
  let tokOwnerB = "";
  let ownerAId = "";
  let adminAId = "";

  const restoreEnv = () => {
    for (const k of KEYS) {
      if (orig[k] === undefined) delete process.env[k];
      else process.env[k] = orig[k];
    }
  };

  afterEach(restoreEnv);

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    ({ prisma } = await import("../../services/db.js"));
    const { buildApp } = await import("../../app.js");
    const { env } = await import("../../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;
    const sign = (id: string) => jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });

    orgA = await f.organizacao();
    orgB = await f.organizacao();
    cliA1 = { id: (await f.cliente(orgA)).id, organizationId: orgA.id };
    cliA2 = { id: (await f.cliente(orgA)).id, organizationId: orgA.id };
    cliB = { id: (await f.cliente(orgB)).id, organizationId: orgB.id };

    const ownerA = await f.usuario({ role: "OWNER", organizationId: orgA.id, clientIds: [] });
    const adminA = await f.usuario({ role: "ADMIN", organizationId: orgA.id, clientIds: [] });
    const gestorA = await f.usuario({ role: "GESTOR", organizationId: orgA.id, clientIds: [cliA1.id], modules: ["whatsapp"] });
    const clientA = await f.usuario({ role: "CLIENT", organizationId: orgA.id, clientIds: [cliA1.id], modules: ["whatsapp"] });
    const collabA = await f.usuario({ role: "COLLABORATOR", organizationId: orgA.id, clientIds: [cliA1.id], modules: ["whatsapp"] });
    const ownerB = await f.usuario({ role: "OWNER", organizationId: orgB.id, clientIds: [] });
    ownerAId = ownerA.id;
    adminAId = adminA.id;
    tokOwnerA = sign(ownerA.id);
    tokAdminA = sign(adminA.id);
    tokGestorA = sign(gestorA.id);
    tokClientA = sign(clientA.id);
    tokCollabA = sign(collabA.id);
    tokOwnerB = sign(ownerB.id);

    server = http.createServer(buildApp());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    restoreEnv();
    if (server) {
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    }
    if (!prisma) return;
    const pre = `${f.prefixo}%`;
    if (contasExt.length) await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contasExt})`;
    await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
    await prisma.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${pre}`;
    await prisma.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
      await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${pre}`;
      await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
    });
    await f.limpar();
    await prisma.$disconnect();
  });

  async function criarConta(cli: { id: string; organizationId: string }) {
    const ext = `88${Date.now()}${++seq}`;
    contasExt.push(ext);
    const id = `${f.prefixo}-ca-${seq}`;
    await prisma.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${id}, 'whatsapp', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'nenhum', 'evogo')`;
    await f.chip(cli as any, { status: "CONNECTED", organizationId: cli.organizationId, channelAccountId: id });
    return { id, ext, cli };
  }

  async function criarItem(
    conta: { id: string; ext: string; cli: { id: string; organizationId: string } },
    x: { sender?: string | null; pid?: string; optout?: boolean; scope?: string; clientId?: string | null; kind?: string; em?: Date } = {},
  ): Promise<string> {
    const pid = x.pid ?? `OPT${Date.now()}${++seq}`;
    const em = x.em ?? new Date();
    const [r] = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at)
      VALUES ('whatsapp', ${conta.id}, ${conta.ext}, ${x.sender === undefined ? "5511988881111" : x.sender},
        ${x.clientId === undefined ? conta.cli.id : x.clientId}, ${conta.cli.organizationId}, ${x.scope ?? "CLIENT"},
        ${x.kind ?? "message"}, ${`message:${pid}`}, 'recebido', ${em}, ${x.optout ?? false}, ${em})
      RETURNING id`;
    return r.id.toString();
  }

  async function callRevoke(token: string, body: unknown) {
    const r = await fetch(`${base}/api/whatsapp/suppressions/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = {};
    try {
      json = JSON.parse(text);
    } catch {
      // mantém vazio
    }
    return { status: r.status, json, text };
  }

  const ligarTudo = () => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  };
  const filaDo = (clientId: string, fone: string) => prisma.$queryRaw<Array<{ source_type: string; text: string; status: string; channel_account_id: string | null }>>`
    SELECT source_type, text, status, channel_account_id FROM whatsapp_outbox
    WHERE client_id = ${clientId} AND recipient = ${fone} ORDER BY created_at, source_type`;
  const supressoes = (clientId: string, fone: string, hash: (c: "whatsapp", k: string) => string) => prisma.$queryRaw<Array<{ id: string; source_item_id: bigint | null; revoked_at: Date | null; revoked_by_user_id: string | null }>>`
    SELECT id, source_item_id, revoked_at, revoked_by_user_id FROM contact_suppressions
    WHERE client_id = ${clientId} AND contact_hash = ${hash("whatsapp", fone)} ORDER BY created_at`;

  test("sem WHATSAPP_SUPPRESSIONS_ENABLED: SAIR fica adiado e nada é gravado", async () => {
    ligarTudo();
    delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
    delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
    const conta = await criarConta(cliA1);
    const { processarEntrada } = await import("./entradaMensagem.js");
    const id = await criarItem(conta, { sender: "5511977770000", optout: true });
    const r = await processarEntrada({ id }, prisma);
    assert.equal(r.motivo, "adiado:optout");
    const fila = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM whatsapp_outbox WHERE client_id = ${cliA1.id} AND recipient = '5511977770000'`;
    assert.equal(fila.length, 0);
  });

  test("1.9-boot: só WHATSAPP_SUPPRESSIONS_ENABLED (sem REVOKE): SAIR descadastra direto, sem pergunta e sem mensagem", async () => {
    ligarTudo();
    delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
    const conta = await criarConta(cliA1);
    const fone = "5511977779999";
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { contactHash } = await import("../channels/suppressions.js");
    const { isOptedOut } = await import("./sendGate.js");
    // SAIR sem id do provedor (chave por hash) também descadastra
    const id = await criarItem(conta, { sender: fone, optout: true });
    await prisma.$executeRaw`UPDATE inbound_items SET dedupe_key = ${`hash:${id}`} WHERE id = ${BigInt(id)}`;
    const r = await processarEntrada({ id }, prisma);
    assert.equal(r.resultado, "feito");
    assert.deepEqual(r.descadastro, { acao: "descadastrou_direto", gravou: true });
    const sup = await supressoes(cliA1.id, fone, contactHash);
    assert.equal(sup.length, 1);
    assert.equal(sup[0].source_item_id, BigInt(id));
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), true);
    assert.equal((await filaDo(cliA1.id, fone)).length, 0, "não pergunta nem confirma");
    const conv = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM chat_conversations WHERE client_id = ${cliA1.id} AND contact_key = ${fone}`;
    assert.equal(conv.length, 0, "SAIR não vira mensagem");
    // SAIR repetido e reprocesso: uma linha só
    const id2 = await criarItem(conta, { sender: fone, optout: true });
    assert.deepEqual((await processarEntrada({ id: id2 }, prisma)).descadastro, { acao: "descadastrou_direto", gravou: false });
    assert.equal((await processarEntrada({ id }, prisma)).resultado, "feito");
    assert.equal((await supressoes(cliA1.id, fone, contactHash)).length, 1);
    // Outro cliente da mesma organização não é afetado
    assert.equal(await isOptedOut(cliA2.id, `+${fone}`), false);
  });

  test("SAIR pergunta e não descadastra; SAIR repetido não pergunta de novo; SIM em 24 h descadastra e confirma", async () => {
    ligarTudo();
    const conta = await criarConta(cliA1);
    const fone = "5511977770001";
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { contactHash } = await import("../channels/suppressions.js");
    const { isOptedOut } = await import("./sendGate.js");
    const { TEXTO_PERGUNTA, TEXTO_PRONTO } = await import("./descadastroConfirmacao.js");

    const sair = await criarItem(conta, { sender: fone, optout: true });
    const r1 = await processarEntrada({ id: sair }, prisma);
    assert.equal(r1.resultado, "feito");
    assert.equal(r1.descadastro?.acao, "perguntou");
    assert.equal(r1.descadastro?.enfileirou, true);
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), false, "SAIR sozinho não descadastra");
    assert.equal((await supressoes(cliA1.id, fone, contactHash)).length, 0);

    // reprocesso do mesmo item e SAIR repetido: uma pergunta só
    await processarEntrada({ id: sair }, prisma);
    const sair2 = await criarItem(conta, { sender: fone, optout: true });
    const r2 = await processarEntrada({ id: sair2 }, prisma);
    assert.equal(r2.descadastro?.acao, "pergunta_recente");
    let fila = await filaDo(cliA1.id, fone);
    assert.deepEqual(fila.map((f) => [f.source_type, f.text, f.status, f.channel_account_id]), [["OPTOUT_ASK", TEXTO_PERGUNTA, "PENDING", conta.id]]);

    const sim = await criarItem(conta, { sender: fone, kind: "message_sim" });
    const r3 = await processarEntrada({ id: sim }, prisma);
    assert.equal(r3.resultado, "feito");
    assert.equal(r3.descadastro?.acao, "descadastrou");
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), true);
    assert.equal(await isOptedOut(cliA2.id, `+${fone}`), false, "escopo do cliente");
    const sups = await supressoes(cliA1.id, fone, contactHash);
    assert.equal(sups.length, 1);
    assert.equal(sups[0].source_item_id, BigInt(sim));
    // reprocesso do SIM não duplica supressão nem confirmação
    const r4 = await processarEntrada({ id: sim }, prisma);
    assert.equal(r4.descadastro?.acao, "descadastrou");
    assert.equal(r4.descadastro?.gravou, false);
    fila = await filaDo(cliA1.id, fone);
    assert.deepEqual(fila.map((f) => [f.source_type, f.text]), [["OPTOUT_ASK", TEXTO_PERGUNTA], ["OPTOUT_DONE", TEXTO_PRONTO]]);
    assert.equal((await supressoes(cliA1.id, fone, contactHash)).length, 1);

    // SIM de novo: pedido já resolvido, vira mensagem comum (sem nova supressão nem nova confirmação)
    const sim2 = await criarItem(conta, { sender: fone, kind: "message_sim" });
    const r5 = await processarEntrada({ id: sim2 }, prisma);
    assert.equal(r5.descadastro?.acao, "sem_pedido");
    assert.ok(r5.messageId, "entrou na conversa");
    assert.equal((await filaDo(cliA1.id, fone)).length, 2);
  });

  test("SIM sem pedido, pedido vencido (mais de 24 h) e pedido de outro cliente não descadastram", async () => {
    ligarTudo();
    const conta = await criarConta(cliA1);
    const contaB = await criarConta(cliB);
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { isOptedOut } = await import("./sendGate.js");

    const fone = "5511977770002";
    const simSolto = await criarItem(conta, { sender: fone, kind: "message_sim" });
    const r1 = await processarEntrada({ id: simSolto }, prisma);
    assert.equal(r1.descadastro?.acao, "sem_pedido");
    assert.ok(r1.messageId);

    const velho = new Date(Date.now() - 25 * 3600_000);
    await criarItem(conta, { sender: fone, optout: true, em: velho });
    const simTarde = await criarItem(conta, { sender: fone, kind: "message_sim" });
    assert.equal((await processarEntrada({ id: simTarde }, prisma)).descadastro?.acao, "sem_pedido");
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), false);

    // SAIR no cliente B, SIM no cliente A: não vale
    const fone3 = "5511977770003";
    await processarEntrada({ id: await criarItem(contaB, { sender: fone3, optout: true }) }, prisma);
    const simA = await criarItem(conta, { sender: fone3, kind: "message_sim" });
    assert.equal((await processarEntrada({ id: simA }, prisma)).descadastro?.acao, "sem_pedido");
    assert.equal(await isOptedOut(cliA1.id, `+${fone3}`), false);
    assert.equal(await isOptedOut(cliB.id, `+${fone3}`), false);

    // conta divergente: ignorado antes de qualquer descadastro
    const div = await criarItem(conta, { sender: "5511977770099", optout: true, clientId: cliB.id });
    assert.equal((await processarEntrada({ id: div }, prisma)).motivo, "conta_divergente");
  });

  test("ENTRAR: reativa só destinatário de aviso, com revoked_by self e evento; de outro contato é mensagem comum", async () => {
    ligarTudo();
    const conta = await criarConta(cliA2);
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { contactHash } = await import("../channels/suppressions.js");
    const { isOptedOut } = await import("./sendGate.js");
    const aviso = "5511977770004";
    const comum = "5511977770005";
    await prisma.$executeRaw`UPDATE clients SET lead_notify_whatsapp = ${`+${aviso}, 5511900000000`} WHERE id = ${cliA2.id}`;

    for (const fone of [aviso, comum]) {
      await processarEntrada({ id: await criarItem(conta, { sender: fone, optout: true }) }, prisma);
      await processarEntrada({ id: await criarItem(conta, { sender: fone, kind: "message_sim" }) }, prisma);
      assert.equal(await isOptedOut(cliA2.id, `+${fone}`), true);
    }

    const eComum = await criarItem(conta, { sender: comum, kind: "message_entrar" });
    const rc = await processarEntrada({ id: eComum }, prisma);
    assert.equal(rc.descadastro?.acao, "nao_destinatario");
    assert.ok(rc.messageId);
    assert.equal(await isOptedOut(cliA2.id, `+${comum}`), true);

    const eAviso = await criarItem(conta, { sender: aviso, kind: "message_entrar" });
    const ra = await processarEntrada({ id: eAviso }, prisma);
    assert.equal(ra.resultado, "feito");
    assert.equal(ra.descadastro?.acao, "reativou");
    assert.equal(await isOptedOut(cliA2.id, `+${aviso}`), false);
    const [sup] = await supressoes(cliA2.id, aviso, contactHash);
    assert.equal(sup.revoked_by_user_id, "self");
    const govs = await prisma.$queryRaw<Array<{ actor_user_id: string | null; motivo: string }>>`
      SELECT actor_user_id, motivo FROM governance_events WHERE target = ${`contact_suppression:${sup.id}`}`;
    assert.deepEqual(govs, [{ actor_user_id: null, motivo: "contato mandou ENTRAR" }]);
    // reprocesso não duplica o evento
    assert.equal((await processarEntrada({ id: eAviso }, prisma)).descadastro?.acao, "reativou");
    const [{ n }] = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM governance_events WHERE target = ${`contact_suppression:${sup.id}`}`;
    assert.equal(n, 1);
  });

  test("SIM só vale no mesmo chip do SAIR (SAIR no chip A, SIM no chip B não descadastram)", async () => {
    ligarTudo();
    const chipA = await criarConta(cliA1);
    const chipB = await criarConta(cliA1);
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { isOptedOut } = await import("./sendGate.js");
    const fone = "5511977770010";
    await processarEntrada({ id: await criarItem(chipA, { sender: fone, optout: true }) }, prisma);
    const r = await processarEntrada({ id: await criarItem(chipB, { sender: fone, kind: "message_sim" }) }, prisma);
    assert.equal(r.descadastro?.acao, "sem_pedido");
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), false);
    const r2 = await processarEntrada({ id: await criarItem(chipA, { sender: fone, kind: "message_sim" }) }, prisma);
    assert.equal(r2.descadastro?.acao, "descadastrou");
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), true);
  });

  test("ENTRAR só desfaz descadastro de origem mensagem; o manual da agência continua valendo", async () => {
    ligarTudo();
    const conta = await criarConta(cliA2);
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { recordSuppression } = await import("../channels/suppressions.js");
    const { isOptedOut } = await import("./sendGate.js");
    const fone = "5511977770011";
    await prisma.$executeRaw`UPDATE clients SET lead_notify_whatsapp = ${`+${fone}`} WHERE id = ${cliA2.id}`;
    await recordSuppression(prisma, {
      channel: "whatsapp", scope: "client", clientId: cliA2.id, organizationId: cliA2.organizationId,
      contactKey: fone, origin: "manual", sourceItemId: null,
    });
    const r = await processarEntrada({ id: await criarItem(conta, { sender: fone, kind: "message_entrar" }) }, prisma);
    assert.equal(r.descadastro?.acao, "sem_descadastro");
    assert.equal(await isOptedOut(cliA2.id, `+${fone}`), true);
  });

  test("SIM antigo reprocessado depois do ENTRAR não manda a confirmação de novo", async () => {
    ligarTudo();
    const conta = await criarConta(cliA2);
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { isOptedOut } = await import("./sendGate.js");
    const fone = "5511977770012";
    await prisma.$executeRaw`UPDATE clients SET lead_notify_whatsapp = ${`+${fone}`} WHERE id = ${cliA2.id}`;
    await processarEntrada({ id: await criarItem(conta, { sender: fone, optout: true }) }, prisma);
    const sim = await criarItem(conta, { sender: fone, kind: "message_sim" });
    assert.equal((await processarEntrada({ id: sim }, prisma)).descadastro?.acao, "descadastrou");
    const antes = (await filaDo(cliA2.id, fone)).length;
    assert.equal((await processarEntrada({ id: await criarItem(conta, { sender: fone, kind: "message_entrar" }) }, prisma)).descadastro?.acao, "reativou");
    assert.equal(await isOptedOut(cliA2.id, `+${fone}`), false);
    await prisma.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id = ${cliA2.id} AND recipient = ${fone} AND source_type = 'OPTOUT_DONE'`;
    const r = await processarEntrada({ id: sim }, prisma);
    assert.notEqual(r.descadastro?.acao, "descadastrou");
    const fila = await filaDo(cliA2.id, fone);
    assert.equal(fila.filter((f) => f.source_type === "OPTOUT_DONE").length, 0);
    assert.ok(antes >= 2);
    assert.equal(await isOptedOut(cliA2.id, `+${fone}`), false);
  });

  test("rota de revogação: chave desligada dá 404; ligada exige OWNER/ADMIN + orgScope, grava governance_events e é idempotente", async () => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";

    const { recordSuppression } = await import("../channels/suppressions.js");
    const { isOptedOut } = await import("./sendGate.js");

    const fone = "5511966660001";
    await recordSuppression(prisma, {
      channel: "whatsapp",
      scope: "client",
      clientId: cliA1.id,
      organizationId: orgA.id,
      contactKey: fone,
      origin: "mensagem",
      sourceItemId: null,
    });
    const [{ id: supId }] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM contact_suppressions WHERE client_id = ${cliA1.id} AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`;

    // Chave desligada: OWNER recebe 404 e nada muda
    delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
    const off = await callRevoke(tokOwnerA, { suppressionId: supId, motivo: "Contato pediu por escrito" });
    assert.equal(off.status, 404);
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), true);

    // Liga a chave
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";

    // Papéis fora de OWNER/ADMIN são recusados com 403
    for (const [label, tok] of [
      ["GESTOR", tokGestorA],
      ["CLIENT", tokClientA],
      ["COLLABORATOR", tokCollabA],
    ] as const) {
      const r = await callRevoke(tok, { clientId: cliA1.id, phone: `+${fone}`, motivo: "teste" });
      assert.equal(r.status, 403, label);
    }

    // OWNER de outra organização (orgB) recebe 404 tanto por id quanto por (clientId, phone)
    const crossId = await callRevoke(tokOwnerB, { suppressionId: supId, motivo: "tentativa outra org" });
    assert.equal(crossId.status, 404);
    const crossCli = await callRevoke(tokOwnerB, { clientId: cliA1.id, phone: `+${fone}`, motivo: "tentativa outra org" });
    assert.equal(crossCli.status, 404);
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), true);

    // ADMIN da orgA revoga escopo client pelo telefone (mesmo sem o 9)
    const ok = await callRevoke(tokAdminA, { clientId: cliA1.id, phone: "551166660001", motivo: "Contato pediu para voltar em 16/12" });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.revoked, true);
    assert.equal(ok.json.alreadyRevoked, false);
    assert.equal(ok.json.suppressionId, supId);
    assert.equal(ok.json.scope, "client");
    assert.equal(ok.json.clientId, cliA1.id);
    assert.ok(ok.json.governanceEventId);
    assert.ok(!ok.text.includes("66660001"), "telefone nunca volta na resposta");

    // Portão libera o envio e a linha continua existindo (nunca apagada)
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), false);
    const [row] = await prisma.$queryRaw<Array<{ revoked_at: Date | null; revoked_by_user_id: string | null; revoked_reason: string | null }>>`
      SELECT revoked_at, revoked_by_user_id, revoked_reason FROM contact_suppressions WHERE id = ${supId}`;
    assert.ok(row.revoked_at instanceof Date);
    assert.equal(row.revoked_by_user_id, adminAId);
    assert.equal(row.revoked_reason, "Contato pediu para voltar em 16/12");

    // governance_events tem exatamente 1 linha para esta supressão, sem telefone
    const govs = await prisma.$queryRaw<Array<{ kind: string; target: string; organization_id: string | null; client_id: string | null; actor_user_id: string | null; motivo: string; before: any; after: any }>>`
      SELECT kind, target, organization_id, client_id, actor_user_id, motivo, before, after
      FROM governance_events WHERE target = ${`contact_suppression:${supId}`}`;
    assert.equal(govs.length, 1);
    assert.equal(govs[0].kind, "aprovacao");
    assert.equal(govs[0].organization_id, orgA.id);
    assert.equal(govs[0].client_id, cliA1.id);
    assert.equal(govs[0].actor_user_id, adminAId);
    assert.equal(govs[0].motivo, "Contato pediu para voltar em 16/12");
    assert.equal(govs[0].before.revoked, false);
    assert.equal(govs[0].after.revoked, true);
    assert.ok(!JSON.stringify(govs[0]).includes("66660001"));

    // Idempotência: repetir por id e por telefone devolve alreadyRevoked=true e não duplica governance_events
    const dupId = await callRevoke(tokOwnerA, { suppressionId: supId, motivo: "repetido" });
    assert.equal(dupId.status, 200);
    assert.equal(dupId.json.revoked, true);
    assert.equal(dupId.json.alreadyRevoked, true);
    assert.equal(dupId.json.suppressionId, supId);
    assert.equal(dupId.json.governanceEventId, undefined);

    const dupPhone = await callRevoke(tokOwnerA, { clientId: cliA1.id, phone: `+${fone}`, motivo: "repetido" });
    assert.equal(dupPhone.status, 200);
    assert.equal(dupPhone.json.alreadyRevoked, true);
    assert.equal(dupPhone.json.suppressionId, supId);

    const [{ n: govCount }] = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM governance_events WHERE target = ${`contact_suppression:${supId}`}`;
    assert.equal(govCount, 1);

    // Novo descadastro depois da revogação cria segunda linha (histórico preservado) e volta a bloquear
    assert.deepEqual(
      await recordSuppression(prisma, {
        channel: "whatsapp",
        scope: "client",
        clientId: cliA1.id,
        organizationId: orgA.id,
        contactKey: fone,
        origin: "mensagem",
        sourceItemId: null,
      }),
      { criada: true },
    );
    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), true);

    // Concorrência na revogação da segunda supressão: exatamente 1 revoga e 1 governance_event
    const corr = await Promise.all(
      Array.from({ length: 5 }, () => callRevoke(tokOwnerA, { clientId: cliA1.id, phone: `+${fone}`, motivo: "revogação simultânea" })),
    );
    assert.ok(corr.every((r) => r.status === 200 && r.json.revoked === true));
    assert.equal(corr.filter((r) => r.json.alreadyRevoked === false).length, 1);
    assert.equal(corr.filter((r) => r.json.alreadyRevoked === true).length, 4);
    const sup2Id = corr[0].json.suppressionId;
    assert.notEqual(sup2Id, supId);
    const [{ n: gov2Count }] = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM governance_events WHERE target = ${`contact_suppression:${sup2Id}`}`;
    assert.equal(gov2Count, 1);
  });

  test("escopo organization: só OWNER revoga (ADMIN leva 403); revogar libera todos os clientes da organização", async () => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";

    const { recordSuppression } = await import("../channels/suppressions.js");
    const { isOptedOut } = await import("./sendGate.js");

    const fone = "5511955550001";
    await recordSuppression(prisma, {
      channel: "whatsapp",
      scope: "organization",
      clientId: null,
      organizationId: orgA.id,
      contactKey: fone,
      origin: "manual",
      sourceItemId: null,
    });
    const [{ id: orgSupId }] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM contact_suppressions WHERE organization_id = ${orgA.id} AND scope = 'organization' AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`;

    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), true);
    assert.equal(await isOptedOut(cliA2.id, `+${fone}`), true);

    // ADMIN não pode revogar escopo organization (nem por id nem por telefone)
    const admById = await callRevoke(tokAdminA, { suppressionId: orgSupId, motivo: "admin tentando" });
    assert.equal(admById.status, 403);
    assert.equal(admById.json.code, "FORBIDDEN_ORG_SCOPE");
    const admByPhone = await callRevoke(tokAdminA, { scope: "organization", phone: `+${fone}`, motivo: "admin tentando" });
    assert.equal(admByPhone.status, 403);
    assert.equal(admByPhone.json.code, "FORBIDDEN_ORG_SCOPE");

    // OWNER de outra org recebe 404 (não revela que existe)
    const outroOwner = await callRevoke(tokOwnerB, { suppressionId: orgSupId, motivo: "outra org" });
    assert.equal(outroOwner.status, 404);

    // OWNER da orgA revoga com sucesso
    const ok = await callRevoke(tokOwnerA, { scope: "organization", phone: `+${fone}`, motivo: "Titular autorizou retorno" });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.revoked, true);
    assert.equal(ok.json.alreadyRevoked, false);
    assert.equal(ok.json.suppressionId, orgSupId);
    assert.equal(ok.json.scope, "organization");
    assert.equal(ok.json.clientId, null);

    assert.equal(await isOptedOut(cliA1.id, `+${fone}`), false);
    assert.equal(await isOptedOut(cliA2.id, `+${fone}`), false);

    const [gov] = await prisma.$queryRaw<Array<{ actor_user_id: string; client_id: string | null; kind: string }>>`
      SELECT actor_user_id, client_id, kind FROM governance_events WHERE target = ${`contact_suppression:${orgSupId}`}`;
    assert.deepEqual(gov, { actor_user_id: ownerAId, client_id: null, kind: "aprovacao" });
  });
});
