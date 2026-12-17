/**
 * 1.10b-1b com banco: o caminho antigo (conversion.controller -> optoutLegado) com as chaves da 1.10b-1
 * ligadas só pergunta; o SIM em 24 h no mesmo chip descadastra; as duas entradas juntas perguntam uma vez;
 * com as chaves desligadas o caminho antigo continua descadastrando direto. Sem ALLOW_DB_TESTS=1 pula.
 */
import { describe, test, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const KEYS = ["WHATSAPP_SUPPRESSION_REVOKE_ENABLED", "WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_INBOUND_CYCLE_ENABLED", "APP_ENCRYPTION_KEY"] as const;
const orig = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

describe("1.10b-1b com banco: caminho antigo pede confirmação", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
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
  const ligar = (revoke = true) => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    if (revoke) process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
    else delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
  };
  afterEach(restoreEnv);

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    ({ prisma } = await import("../../services/db.js"));
    org = await f.organizacao();
  });

  // Cliente novo por teste: o chip é escolhido entre os chips ativos do cliente.
  beforeEach(async () => {
    cli = { id: (await f.cliente(org)).id, organizationId: org.id };
  });

  after(async () => {
    restoreEnv();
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

  async function criarConta(c: { id: string; organizationId: string }) {
    const ext = `77${Date.now()}${++seq}`;
    contasExt.push(ext);
    const id = `${f.prefixo}-lg-${seq}`;
    await prisma.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${id}, 'whatsapp', ${ext}, ${c.id}, ${c.organizationId}, 'CLIENT', 'nenhum', 'evogo')`;
    await f.chip(c as any, { status: "CONNECTED", organizationId: c.organizationId, channelAccountId: id });
    return { id, ext, cli: c };
  }

  /** Mensagem do contato que chegou pelo caminho novo nesse chip (prova de que ele falou com o chip). */
  async function entrada(conta: { id: string; ext: string }, fone: string, o: { kind?: string; optout?: boolean; em?: Date; legacy?: boolean } = {}): Promise<string> {
    const em = o.em ?? new Date();
    const chave = o.legacy ? `legacy:${Date.now()}${++seq}` : `message:EN${Date.now()}${++seq}`;
    const [r] = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at)
      VALUES ('whatsapp', ${conta.id}, ${conta.ext}, ${fone}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${o.kind ?? "message"},
        ${chave}, 'feito', ${em}, ${o.optout ?? false}, ${em}) RETURNING id`;
    return r.id.toString();
  }
  const filaDo = (fone: string) => prisma.$queryRaw<Array<{ source_type: string; text: string }>>`
    SELECT source_type, text FROM whatsapp_outbox WHERE client_id = ${cli.id} AND recipient = ${fone} ORDER BY created_at, source_type`;
  const supressoes = async (fone: string) => {
    const { contactHash } = await import("../channels/suppressions.js");
    return prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM contact_suppressions WHERE client_id = ${cli.id} AND contact_hash = ${contactHash("whatsapp", `55${fone.slice(2)}`)}`;
  };

  test("chaves ligadas: SAIR só pergunta; repetir não pergunta de novo; SIM descadastra e confirma", async () => {
    ligar();
    const conta = await criarConta(cli);
    const fone = "5511966660001";
    await entrada(conta, fone);
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    const { isOptedOut } = await import("./sendGate.js");
    const { TEXTO_PERGUNTA, TEXTO_PRONTO } = await import("./descadastroConfirmacao.js");

    const r1 = await tratarMensagemLegado(prisma, { clientId: cli.id, phone: `+${fone}`, texto: "SAIR" });
    assert.equal(r1.acao, "perguntou");
    assert.equal(r1.enfileirou, true);
    assert.equal(await isOptedOut(cli.id, `+${fone}`), false, "SAIR sozinho não descadastra");
    assert.equal((await supressoes(fone)).length, 0);

    const r2 = await tratarMensagemLegado(prisma, { clientId: cli.id, phone: `+${fone}`, texto: "sair" });
    assert.equal(r2.acao, "pergunta_recente");
    assert.deepEqual((await filaDo(fone)).map((x) => [x.source_type, x.text]), [["OPTOUT_ASK", TEXTO_PERGUNTA]]);

    const r3 = await tratarMensagemLegado(prisma, { clientId: cli.id, phone: `+${fone}`, texto: "Sim!" });
    assert.equal(r3.acao, "descadastrou");
    assert.equal(r3.gravou, true);
    assert.equal(await isOptedOut(cli.id, `+${fone}`), true);
    assert.deepEqual((await filaDo(fone)).map((x) => [x.source_type, x.text]), [["OPTOUT_ASK", TEXTO_PERGUNTA], ["OPTOUT_DONE", TEXTO_PRONTO]]);
  });

  test("SIM sem pedido e texto comum não fazem nada e não deixam item", async () => {
    ligar();
    const fone = "5511966660002";
    const conta = await criarConta(cli);
    await entrada(conta, fone);
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: fone, texto: "SIM" })).acao, "ignorado");
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: fone, texto: "quero sair do grupo" })).acao, "ignorado");
    const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM inbound_items WHERE client_id = ${cli.id} AND sender_external_id = ${fone} AND dedupe_key LIKE 'legacy:%'`;
    assert.equal(Number(n), 0);
    assert.equal((await filaDo(fone)).length, 0);
  });

  test("a mesma mensagem pelos dois caminhos: a pergunta sai uma vez (novo antes e antigo antes)", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    const { processarEntrada } = await import("./entradaMensagem.js");
    const novoItem = async (fone: string, pid: string, optout: boolean, kind = "message") => {
      const [r] = await prisma.$queryRaw<Array<{ id: bigint }>>`
        INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
          organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate)
        VALUES ('whatsapp', ${conta.id}, ${conta.ext}, ${fone}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${kind},
          ${`message:${pid}`}, 'recebido', now(), ${optout}) RETURNING id`;
      return r.id.toString();
    };

    // novo primeiro, depois o antigo
    const a = "5511966660003";
    await entrada(conta, a);
    const ra = await processarEntrada({ id: await novoItem(a, `LG${Date.now()}a`, true) }, prisma);
    assert.equal(ra.descadastro?.acao, "perguntou");
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: `+${a}`, texto: "SAIR" })).acao, "pergunta_recente");
    assert.equal((await filaDo(a)).filter((x) => x.source_type === "OPTOUT_ASK").length, 1);

    // antigo primeiro, depois o novo
    const b = "5511966660004";
    await entrada(conta, b);
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: `+${b}`, texto: "SAIR" })).acao, "perguntou");
    const rb = await processarEntrada({ id: await novoItem(b, `LG${Date.now()}b`, true) }, prisma);
    assert.equal(rb.descadastro?.acao, "pergunta_recente");
    assert.equal((await filaDo(b)).filter((x) => x.source_type === "OPTOUT_ASK").length, 1);

    // SIM nos dois: uma supressão, uma confirmação
    const sim = await processarEntrada({ id: await novoItem(b, `LG${Date.now()}c`, false, "message_sim") }, prisma);
    assert.equal(sim.descadastro?.acao, "descadastrou");
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: `+${b}`, texto: "SIM" })).acao, "sem_pedido");
    assert.equal((await supressoes(b)).length, 1);
    assert.equal((await filaDo(b)).filter((x) => x.source_type === "OPTOUT_DONE").length, 1);
  });

  test("chip: com dois chips ativos e sem conversa recente do contato, nada é feito", async () => {
    ligar();
    const c2 = { id: (await f.cliente({ id: cli.organizationId })).id, organizationId: cli.organizationId };
    await criarConta(c2);
    await criarConta(c2);
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    const r = await tratarMensagemLegado(prisma, { clientId: c2.id, phone: "+5511966660005", texto: "SAIR" });
    assert.equal(r.acao, "sem_chip");
    const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM whatsapp_outbox WHERE client_id = ${c2.id}`;
    assert.equal(Number(n), 0);
  });

  test("chave da 1.10b-1 desligada: o caminho antigo descadastra direto, como no main", async () => {
    ligar(false);
    const fone = "5511966660006";
    const { registrarSaidaWhatsapp } = await import("./optout.js");
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    const { isOptedOut } = await import("./sendGate.js");
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: `+${fone}`, texto: "SAIR" })).acao, "ignorado");
    assert.deepEqual(await registrarSaidaWhatsapp(prisma, { clientId: cli.id, phone: `+${fone}`, texto: "SAIR" }), { gravada: true });
    assert.equal(await isOptedOut(cli.id, `+${fone}`), true);
    assert.equal((await filaDo(fone)).length, 0, "sem pergunta");
  });

  test("registrarSaidaWhatsapp com a chave da 1.10b-1 ligada não grava (rede de segurança)", async () => {
    ligar();
    const fone = "5511966660007";
    const { registrarSaidaWhatsapp } = await import("./optout.js");
    assert.deepEqual(await registrarSaidaWhatsapp(prisma, { clientId: cli.id, phone: `+${fone}`, texto: "SAIR" }), { gravada: false });
    assert.equal((await supressoes(fone)).length, 0);
  });
  test("telefone local e 12 contra 13 dígitos nos dois caminhos: uma pergunta só, para o número certo", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    const { processarEntrada } = await import("./entradaMensagem.js");
    const { isOptedOut } = await import("./sendGate.js");
    const novo = async (fone: string, optout: boolean, kind = "message") => {
      const [r] = await prisma.$queryRaw<Array<{ id: bigint }>>`
        INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
          organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate)
        VALUES ('whatsapp', ${conta.id}, ${conta.ext}, ${fone}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${kind},
          ${`message:FM${Date.now()}${++seq}`}, 'recebido', now(), ${optout}) RETURNING id`;
      return r.id.toString();
    };
    const asks = async (...fones: string[]) => (await prisma.$queryRaw<Array<{ recipient: string }>>`
      SELECT recipient FROM whatsapp_outbox WHERE client_id = ${cli.id} AND source_type = 'OPTOUT_ASK' AND recipient = ANY(${fones})`);

    // (a) local "(11) 99999-0008" pelo antigo; o provedor manda 12 dígitos (sem o 9) pelo novo
    await entrada(conta, "551199990008");
    const ra = await tratarMensagemLegado(prisma, { clientId: cli.id, phone: "(11) 99999-0008", texto: "SAIR" });
    assert.equal(ra.acao, "perguntou");
    const rn = await processarEntrada({ id: await novo("551199990008", true) }, prisma);
    assert.equal(rn.descadastro?.acao, "pergunta_recente");
    const filas = await asks("5511999990008", "551199990008", "11999990008");
    assert.deepEqual(filas.map((x) => x.recipient), ["5511999990008"], "uma pergunta, com DDI");

    // SIM do caminho novo (12 dígitos) acha o SAIR do antigo (13 dígitos) e descadastra uma vez
    const sim = await processarEntrada({ id: await novo("551199990008", false, "message_sim") }, prisma);
    assert.equal(sim.descadastro?.acao, "descadastrou");
    assert.equal(await isOptedOut(cli.id, "+5511999990008"), true);
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: "011 99999-0008", texto: "SIM" })).acao, "sem_pedido");

    // (b) novo primeiro com 13 dígitos, antigo com 12 e "+": ainda uma pergunta
    await entrada(conta, "5511988880009");
    assert.equal((await processarEntrada({ id: await novo("5511988880009", true) }, prisma)).descadastro?.acao, "perguntou");
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: "+55 11 8888-0009", texto: "PARAR" })).acao, "pergunta_recente");
    assert.equal((await asks("5511988880009", "551188880009")).length, 1);
  });

  test("chip: sem entrada do contato nesse chip nas últimas 24 h é sem_chip, mesmo com um chip só; item legacy não conta", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    const fone = "5511966660010";
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: fone, texto: "SAIR" })).acao, "sem_chip");
    await entrada(conta, fone, { legacy: true });
    await entrada(conta, fone, { em: new Date(Date.now() - 25 * 3600_000) });
    await entrada(conta, fone, { kind: "echo" });
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: fone, texto: "SAIR" })).acao, "sem_chip");
    assert.equal((await filaDo(fone)).length, 0);
    await entrada(conta, fone);
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: fone, texto: "SAIR" })).acao, "perguntou");
  });

  test("com dois chips, a pergunta vai pelo chip da conversa recente do contato", async () => {
    ligar();
    const c1 = await criarConta(cli);
    const c2 = await criarConta(cli);
    const { tratarMensagemLegado } = await import("./optoutLegado.js");
    const fone = "5511966660011";
    await entrada(c2, fone);
    assert.equal((await tratarMensagemLegado(prisma, { clientId: cli.id, phone: fone, texto: "SAIR" })).acao, "perguntou");
    const [q] = await prisma.$queryRaw<Array<{ channel_account_id: string }>>`SELECT channel_account_id FROM whatsapp_outbox WHERE client_id = ${cli.id} AND recipient = ${fone}`;
    assert.equal(q.channel_account_id, c2.id);
    assert.notEqual(q.channel_account_id, c1.id);
  });

  test("SAIR velho (mais de 6 h) ou com pergunta já feita desde o item fecha sem mandar nada", async () => {
    ligar();
    const conta = await criarConta(cli);
    const { processarEntrada } = await import("./entradaMensagem.js");
    const novo = async (fone: string, em: Date) => {
      const [r] = await prisma.$queryRaw<Array<{ id: bigint }>>`
        INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
          organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at)
        VALUES ('whatsapp', ${conta.id}, ${conta.ext}, ${fone}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'message',
          ${`message:OLD${Date.now()}${++seq}`}, 'recebido', ${em}, true, ${em}) RETURNING id`;
      return r.id.toString();
    };
    const velho = "5511966660012";
    const r1 = await processarEntrada({ id: await novo(velho, new Date(Date.now() - 7 * 3600_000)) }, prisma);
    assert.equal(r1.resultado, "feito");
    assert.equal(r1.descadastro?.acao, "pedido_antigo");
    assert.equal((await filaDo(velho)).length, 0);

    // pergunta feita há 20 min (fora dos 10 min), depois um SAIR mais antigo devolvido: não pergunta de novo
    const f2 = "5511966660013";
    const itemAntigo = await novo(f2, new Date(Date.now() - 3 * 3600_000));
    await prisma.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, status, next_attempt_at, expires_at, created_at, channel_account_id)
      VALUES (${`${f.prefixo}-ask-${++seq}`}, ${cli.id}, 'x', 'OPTOUT_ASK', 'item:0', ${f2}, 'CONTACT', 'x', 'SENT', now(), now() + interval '1 hour', now() - interval '20 minutes', ${conta.id})`;
    const r2 = await processarEntrada({ id: itemAntigo }, prisma);
    assert.equal(r2.descadastro?.acao, "pergunta_recente");
    assert.equal((await filaDo(f2)).length, 1);
  });
});
