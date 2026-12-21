/**
 * FIX-travas-descadastro com banco: as três rotas que gravavam ou mudavam o descadastro sem a trava do contato agora
 * esperam o envio da IA da 6.8/1 (conferirEnvioSobTrava), que segura a mesma trava. Cada teste roda o envio real,
 * deixa a transação aberta com a trava e dispara a rota em Promise.all: a rota fica parada na trava (vista em
 * pg_locks, sem medir tempo), nada dela aparece antes do commit do envio, e o envio seguinte vê o resultado.
 * Rotas: registrarSaidaWhatsapp (entrada antiga), opt-out manual do CRM (atualizarLead, usado por updateLead) e a
 * revogação (revokeSuppression, por contato no cliente e na organização, e por id).
 * Sem ALLOW_DB_TESTS=1 pula. Nada vai ao WhatsApp.
 */
import { describe, test, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const CHAVES = [
  "AI_WHATSAPP_SUGGEST_ENABLED", "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED",
  "AI_SUGGESTIONS_REVIEW_ENABLED", "APP_ENCRYPTION_KEY", "WHATSAPP_SENDS_DISABLED", "WHATSAPP_SUPPRESSIONS_ENABLED",
  "WHATSAPP_OPTOUT_DIRECT_ENABLED", "WHATSAPP_SUPPRESSION_REVOKE_ENABLED",
] as const;
const orig = Object.fromEntries(CHAVES.map((k) => [k, process.env[k]]));
const H = 3600_000;

describe("FIX-travas-descadastro com banco: rotas de descadastro contra o envio da IA", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  const f = novaFabrica();
  let prisma: typeof import("../../services/db.js").prisma;
  let P: typeof import("../ai/whatsappPortao.store.js");
  let S: typeof import("../channels/suppressions.js");
  let contactKey: typeof import("../../utils/phone.js").contactKey;
  let org: { id: string };
  let seq = 0;
  let chavesAntes: Array<{ key: string; value: unknown }> = [];

  type Cena = { cli: { id: string; organizationId: string }; conv: string; lead: string; fone: string; usuario: string; conta: string; chip: string };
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
    P = await import("../ai/whatsappPortao.store.js");
    S = await import("../channels/suppressions.js");
    ({ contactKey } = await import("../../utils/phone.js"));
    org = await f.organizacao();
    chavesAntes = await prisma.$queryRaw`SELECT key, value FROM app_settings WHERE organization_id = '_system' AND key IN ('sends.all', 'ai.run')`;
    await prisma.$executeRaw`DELETE FROM app_settings WHERE organization_id = '_system' AND key IN ('sends.all', 'ai.run')`;
  });

  beforeEach(async () => {
    ligar();
    cena = await montar();
  });

  /** Envios ainda segurando a trava: um teste que falha no meio não deixa a transação aberta. */
  let abertos: Array<() => void> = [];
  afterEach(() => {
    for (const s of abertos) s();
    abertos = [];
    ligar();
  });

  after(async () => {
    for (const k of CHAVES) {
      if (orig[k] === undefined) delete process.env[k];
      else process.env[k] = orig[k];
    }
    if (!prisma) return;
    for (const r of chavesAntes) {
      await prisma.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES ('_system', ${r.key}, ${JSON.stringify(r.value)}::jsonb, now())
        ON CONFLICT DO NOTHING`;
    }
    const pre = `${f.prefixo}%`;
    await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
    await prisma.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM knowledge_items WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM inbound_items WHERE client_id LIKE ${pre} OR organization_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${pre}`;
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
  async function montar(): Promise<Cena> {
    const c = await f.cliente(org);
    const cli = { id: c.id, organizationId: org.id };
    const n = ++seq;
    const fone = `55119${String(6000000 + n)}1`;
    const conta = `${f.prefixo}-ca-${n}`;
    await prisma.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'whatsapp', ${`78${Date.now()}${n}`}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evogo')`;
    const chip = await f.chip(cli, { status: "CONNECTED", organizationId: org.id, channelAccountId: conta, phone: "5511955550000" });
    const lead = await f.lead(cli, { phone: `+${fone}` });
    await prisma.$executeRaw`
      INSERT INTO knowledge_items (id, organization_id, client_id, title, content, updated_at)
      VALUES (${`${f.prefixo}-kb-${n}`}, ${org.id}, ${cli.id}, 'Horários', 'Seg a sex, 9h às 18h.', now())`;
    const conv = await f.conversa(cli, {
      phone: fone, contactPhone: fone, chipKey: chip.instanceKey, numberId: conta, leadId: lead.id,
      lastInboundAt: new Date(Date.now() - H),
    });
    const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
    return { cli, conv: conv.id, lead: lead.id, fone, usuario: u.id, conta, chip: chip.instanceKey };
  }

  const alvo = (c = cena) => ({ organizationId: c.cli.organizationId, clientId: c.cli.id, conversationId: c.conv });

  async function sugestao(c = cena): Promise<string> {
    const id = `${f.prefixo}-sug-${++seq}`;
    await prisma.$executeRaw`
      INSERT INTO ai_suggestions (id, organization_id, client_id, lead_id, conversation_id, type, input_summary, output, model, input_tokens,
        output_tokens, cost_usd, status, reviewed_by_id, reviewed_at, updated_at)
      VALUES (${id}, ${c.cli.organizationId}, ${c.cli.id}, ${c.lead}, ${c.conv}, 'WHATSAPP_REPLY', '{}', 'Oi! Atendemos de seg a sex.', 'm', 1, 1, 0,
        'APPROVED', ${c.usuario}, now(), now())`;
    return id;
  }

  /**
   * Envio da 6.8/1: confere sob trava e, se pode, grava a mensagem AI. Com `segurar`, a transação fica aberta (com a
   * trava do contato) depois da conferência, enviando ou recusando; `aoConferir` avisa que a trava já é dele.
   */
  async function enviar(c: Cena, sug: string, segurar?: Promise<void>, aoConferir?: (pid: number) => void): Promise<string> {
    return prisma.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      const r = await P.conferirEnvioSobTrava(tx, { ...alvo(c), sugestaoId: sug });
      const code: string = !r.conversa ? "SEM_CONVERSA" : r.veredito.ok ? "ENVIADA" : r.veredito.code;
      if (code === "ENVIADA") {
        await P.gravarMensagemIa(tx, {
          // 6.8/2: o texto vem da sugestão travada (não do chamador)
          id: `${f.prefixo}-ia-${++seq}`, conversationId: c.conv, clientId: c.cli.id, sugestaoId: sug, aprovadoPor: c.usuario,
          status: "QUEUED",
        });
      }
      aoConferir?.(pid);
      if (segurar) await segurar;
      return code;
    }, { timeout: 60_000, maxWait: 60_000 });
  }

  /** O envio confere e fica parado com a trava; `soltar` deixa ele terminar. */
  async function envioSegurando(c = cena) {
    let soltar!: () => void;
    const solto = new Promise<void>((r) => { soltar = r; });
    let conferiu!: (pid: number) => void;
    const conferido = new Promise<number>((r) => { conferiu = r; });
    const envio = enviar(c, await sugestao(c), solto, conferiu);
    abertos.push(soltar);
    const pid = await conferido;
    return { envio, soltar, pid };
  }

  /**
   * Espera até `n` sessões estarem paradas atrás da transação `pid` (pg_blocking_pids), numa trava consultiva ou, com
   * `tipo` null, em qualquer trava. Sem medir tempo: conta voltas. Outras sessões do banco não contam.
   */
  async function esperarBloqueadoPor(pid: number, n = 1, tipo: string | null = "advisory") {
    for (let i = 0; i < 1000; i++) {
      const [r] = await prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(DISTINCT l.pid)::int AS n FROM pg_locks l
        WHERE NOT l.granted AND (${tipo}::text IS NULL OR l.locktype = ${tipo}) AND ${pid}::int = ANY(pg_blocking_pids(l.pid))`;
      if (r.n >= n) return;
      await new Promise((res) => setImmediate(res));
    }
    throw new Error(`não houve ${n} sessão(ões) esperando a transação ${pid}`);
  }

  /** Espera até alguma sessão estar parada atrás de outra que, por sua vez, espera a transação `pid` (A → B → pid). */
  async function esperarBloqueadoIndireto(pid: number) {
    for (let i = 0; i < 1000; i++) {
      const [r] = await prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(DISTINCT l.pid)::int AS n FROM pg_locks l
        WHERE NOT l.granted AND EXISTS (SELECT 1 FROM unnest(pg_blocking_pids(l.pid)) b WHERE ${pid}::int = ANY(pg_blocking_pids(b)))`;
      if (r.n >= 1) return;
      await new Promise((res) => setImmediate(res));
    }
    throw new Error(`ninguém ficou esperando quem espera a transação ${pid}`);
  }

  /** Outra conversa do mesmo cliente, chip e número, com o telefone `fone` (só dígitos). */
  async function outraConversa(c: Cena, fone: string, leadId: string | null): Promise<Cena> {
    const conv = await f.conversa(c.cli, {
      phone: fone, contactPhone: fone, chipKey: c.chip, numberId: c.conta, leadId, lastInboundAt: new Date(Date.now() - H),
    });
    return { ...c, conv: conv.id, fone };
  }

  const mensagensIa = async (c = cena) => (await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM chat_messages WHERE conversation_id = ${c.conv} AND sender = 'AI'`)[0].n;

  const supressoesAtivas = async (c = cena) => (await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM contact_suppressions
    WHERE organization_id = ${c.cli.organizationId} AND channel = 'whatsapp' AND revoked_at IS NULL
      AND contact_hash = ${S.contactHash("whatsapp", contactKey(c.fone)!)}`)[0].n;

  async function suprimir(c: Cena, escopo: "client" | "organization"): Promise<string> {
    await S.recordSuppression(prisma, {
      channel: "whatsapp", scope: escopo, clientId: escopo === "client" ? c.cli.id : null, organizationId: c.cli.organizationId,
      contactKey: contactKey(c.fone)!, origin: "manual", sourceItemId: null,
    });
    const [r] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM contact_suppressions WHERE organization_id = ${c.cli.organizationId} AND scope = ${escopo}
        AND contact_hash = ${S.contactHash("whatsapp", contactKey(c.fone)!)} AND revoked_at IS NULL`;
    return r.id;
  }

  test("entrada antiga (registrarSaidaWhatsapp): espera o envio, grava depois e o envio seguinte recusa", async () => {
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "1";
    const { registrarSaidaWhatsapp } = await import("./optout.js");
    const { envio, soltar, pid } = await envioSegurando();
    const saida = registrarSaidaWhatsapp(prisma, { clientId: cena.cli.id, phone: `+${cena.fone}`, texto: "SAIR" });
    await esperarBloqueadoPor(pid);
    assert.equal(await supressoesAtivas(), 0, "a supressão não grava enquanto o envio segura a trava");
    soltar();
    const [r, s] = await Promise.all([envio, saida]);
    assert.equal(r, "ENVIADA");
    assert.deepEqual(s, { gravada: true });
    assert.equal(await mensagensIa(), 1);
    assert.equal(await supressoesAtivas(), 1);
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO");
    assert.equal(await mensagensIa(), 1);
  });

  test("opt-out manual do CRM (atualizarLead): espera o envio, grava depois e o envio seguinte recusa", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    const { envio, soltar, pid } = await envioSegurando();
    const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    await esperarBloqueadoPor(pid);
    const [antes] = await prisma.$queryRaw<Array<{ o: boolean }>>`SELECT whatsapp_opt_out IS TRUE AS o FROM leads WHERE id = ${cena.lead}`;
    assert.equal(antes.o, false, "o opt-out não grava enquanto o envio segura a trava");
    soltar();
    const [r, l] = await Promise.all([envio, crm]);
    assert.equal(r, "ENVIADA");
    assert.equal(l.whatsappOptOut, true);
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO");
    assert.equal(await mensagensIa(), 1);
  });

  test("CRM: desmarcar o opt-out e trocar o telefone também esperam o envio", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    await prisma.$executeRaw`UPDATE leads SET whatsapp_opt_out = true, whatsapp_opt_out_at = now() WHERE id = ${cena.lead}`;
    {
      const { envio, soltar, pid } = await envioSegurando();
      const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: false, whatsappOptOutAt: null });
      await esperarBloqueadoPor(pid);
      soltar();
      const [r, l] = await Promise.all([envio, crm]);
      assert.equal(r, "DESCADASTRADO", "o envio conferiu antes: ainda com o opt-out");
      assert.equal(l.whatsappOptOut, false);
    }
    assert.equal(await enviar(cena, await sugestao()), "ENVIADA");
    {
      const { envio, soltar, pid } = await envioSegurando();
      const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { phone: "+5511988887771" });
      await esperarBloqueadoPor(pid);
      soltar();
      const [r, l] = await Promise.all([envio, crm]);
      assert.equal(r, "ENVIADA");
      assert.equal(l.phone, "+5511988887771");
    }
    // nome sozinho não mexe no descadastro: não trava (o envio segurando não o segura)
    const { envio, soltar } = await envioSegurando();
    const l = await atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { name: "Outro nome" });
    assert.equal(l.name, "Outro nome");
    soltar();
    assert.equal(await envio, "ENVIADA");
  });

  const optoutDoLead = async (c = cena) => (await prisma.$queryRaw<Array<{ o: boolean }>>`
    SELECT whatsapp_opt_out IS TRUE AS o FROM leads WHERE id = ${c.lead}`)[0].o;

  test("B1: telefone do lead trocado A→B e depois opt-out: trava o telefone da conversa (A) e espera o envio", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    await atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { phone: "+5511988886661" });
    // a conversa continua com o telefone antigo A, ligada ao lead
    const { envio, soltar, pid } = await envioSegurando();
    const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    await esperarBloqueadoPor(pid);
    assert.equal(await optoutDoLead(), false, "o opt-out não grava enquanto o envio segura A");
    soltar();
    const [r, l] = await Promise.all([envio, crm]);
    assert.equal(r, "ENVIADA");
    assert.equal(l.whatsappOptOut, true);
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO", "o portão vê o opt-out pelo lead_id da conversa");
  });

  test("B1: lead sem telefone e depois opt-out: ainda trava o telefone da conversa ligada ao lead", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    await atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { phone: "" });
    const { envio, soltar, pid } = await envioSegurando();
    const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    await esperarBloqueadoPor(pid);
    assert.equal(await optoutDoLead(), false);
    soltar();
    const [r, l] = await Promise.all([envio, crm]);
    assert.equal(r, "ENVIADA");
    assert.equal(l.whatsappOptOut, true);
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO");
  });

  test("B1: outro lead do cliente com o telefone da conversa: o opt-out dele também espera o envio", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    const outro = await f.lead({ id: cena.cli.id }, { phone: `+${cena.fone}` });
    const { envio, soltar, pid } = await envioSegurando();
    const crm = atualizarLead(prisma, { id: outro.id, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    await esperarBloqueadoPor(pid);
    soltar();
    const [r] = await Promise.all([envio, crm]);
    assert.equal(r, "ENVIADA");
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO");
  });

  test("B1 rev2: vínculo de conversa ao lead durante o opt-out do CRM espera o CRM (cliente, lead FOR SHARE, conversa)", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    const { atualizarConversaComVinculo } = await import("./vinculoLead.js");
    // L passa a ter o telefone B (com a conversa W ligada); a conversa V (telefone A) fica sem lead
    const foneB = "5511977776661";
    await prisma.$executeRaw`UPDATE leads SET phone = ${`+${foneB}`} WHERE id = ${cena.lead}`;
    await prisma.$executeRaw`UPDATE chat_conversations SET lead_id = NULL WHERE id = ${cena.conv}`;
    const w = await outraConversa(cena, foneB, cena.lead);
    // o envio em W segura T(B); o CRM trava o lead, lê as conversas (V ainda sem lead) e para em T(B)
    const { envio, soltar, pid } = await envioSegurando(w);
    const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    await esperarBloqueadoPor(pid);
    // o vínculo de V a L chega entre a leitura das conversas e o UPDATE do CRM: tem de esperar o CRM
    const vinculo = atualizarConversaComVinculo(prisma, { clientId: cena.cli.id, conversationId: cena.conv, patch: { leadId: cena.lead } });
    await esperarBloqueadoIndireto(pid);
    soltar();
    const [r, l, v] = await Promise.all([envio, crm, vinculo]);
    assert.equal(r, "ENVIADA");
    assert.equal(l.whatsappOptOut, true);
    assert.equal(v?.leadId, cena.lead);
    // V agora é do lead com opt-out: o envio em V recusa
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO");
  });

  test("B1 rev2: conversa ligada com phone vazio usa contact_phone, como o portão", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    await prisma.$executeRaw`UPDATE leads SET phone = '+5511977775551' WHERE id = ${cena.lead}`;
    await prisma.$executeRaw`UPDATE chat_conversations SET phone = '' WHERE id = ${cena.conv}`;
    const { envio, soltar, pid } = await envioSegurando();
    const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    await esperarBloqueadoPor(pid);
    assert.equal(await optoutDoLead(), false);
    soltar();
    const [r] = await Promise.all([envio, crm]);
    assert.equal(r, "ENVIADA");
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO");
  });

  test("B1 rev2: número internacional legado (conversa 00…, lead sem +): o CRM aplica o predicado do portão", async () => {
    const { atualizarLead } = await import("../crm/optoutLead.js");
    await prisma.$executeRaw`UPDATE chat_conversations SET phone = '0014155552671', contact_phone = '0014155552671', lead_id = NULL WHERE id = ${cena.conv}`;
    await prisma.$executeRaw`UPDATE leads SET phone = '14155552671' WHERE id = ${cena.lead}`;
    const { envio, soltar, pid } = await envioSegurando();
    const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    await esperarBloqueadoPor(pid);
    assert.equal(await optoutDoLead(), false);
    soltar();
    const [r] = await Promise.all([envio, crm]);
    assert.equal(r, "ENVIADA");
    assert.equal(await enviar(cena, await sugestao()), "DESCADASTRADO", "o portão acha o lead pelo telefone legado");
  });

  test("B2: offboarding com o cliente FOR UPDATE: CRM e SAIR esperam no cliente sem segurar lead nem contato", async () => {
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "1";
    const { atualizarLead } = await import("../crm/optoutLead.js");
    const { registrarSaidaWhatsapp } = await import("./optout.js");
    const chaveT = `optout_wa:${cena.cli.id}:${S.contactHash("whatsapp", contactKey(cena.fone)!)}`;
    let soltar!: () => void;
    const solto = new Promise<void>((r) => { soltar = r; });
    abertos.push(soltar);
    let pronto!: (pid: number) => void;
    const travou = new Promise<number>((r) => { pronto = r; });
    let livres: { lead: boolean; contato: boolean } | null = null;
    // começo do offboarding (eraseClientData): cliente FOR UPDATE; depois quer o lead e confere o contato
    const off = prisma.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$executeRaw`SELECT id FROM clients WHERE id = ${cena.cli.id} FOR UPDATE`;
      pronto(pid);
      await solto;
      const lead = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM leads WHERE id = ${cena.lead} FOR UPDATE NOWAIT`
        .then(() => true, () => false);
      const [t] = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtextextended(${chaveT}, 0)) AS ok`;
      livres = { lead, contato: t.ok };
    }, { timeout: 60_000, maxWait: 60_000 });
    const pid = await travou;
    const crm = atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() });
    const sair = registrarSaidaWhatsapp(prisma, { clientId: cena.cli.id, phone: `+${cena.fone}`, texto: "SAIR" });
    await esperarBloqueadoPor(pid, 2, null);
    soltar();
    await off;
    assert.deepEqual(livres, { lead: true, contato: true }, "sem aresta de volta: o offboarding pega o lead e o contato");
    const [l, s2] = await Promise.all([crm, sair]);
    assert.equal(l.whatsappOptOut, true);
    assert.deepEqual(s2, { gravada: true });
  });

  test("B3: sem APP_ENCRYPTION_KEY, opt-out e telefone recusam e desfazem; nome segue", async () => {
    const { atualizarLead, ChaveDescadastroAusente } = await import("../crm/optoutLead.js");
    delete process.env.APP_ENCRYPTION_KEY;
    await assert.rejects(
      atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { whatsappOptOut: true, whatsappOptOutAt: new Date() }),
      ChaveDescadastroAusente,
    );
    await assert.rejects(atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { phone: "+5511988885551" }), /Chave de proteção/);
    const [l] = await prisma.$queryRaw<Array<{ o: boolean; phone: string }>>`
      SELECT whatsapp_opt_out IS TRUE AS o, phone FROM leads WHERE id = ${cena.lead}`;
    assert.deepEqual(l, { o: false, phone: `+${cena.fone}` });
    const n = await atualizarLead(prisma, { id: cena.lead, clientId: cena.cli.id }, { name: "Sem chave" });
    assert.equal(n.name, "Sem chave");
  });

  test("revogação por contato no cliente: espera o envio; o envio seguinte vê o contato de volta", async () => {
    await suprimir(cena, "client");
    const { envio, soltar, pid } = await envioSegurando();
    const rev = S.revokeSuppression(prisma, {
      target: { by: "contact", channel: "whatsapp", scope: "client", organizationId: org.id, clientId: cena.cli.id, contactKey: contactKey(cena.fone)! },
      actorUserId: cena.usuario, actorRole: "OWNER", reason: "pediu por escrito",
    });
    await esperarBloqueadoPor(pid);
    assert.equal(await supressoesAtivas(), 1, "a revogação não grava enquanto o envio segura a trava");
    soltar();
    const [r, v] = await Promise.all([envio, rev]);
    assert.equal(r, "DESCADASTRADO");
    assert.equal(v.status, "revoked");
    assert.equal(await supressoesAtivas(), 0);
    assert.equal(await enviar(cena, await sugestao()), "ENVIADA");
  });

  test("revogação por contato na organização: espera a trava org: do envio", async () => {
    await suprimir(cena, "organization");
    const { envio, soltar, pid } = await envioSegurando();
    const rev = S.revokeSuppression(prisma, {
      target: { by: "contact", channel: "whatsapp", scope: "organization", organizationId: org.id, clientId: null, contactKey: contactKey(cena.fone)! },
      actorUserId: cena.usuario, actorRole: "OWNER", reason: "pediu por escrito",
    });
    await esperarBloqueadoPor(pid);
    assert.equal(await supressoesAtivas(), 1);
    soltar();
    const [r, v] = await Promise.all([envio, rev]);
    assert.equal(r, "DESCADASTRADO");
    assert.equal(v.status, "revoked");
    assert.equal(await enviar(cena, await sugestao()), "ENVIADA");
  });

  test("revogação por id: trava o contato da linha antes de travar a linha", async () => {
    const id = await suprimir(cena, "client");
    const { envio, soltar, pid } = await envioSegurando();
    const rev = S.revokeSuppression(prisma, {
      target: { by: "id", suppressionId: id, organizationId: org.id, channel: "whatsapp" },
      actorUserId: cena.usuario, actorRole: "OWNER", reason: "pediu por escrito",
    });
    await esperarBloqueadoPor(pid);
    assert.equal(await supressoesAtivas(), 1);
    soltar();
    const [r, v] = await Promise.all([envio, rev]);
    assert.equal(r, "DESCADASTRADO");
    assert.equal(v.status, "revoked");
    assert.equal(await enviar(cena, await sugestao()), "ENVIADA");
    // repetir por id não trava em nada novo e continua idempotente
    const deNovo = await S.revokeSuppression(prisma, {
      target: { by: "id", suppressionId: id, organizationId: org.id, channel: "whatsapp" },
      actorUserId: cena.usuario, actorRole: "OWNER", reason: "pediu por escrito",
    });
    assert.equal(deNovo.status, "already_revoked");
  });
});
