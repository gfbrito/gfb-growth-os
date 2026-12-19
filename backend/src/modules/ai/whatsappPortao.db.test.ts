/**
 * 6.8/1 com banco: portão da sugestão da IA no WhatsApp. Descadastro concorrente com o envio (Promise.all, com a trava
 * do contato observada em pg_locks, sem medir tempo), janela no limite de 24 h, SAIR pendente, freio, número protegido,
 * opt-out antigo do lead e o CHECK da mensagem AI. Sem ALLOW_DB_TESTS=1 pula. Nada vai ao WhatsApp.
 */
import { describe, test, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const CHAVES = [
  "AI_WHATSAPP_SUGGEST_ENABLED", "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED",
  "AI_SUGGESTIONS_REVIEW_ENABLED", "APP_ENCRYPTION_KEY", "WHATSAPP_SENDS_DISABLED", "WHATSAPP_SUPPRESSIONS_ENABLED",
  "WHATSAPP_OPTOUT_DIRECT_ENABLED",
] as const;
const orig = Object.fromEntries(CHAVES.map((k) => [k, process.env[k]]));
const H = 3600_000;

describe("6.8/1 com banco: portão da sugestão no WhatsApp", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  const f = novaFabrica();
  let prisma: typeof import("../../services/db.js").prisma;
  let P: typeof import("./whatsappPortao.store.js");
  let org: { id: string };
  let seq = 0;
  let chavesAntes: Array<{ key: string; value: unknown }> = [];

  type Cena = { cli: { id: string; organizationId: string }; conv: string; lead: string; fone: string; conta: string; chip: string; usuario: string };
  let cena: Cena;

  const ligar = () => {
    for (const k of CHAVES) delete process.env[k];
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    for (const k of ["AI_WHATSAPP_SUGGEST_ENABLED", "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED"]) {
      process.env[k] = "1";
    }
  };

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    ligar();
    ({ prisma } = await import("../../services/db.js"));
    P = await import("./whatsappPortao.store.js");
    org = await f.organizacao();
    chavesAntes = await prisma.$queryRaw`SELECT key, value FROM app_settings WHERE organization_id = '_system' AND key IN ('sends.all', 'ai.run')`;
  });

  beforeEach(async () => {
    ligar();
    cena = await montar();
  });

  afterEach(async () => {
    await prisma.$executeRaw`DELETE FROM app_settings WHERE organization_id = '_system' AND key IN ('sends.all', 'ai.run')`;
    for (const r of chavesAntes) {
      await prisma.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES ('_system', ${r.key}, ${JSON.stringify(r.value)}::jsonb, now())`;
    }
  });

  after(async () => {
    for (const k of CHAVES) {
      if (orig[k] === undefined) delete process.env[k];
      else process.env[k] = orig[k];
    }
    if (!prisma) return;
    const pre = `${f.prefixo}%`;
    await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
    await prisma.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM knowledge_items WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM inbound_items WHERE client_id LIKE ${pre} OR organization_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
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

  /** Cliente com base, número ativo, chip conectado, lead, conversa com mensagem do contato há 1 h. */
  async function montar(o: { fone?: string; chipFone?: string } = {}): Promise<Cena> {
    const c = await f.cliente(org);
    const cli = { id: c.id, organizationId: org.id };
    const n = ++seq;
    // termina em 1: nunca cai nos finais protegidos
    const fone = o.fone ?? `55119${String(7000000 + n)}1`;
    const conta = `${f.prefixo}-ca-${n}`;
    await prisma.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'whatsapp', ${`77${Date.now()}${n}`}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evogo')`;
    const chip = await f.chip(cli, { status: "CONNECTED", organizationId: org.id, channelAccountId: conta, phone: o.chipFone ?? "5511955550000" });
    const lead = await f.lead(cli, { phone: `+${fone}` });
    await prisma.$executeRaw`
      INSERT INTO knowledge_items (id, organization_id, client_id, title, content, updated_at)
      VALUES (${`${f.prefixo}-kb-${n}`}, ${org.id}, ${cli.id}, 'Horários', 'Seg a sex, 9h às 18h.', now())`;
    const conv = await f.conversa(cli, {
      phone: fone, contactPhone: fone, chipKey: chip.instanceKey, numberId: conta, leadId: lead.id,
      lastInboundAt: new Date(Date.now() - H),
    });
    const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
    return { cli, conv: conv.id, lead: lead.id, fone, conta, chip: chip.instanceKey, usuario: u.id };
  }

  const alvo = (c = cena) => ({ organizationId: c.cli.organizationId, clientId: c.cli.id, conversationId: c.conv });

  async function codigo(c = cena, agora = new Date()): Promise<string> {
    const r = await P.conferirParaSugerir(prisma, alvo(c), agora);
    assert.equal(r.conversa, true);
    if (!r.conversa) return "";
    return r.veredito.ok ? "OK" : r.veredito.code;
  }

  async function sugestao(c = cena, status = "APPROVED", revisor: string | null = c.usuario): Promise<string> {
    const id = `${f.prefixo}-sug-${++seq}`;
    await prisma.$executeRaw`
      INSERT INTO ai_suggestions (id, organization_id, client_id, lead_id, type, input_summary, output, model, input_tokens,
        output_tokens, cost_usd, status, reviewed_by_id, reviewed_at, updated_at)
      VALUES (${id}, ${c.cli.organizationId}, ${c.cli.id}, ${c.lead}, 'WHATSAPP_REPLY', '{}', 'Oi! Atendemos de seg a sex.', 'm', 1, 1, 0,
        ${status}, ${revisor}, ${revisor ? new Date() : null}, now())`;
    return id;
  }

  async function suprimir(c = cena, tx: any = prisma) { // eslint-disable-line @typescript-eslint/no-explicit-any
    const { recordSuppression } = await import("../channels/suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    await recordSuppression(tx, {
      channel: "whatsapp", scope: "client", clientId: c.cli.id, organizationId: c.cli.organizationId,
      contactKey: contactKey(c.fone)!, origin: "manual", sourceItemId: null,
    });
  }

  /** Envio: confere sob trava e, se pode, grava a mensagem AI. `segurar` mantém a transação aberta depois de gravar. */
  async function enviar(c: Cena, sug: string, segurar?: Promise<void>, aoGravar?: () => void) {
    return prisma.$transaction(async (tx) => {
      const r = await P.conferirEnvioSobTrava(tx, { ...alvo(c), sugestaoId: sug });
      if (!r.conversa) return "SEM_CONVERSA";
      if (!r.veredito.ok) return r.veredito.code;
      await P.gravarMensagemIa(tx, {
        id: `${f.prefixo}-ia-${++seq}`, conversationId: c.conv, clientId: c.cli.id, sugestaoId: sug, aprovadoPor: c.usuario,
        texto: "Oi! Atendemos de seg a sex.", status: "QUEUED",
      });
      aoGravar?.();
      if (segurar) await segurar;
      return "ENVIADA";
    }, { timeout: 60_000, maxWait: 60_000 });
  }

  /** Espera até alguma sessão estar parada numa trava consultiva (sem medir tempo: conta voltas). */
  async function esperarAlguemNaTrava() {
    for (let i = 0; i < 1000; i++) {
      const [r] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
      if (r.n > 0) return;
      await new Promise((res) => setImmediate(res));
    }
    throw new Error("ninguém ficou esperando a trava do contato");
  }

  const mensagensIa = async (c = cena) => (await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM chat_messages WHERE conversation_id = ${c.conv} AND sender = 'AI'`)[0].n;

  test("cenário limpo: pode sugerir; conversa de outro cliente ou organização não é achada", async () => {
    assert.equal(await codigo(), "OK");
    const outro = await montar();
    const r = await P.conferirParaSugerir(prisma, { ...alvo(), conversationId: outro.conv });
    assert.equal(r.conversa, false);
    const r2 = await P.conferirParaSugerir(prisma, { ...alvo(), organizationId: "outra-org" });
    assert.equal(r2.conversa, false);
  });

  test("chave desligada, chaves da IA faltando, cliente cancelado e sem base", async () => {
    delete process.env.AI_WHATSAPP_SUGGEST_ENABLED;
    assert.equal(await codigo(), "DISABLED");
    ligar();
    delete process.env.AI_BUDGET_ENABLED;
    assert.equal(await codigo(), "NOT_READY");
    ligar();
    await prisma.$executeRaw`UPDATE knowledge_items SET is_active = false WHERE client_id = ${cena.cli.id}`;
    assert.equal(await codigo(), "NO_KNOWLEDGE");
    await prisma.$executeRaw`UPDATE clients SET status = 'CANCELADO' WHERE id = ${cena.cli.id}`;
    assert.equal(await codigo(), "CANCELADO");
  });

  test("janela no limite de 24 h, pela última mensagem do contato", async () => {
    const ult = new Date("2026-12-18T12:00:00.000Z");
    await prisma.chatConversation.update({ where: { id: cena.conv }, data: { lastInboundAt: ult } });
    const limite = new Date(ult.getTime() + 24 * H - 10 * 60_000);
    assert.equal(await codigo(cena, new Date(limite.getTime() - 1)), "OK");
    assert.equal(await codigo(cena, limite), "FORA_DA_JANELA");
    const r = await P.conferirParaSugerir(prisma, alvo(), new Date(ult.getTime() + 24 * H));
    assert.ok(r.conversa && !r.veredito.ok && r.veredito.soModelo && /só modelo aprovado/.test(r.veredito.motivo));
    // mensagem nossa (saída) não reabre a janela: só last_inbound_at conta
    await prisma.chatConversation.update({ where: { id: cena.conv }, data: { lastMessageAt: new Date(limite.getTime() + H) } });
    assert.equal(await codigo(cena, new Date(limite.getTime() + 2 * H)), "FORA_DA_JANELA");
    await prisma.chatConversation.update({ where: { id: cena.conv }, data: { lastInboundAt: null } });
    assert.equal(await codigo(cena, ult), "FORA_DA_JANELA");
  });

  test("freio: geral, chave sends.all, IA pausada, cliente pausado, chip em quarentena, conta liberada", async () => {
    process.env.WHATSAPP_SENDS_DISABLED = "1";
    assert.equal(await codigo(), "FREIO");
    delete process.env.WHATSAPP_SENDS_DISABLED;
    for (const k of ["sends.all", "ai.run"]) {
      await prisma.$executeRaw`DELETE FROM app_settings WHERE organization_id = '_system' AND key = ${k}`;
      await prisma.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at)
        VALUES ('_system', ${k}, '{"desligado": true, "motivo": "teste", "por": "t", "em": "2026-12-18"}'::jsonb, now())`;
      assert.equal(await codigo(), "FREIO", k);
      await prisma.$executeRaw`UPDATE app_settings SET value = '{"desligado": false}'::jsonb WHERE organization_id = '_system' AND key = ${k}`;
      assert.equal(await codigo(), "OK", k);
    }
    await prisma.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = now() WHERE id = ${cena.cli.id}`;
    assert.equal(await codigo(), "FREIO");
    await prisma.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = NULL WHERE id = ${cena.cli.id}`;
    await prisma.whatsAppInstance.update({ where: { instanceKey: cena.chip }, data: { status: "QUARANTINED" } });
    assert.equal(await codigo(), "FREIO");
    await prisma.whatsAppInstance.update({ where: { instanceKey: cena.chip }, data: { status: "DISCONNECTED" } });
    assert.equal(await codigo(), "OK", "desconectado não é freio: a fila segura");
    await prisma.$executeRaw`UPDATE channel_accounts SET status = 'released', released_at = now() WHERE id = ${cena.conta}`;
    assert.equal(await codigo(), "FREIO");
  });

  test("número protegido: contato ou chip terminando em 3763 ou 8640", async () => {
    const a = await montar({ fone: "5564992933763" });
    assert.equal(await codigo(a), "NUMERO_PROTEGIDO");
    const b = await montar({ chipFone: "5564999998640" });
    assert.equal(await codigo(b), "NUMERO_PROTEGIDO");
    // phone normal e contact_phone protegido: confere os dois
    const c = await montar();
    await prisma.chatConversation.update({ where: { id: c.conv }, data: { contactPhone: "5564992933763" } });
    assert.equal(await codigo(c), "NUMERO_PROTEGIDO");
  });

  test("descadastro: supressão do cliente ou da organização e opt-out antigo do lead", async () => {
    await suprimir();
    assert.equal(await codigo(), "DESCADASTRADO");

    const b = await montar();
    const { recordSuppression } = await import("../channels/suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    await recordSuppression(prisma, {
      channel: "whatsapp", scope: "organization", clientId: null, organizationId: org.id,
      contactKey: contactKey(b.fone)!, origin: "botao", sourceItemId: null,
    });
    assert.equal(await codigo(b), "DESCADASTRADO");

    const c = await montar();
    await prisma.$executeRaw`UPDATE leads SET whatsapp_opt_out = true WHERE id = ${c.lead}`;
    assert.equal(await codigo(c), "DESCADASTRADO");
  });

  async function item(c: Cena, o: { kind?: string; em?: Date; optout?: boolean; lastError?: string | null; state?: string; scope?: "CLIENT" | "MASTER" } = {}) {
    const em = o.em ?? new Date();
    const scope = o.scope ?? "CLIENT";
    await prisma.$executeRaw`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at, updated_at, last_error)
      VALUES ('whatsapp', ${scope === "CLIENT" ? c.conta : null}, ${`ext-${c.conta}`}, ${c.fone}, ${scope === "CLIENT" ? c.cli.id : null}, ${org.id}, ${scope}, ${o.kind ?? "message"},
        ${`message:PT${Date.now()}${++seq}`}, ${o.state ?? "feito"}, ${em}, ${o.optout ?? true}, ${em}, ${em}, ${o.lastError ?? null})`;
  }

  test("SAIR pendente: bloqueia até SIM, ENTRAR, marca de resolvido ou o prazo sem a 1.10b-2", async () => {
    await item(cena);
    assert.equal(await codigo(), "SAIR_PENDENTE");
    // SIM: a supressão chega depois do SAIR; o motivo passa a ser o descadastro
    await suprimir();
    assert.equal(await codigo(), "DESCADASTRADO");

    const b = await montar();
    await item(b, { em: new Date(Date.now() - 2 * H) });
    await item(b, { kind: "message_entrar", optout: false });
    assert.equal(await codigo(b), "OK", "ENTRAR depois do SAIR: desistiu");

    const c = await montar();
    await item(c, { lastError: "optout:resolvido" });
    assert.equal(await codigo(c), "OK");

    const d = await montar();
    await item(d, { em: new Date(Date.now() - 25 * H) });
    assert.equal(await codigo(d), "OK", "sem a 1.10b-2 o pedido sem SIM expira");
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "1";
    assert.equal(await codigo(d), "SAIR_PENDENTE", "com a 1.10b-2 o varredor ainda vai descadastrar");

    // botão da Meta ainda não processado
    const e = await montar();
    await item(e, { kind: "optout_meta" });
    assert.equal(await codigo(e), "SAIR_PENDENTE");
  });

  test("B1: SAIR sem desfecho não expira por idade fora de 'feito' (recebido, processando, falhou, adiado, falha do varredor)", async () => {
    const velho = new Date(Date.now() - 13 * 24 * H);
    const casos: Array<{ state: string; lastError?: string | null }> = [
      { state: "recebido" }, { state: "processando" }, { state: "falhou" }, { state: "falhou", lastError: "optout:falha_2" },
      { state: "falhou", lastError: "optout:falha_final" }, { state: "ignorado", lastError: "adiado:optout" },
    ];
    for (const caso of casos) {
      const c = await montar();
      await item(c, { em: velho, ...caso });
      assert.equal(await codigo(c), "SAIR_PENDENTE", JSON.stringify(caso));
      // o descadastro gravado depois resolve o pedido; o motivo passa a ser o descadastro
      await suprimir(c);
      assert.equal(await codigo(c), "DESCADASTRADO", JSON.stringify(caso));
    }
    // 'feito' sem marca (perguntou, sem SIM): expira sem a 1.10b-2; com ela, segue pendente (SAIR de antes do varredor)
    const d = await montar();
    await item(d, { em: new Date(Date.now() - 10 * 24 * H) });
    assert.equal(await codigo(d), "OK");
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "1";
    assert.equal(await codigo(d), "SAIR_PENDENTE");
  });

  test("B2: SAIR ou botão da Meta no número mestre da organização, inclusive adiado:optout_mestre", async () => {
    const casos: Array<{ kind?: string; state: string; lastError?: string | null; em?: Date }> = [
      { state: "recebido" },
      { kind: "optout_meta", state: "recebido" },
      { state: "ignorado", lastError: "adiado:optout_mestre", em: new Date(Date.now() - 5 * 24 * H) },
    ];
    for (const caso of casos) {
      const c = await montar();
      await item(c, { scope: "MASTER", ...caso });
      assert.equal(await codigo(c), "SAIR_PENDENTE", JSON.stringify(caso));
      // supressão só do cliente não resolve o pedido do mestre; a da organização resolve
      await suprimir(c);
      const r = await P.conferirParaSugerir(prisma, alvo(c));
      assert.ok(r.conversa && !r.veredito.ok && r.veredito.recusas.some((x) => x.code === "SAIR_PENDENTE"), JSON.stringify(caso));
      const { recordSuppression } = await import("../channels/suppressions.js");
      const { contactKey } = await import("../../utils/phone.js");
      await recordSuppression(prisma, {
        channel: "whatsapp", scope: "organization", clientId: null, organizationId: org.id,
        contactKey: contactKey(c.fone)!, origin: "mensagem", sourceItemId: null,
      });
      const r2 = await P.conferirParaSugerir(prisma, alvo(c));
      assert.ok(r2.conversa && !r2.veredito.ok && !r2.veredito.recusas.some((x) => x.code === "SAIR_PENDENTE"), JSON.stringify(caso));
      assert.equal(await codigo(c), "DESCADASTRADO");
    }
    // mestre de outra organização não conta
    const outraOrg = await f.organizacao();
    const c = await montar();
    await prisma.$executeRaw`
      INSERT INTO inbound_items (channel, external_account_id, sender_external_id, organization_id, scope, kind, dedupe_key, state,
        provider_at, optout_candidate, created_at, updated_at)
      VALUES ('whatsapp', 'ext-outra', ${c.fone}, ${outraOrg.id}, 'MASTER', 'message', ${`message:PO${Date.now()}${++seq}`}, 'recebido', now(), true, now(), now())`;
    assert.equal(await codigo(c), "OK");
    await prisma.$executeRaw`DELETE FROM inbound_items WHERE organization_id = ${outraOrg.id}`;
  });

  test("Promise.all: botão da Meta no mestre (trava org:) segura; o envio espera e vê o descadastro da organização", async () => {
    const sug = await sugestao();
    const { contactHash } = await import("../channels/suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    const { travar } = await import("../whatsapp/descadastroConfirmacao.js");
    const { recordSuppression } = await import("../channels/suppressions.js");
    let soltar!: () => void;
    const solto = new Promise<void>((r) => { soltar = r; });
    let travou!: () => void;
    const travado = new Promise<void>((r) => { travou = r; });
    const chave = contactKey(cena.fone)!;
    // mesma chave que tratarOptoutMeta usa para o escopo da organização
    const descadastro = prisma.$transaction(async (tx) => {
      await travar(tx, `org:${org.id}`, contactHash("whatsapp", chave));
      await recordSuppression(tx, { channel: "whatsapp", scope: "organization", clientId: null, organizationId: org.id, contactKey: chave, origin: "botao", sourceItemId: null });
      travou();
      await solto;
    }, { timeout: 60_000, maxWait: 60_000 });
    await travado;
    const envio = enviar(cena, sug);
    await esperarAlguemNaTrava();
    soltar();
    const [, r] = await Promise.all([descadastro, envio]);
    assert.equal(r, "DESCADASTRADO");
    assert.equal(await mensagensIa(), 0);
  });

  test("envio pede aprovação humana e confere tudo de novo", async () => {
    assert.equal(await enviar(cena, await sugestao(cena, "PENDING", null)), "NAO_APROVADA");
    assert.equal(await enviar(cena, await sugestao(cena, "REJECTED")), "NAO_APROVADA");
    assert.equal(await enviar(cena, "nao-existe"), "NAO_APROVADA");
    const ok = await sugestao(cena);
    // aprovada e, antes do envio, o freio do cliente entrou
    await prisma.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = now() WHERE id = ${cena.cli.id}`;
    assert.equal(await enviar(cena, ok), "FREIO");
    await prisma.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = NULL WHERE id = ${cena.cli.id}`;
    assert.equal(await enviar(cena, ok), "ENVIADA");
    assert.equal(await mensagensIa(), 1);
    const [m] = await prisma.$queryRaw<Array<{ ai_suggestion_id: string; approved_by_user_id: string }>>`
      SELECT ai_suggestion_id, approved_by_user_id FROM chat_messages WHERE conversation_id = ${cena.conv} AND sender = 'AI'`;
    assert.deepEqual(m, { ai_suggestion_id: ok, approved_by_user_id: cena.usuario });
  });

  test("Promise.all: descadastro segura a trava do contato; o envio espera e vê o descadastro", async () => {
    const sug = await sugestao();
    const { contactHash } = await import("../channels/suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    const { travar } = await import("../whatsapp/descadastroConfirmacao.js");
    let soltar!: () => void;
    const solto = new Promise<void>((r) => { soltar = r; });
    let travou!: () => void;
    const travado = new Promise<void>((r) => { travou = r; });
    const descadastro = prisma.$transaction(async (tx) => {
      await travar(tx, cena.cli.id, contactHash("whatsapp", contactKey(cena.fone)!));
      await suprimir(cena, tx);
      travou();
      await solto;
    }, { timeout: 60_000, maxWait: 60_000 });
    await travado;
    const envio = enviar(cena, sug);
    await esperarAlguemNaTrava();
    soltar();
    const [, r] = await Promise.all([descadastro, envio]);
    assert.equal(r, "DESCADASTRADO");
    assert.equal(await mensagensIa(), 0);
  });

  test("Promise.all: envio segura a trava; o botão da Meta espera, descadastra depois, e o próximo envio recusa", async () => {
    const sug = await sugestao();
    const { tratarOptoutMeta } = await import("../whatsapp/descadastroDireto.js");
    const { contactKey } = await import("../../utils/phone.js");
    let soltar!: () => void;
    const solto = new Promise<void>((r) => { soltar = r; });
    let gravou!: () => void;
    const gravada = new Promise<void>((r) => { gravou = r; });
    const envio = enviar(cena, sug, solto, gravou);
    // o envio já gravou e está parado com a trava; o descadastro entra e fica esperando
    await gravada;
    const botao = tratarOptoutMeta(prisma, {
      itemId: "987654321", scope: "CLIENT", clientId: cena.cli.id, organizationId: org.id, sender: cena.fone, chave: contactKey(cena.fone)!,
    });
    await esperarAlguemNaTrava();
    assert.equal(await mensagensIa(), 0, "nada visível antes do commit do envio");
    soltar();
    const [r, b] = await Promise.all([envio, botao]);
    assert.equal(r, "ENVIADA");
    assert.equal(b.acao, "descadastrou");
    assert.equal(await mensagensIa(), 1);
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO");
    assert.equal(await mensagensIa(), 1);
  });

  test("CHECK e único escritor: AI sem aprovação não grava", async () => {
    const [chk] = await prisma.$queryRaw<Array<{ convalidated: boolean }>>`
      SELECT convalidated FROM pg_constraint WHERE conname = 'chat_messages_ia_aprovada_chk'`;
    assert.equal(chk?.convalidated, false);
    await assert.rejects(
      prisma.$executeRaw`INSERT INTO chat_messages (id, conversation_id, sender, text, status) VALUES (${`${f.prefixo}-x1`}, ${cena.conv}, 'AI', 'oi', 'QUEUED')`,
      /chat_messages_ia_aprovada_chk|23514/,
    );
    await assert.rejects(
      prisma.$executeRaw`INSERT INTO chat_messages (id, conversation_id, sender, text, status, ai_suggestion_id) VALUES (${`${f.prefixo}-x2`}, ${cena.conv}, 'AI', 'oi', 'QUEUED', 'x')`,
      /chat_messages_ia_aprovada_chk|23514/,
    );
    // AGENT segue como antes
    await prisma.$executeRaw`INSERT INTO chat_messages (id, conversation_id, sender, text, status) VALUES (${`${f.prefixo}-x3`}, ${cena.conv}, 'AGENT', 'oi', 'QUEUED')`;
    // virar AI depois, por UPDATE, também é barrado
    await assert.rejects(prisma.$executeRaw`UPDATE chat_messages SET sender = 'AI' WHERE id = ${`${f.prefixo}-x3`}`, /chat_messages_ia_aprovada_chk|23514/);

    const pendente = await sugestao(cena, "PENDING", null);
    const aprovada = await sugestao();
    const outro = await f.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
    const gravar = (sug: string, por: string) => prisma.$transaction((tx) => P.gravarMensagemIa(tx, {
      id: `${f.prefixo}-ia-${++seq}`, conversationId: cena.conv, clientId: cena.cli.id, sugestaoId: sug, aprovadoPor: por, texto: "oi", status: "QUEUED",
    }));
    await assert.rejects(gravar(pendente, cena.usuario), P.MensagemIaRecusada);
    await assert.rejects(gravar(aprovada, outro.id), P.MensagemIaRecusada);
    const outroCliente = await montar();
    await assert.rejects(prisma.$transaction((tx) => P.gravarMensagemIa(tx, {
      id: `${f.prefixo}-ia-${++seq}`, conversationId: cena.conv, clientId: outroCliente.cli.id, sugestaoId: aprovada, aprovadoPor: cena.usuario, texto: "oi", status: "QUEUED",
    })), P.MensagemIaRecusada);
    assert.equal(await mensagensIa(), 0);
    await gravar(aprovada, cena.usuario);
    assert.equal(await mensagensIa(), 1);
  });
});
