/**
 * FIX-cloud-sair com banco: SAIR digitado no número oficial da Meta (Cloud API) vira pedido de descadastro,
 * pelo webhook real (assinado) e pelo ciclo de entrada, no chip do cliente pelo número oficial e no mestre,
 * com cada chave ligada e desligada. Webhook repetido não duplica; texto comum não descadastra; a gravação no
 * mestre e no descadastro direto do cliente espera a trava consultiva do contato (travar()). Nada vai à Meta.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const KEYS = [
  "WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_SUPPRESSION_REVOKE_ENABLED", "WHATSAPP_OPTOUT_DIRECT_ENABLED",
  "WHATSAPP_MASTER_REPLIES_ENABLED", "WHATSAPP_INBOUND_CYCLE_ENABLED", "WHATSAPP_CLOUD_WEBHOOK_ENABLED",
  "META_APP_SECRET_WHATSAPP", "APP_ENCRYPTION_KEY",
] as const;
const orig = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const SEGREDO = "fixture-secret-fix-cloud-sair";

type Chaves = { supp?: boolean; revoke?: boolean; direto?: boolean; mestre?: boolean };

describe("FIX-cloud-sair com banco: SAIR no número oficial", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  const f = novaFabrica();
  let prisma: typeof import("../../services/db.js").prisma;
  let server: Server;
  let url = "";
  let org: { id: string };
  let cli: { id: string; organizationId: string };
  const contasExt: string[] = [];
  let seq = 0;
  const wamidBase = `${Date.now()}`;

  const chaves = (c: Chaves) => {
    const set = (k: string, v: boolean | undefined) => { if (v) process.env[k] = "1"; else delete process.env[k]; };
    set("WHATSAPP_SUPPRESSIONS_ENABLED", c.supp);
    set("WHATSAPP_SUPPRESSION_REVOKE_ENABLED", c.revoke);
    set("WHATSAPP_OPTOUT_DIRECT_ENABLED", c.direto);
    set("WHATSAPP_MASTER_REPLIES_ENABLED", c.mestre);
  };

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 6).toString("base64");
    process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
    process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
    process.env.META_APP_SECRET_WHATSAPP = SEGREDO;
    ({ prisma } = await import("../../services/db.js"));
    org = await f.organizacao();
    cli = { id: (await f.cliente(org)).id, organizationId: org.id };
    const { createWhatsAppCloudRouter, whatsappCloudDeps, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
    const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
    const app = express();
    app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
    app.use(createWhatsAppCloudRouter(whatsappCloudDeps()));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;
  });

  afterEach(async () => {
    chaves({});
    if (contasExt.length) await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contasExt})`;
  });

  after(async () => {
    for (const k of KEYS) {
      if (orig[k] === undefined) delete process.env[k];
      else process.env[k] = orig[k];
    }
    if (server) await new Promise<void>((r) => server.close(() => r()));
    if (!prisma) return;
    const pre = `${f.prefixo}%`;
    if (contasExt.length) await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contasExt})`;
    await prisma.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ${`%${f.prefixo}%`}`;
    await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
    await prisma.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM tasks WHERE organization_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE channel_account_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
      await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${pre}`;
      await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
    });
    await f.limpar();
    await prisma.$disconnect();
  });

  /** Conta oficial (Cloud): CLIENT do cliente ou MASTER da organização, num WABA próprio. */
  async function conta(scope: "CLIENT" | "MASTER") {
    const n = ++seq;
    const ext = `77${Date.now()}${n}`;
    contasExt.push(ext);
    const id = `${f.prefixo}-cs-${n}`;
    const waba = `${f.prefixo}-waba-${n}`;
    await prisma.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${id}, 'whatsapp', ${ext}, ${scope === "CLIENT" ? cli.id : null}, ${org.id}, ${scope}, 'whatsapp_cloud', 'whatsapp')`;
    await prisma.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, updated_at) VALUES (${`${id}-w`}, ${id}, ${waba}, now())`;
    return { id, ext, waba };
  }

  function corpo(c: { ext: string; waba: string }, de: string, texto: string, wamid: string) {
    return JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: c.waba, changes: [{ field: "messages", value: {
        messaging_product: "whatsapp",
        metadata: { phone_number_id: c.ext, display_phone_number: "5511900000000" },
        contacts: [{ wa_id: de, profile: { name: "Contato" } }],
        messages: [{ id: wamid, from: de, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: texto } }],
      } }] }],
    });
  }

  /** POST assinado no webhook real; devolve o wamid usado. */
  async function postar(c: { ext: string; waba: string }, de: string, texto: string, wamid = `wamid.CS${wamidBase}${++seq}`) {
    const body = corpo(c, de, texto, wamid);
    const sig = "sha256=" + createHmac("sha256", SEGREDO).update(body).digest("hex");
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body });
    assert.equal(r.status, 200);
    return wamid;
  }

  const itens = (c: { ext: string }, wamid: string) => prisma.$queryRaw<Array<{
    id: bigint; kind: string; state: string; optout_candidate: boolean; last_error: string | null; scope: string;
  }>>`SELECT id, kind, state, optout_candidate, last_error, scope FROM inbound_items
      WHERE external_account_id = ${c.ext} AND dedupe_key = ${`message:${wamid}`} ORDER BY id`;

  async function ciclo() {
    const { runInboundCycleOnce } = await import("./inbound.cycle.js");
    const { processarItemWhatsapp } = await import("../whatsapp/entradaMensagem.js");
    await runInboundCycleOnce({ db: prisma, now: new Date(), batch: 500, perAccount: 50, limparCorpos: false,
      handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
  }

  const supressoes = async (fone: string, escopo: "client" | "organization") => {
    const { contactHash } = await import("./suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    const h = contactHash("whatsapp", contactKey(`+${fone}`)!);
    return escopo === "client"
      ? prisma.$queryRaw<Array<{ origin: string; source_item_id: bigint | null }>>`
          SELECT origin, source_item_id FROM contact_suppressions WHERE channel = 'whatsapp' AND scope = 'client' AND client_id = ${cli.id} AND contact_hash = ${h}`
      : prisma.$queryRaw<Array<{ origin: string; source_item_id: bigint | null }>>`
          SELECT origin, source_item_id FROM contact_suppressions WHERE channel = 'whatsapp' AND scope = 'organization' AND organization_id = ${org.id} AND contact_hash = ${h}`;
  };

  async function fila(conta: string, fone: string): Promise<string> {
    const id = `${f.prefixo}-q-${++seq}`;
    await prisma.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, status,
        next_attempt_at, expires_at, created_at, channel_account_id)
      VALUES (${id}, ${cli.id}, 'x', 'LAUNCH_MESSAGE', ${`src-${seq}`}, ${fone}, 'CONTACT', 'oi', 'PENDING', now(), now() + interval '6 hours', now(), ${conta})`;
    return id;
  }
  const statusDe = async (id: string) => (await prisma.$queryRaw<Array<{ status: string }>>`SELECT status FROM whatsapp_outbox WHERE id = ${id}`)[0]?.status;

  let fones = 0;
  const fone = () => `55119444${String(++fones).padStart(5, "0")}`;

  // ---- chip do cliente pelo número oficial ----

  test("cliente, SUPPRESSIONS ligada e REVOKE desligada: SAIR, sair, Parar, CANCELAR. e 'Sair!' descadastram direto, sem virar mensagem", async () => {
    const c = await conta("CLIENT");
    for (const texto of ["SAIR", "sair", "Parar", "CANCELAR.", "Sair!", "  parar  "]) {
      chaves({ supp: true, direto: true });
      const de = fone();
      const q = await fila(c.id, de);
      const w = await postar(c, de, texto);
      const [it] = await itens(c, w);
      assert.equal(it.optout_candidate, true, texto);
      assert.equal(it.kind, "message", texto);
      await ciclo();
      const [fim] = await itens(c, w);
      assert.deepEqual([fim.state, fim.last_error], ["feito", "optout:direto"], texto);
      const s = await supressoes(de, "client");
      assert.equal(s.length, 1, texto);
      assert.equal(s[0].source_item_id, it.id);
      assert.equal(await statusDe(q), "SKIPPED", `${texto}: a fila do contato é cancelada (1.10b-2)`);
    }
    const msgs = await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM chat_messages WHERE client_id = ${cli.id}`;
    assert.equal(msgs[0].n, 0, "SAIR consumido não vira mensagem na conversa");
  });

  test("cliente, chave da 1.10b-2 desligada: descadastra direto e não mexe na fila", async () => {
    chaves({ supp: true });
    const c = await conta("CLIENT");
    const de = fone();
    const q = await fila(c.id, de);
    const w = await postar(c, de, "SAIR");
    await ciclo();
    assert.deepEqual((await itens(c, w)).map((i) => [i.state, i.last_error]), [["feito", "optout:direto"]]);
    assert.equal((await supressoes(de, "client")).length, 1);
    assert.equal(await statusDe(q), "PENDING");
  });

  test("cliente, SUPPRESSIONS desligada: o SAIR fica marcado e adiado (não se perde), sem descadastro", async () => {
    chaves({});
    const c = await conta("CLIENT");
    const de = fone();
    const w = await postar(c, de, "SAIR");
    await ciclo();
    const [it] = await itens(c, w);
    assert.equal(it.optout_candidate, true);
    assert.deepEqual([it.state, it.last_error], ["ignorado", "adiado:optout"]);
    assert.equal((await supressoes(de, "client")).length, 0);
  });

  test("cliente, 1.10b-1 ligada (com e sem 1.10b-2): SAIR pergunta pela conta oficial; SIM pelo webhook descadastra", async () => {
    for (const direto of [false, true]) {
      chaves({ supp: true, revoke: true, direto });
      const c = await conta("CLIENT");
      const de = fone();
      const w1 = await postar(c, de, "SAIR");
      await ciclo();
      assert.deepEqual((await itens(c, w1)).map((i) => [i.optout_candidate, i.state]), [[true, "feito"]]);
      const perguntas = await prisma.$queryRaw<Array<{ source_type: string; channel_account_id: string }>>`
        SELECT source_type, channel_account_id FROM whatsapp_outbox WHERE client_id = ${cli.id} AND recipient = ${de} ORDER BY created_at`;
      assert.deepEqual(perguntas.map((p) => [p.source_type, p.channel_account_id]), [["OPTOUT_ASK", c.id]], `direto=${direto}`);
      assert.equal((await supressoes(de, "client")).length, 0, "SAIR só pergunta (D27)");
      const w2 = await postar(c, de, "Sim");
      const [sim] = await itens(c, w2);
      assert.equal(sim.kind, "message_sim");
      assert.equal(sim.optout_candidate, false);
      await ciclo();
      assert.equal((await supressoes(de, "client")).length, 1, `direto=${direto}: SIM descadastra`);
      const prontos = await prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM whatsapp_outbox WHERE client_id = ${cli.id} AND recipient = ${de} AND source_type = 'OPTOUT_DONE'`;
      assert.equal(prontos[0].n, 1);
    }
  });

  test("cliente: webhook repetido não duplica item, descadastro nem pergunta", async () => {
    const c = await conta("CLIENT");
    // direto
    chaves({ supp: true, direto: true });
    const a = fone();
    const wa = await postar(c, a, "SAIR");
    await postar(c, a, "SAIR", wa);
    await ciclo();
    await postar(c, a, "SAIR", wa);
    await ciclo();
    assert.equal((await itens(c, wa)).length, 1);
    assert.equal((await supressoes(a, "client")).length, 1);
    // com pergunta
    chaves({ supp: true, revoke: true, direto: true });
    const b = fone();
    const wb = await postar(c, b, "PARAR");
    await postar(c, b, "PARAR", wb);
    await ciclo();
    await postar(c, b, "PARAR", wb);
    await ciclo();
    assert.equal((await itens(c, wb)).length, 1);
    const ask = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM whatsapp_outbox WHERE client_id = ${cli.id} AND recipient = ${b} AND source_type = 'OPTOUT_ASK'`;
    assert.equal(ask[0].n, 1);
  });

  test("cliente: texto comum não descadastra, com qualquer chave", async () => {
    const c = await conta("CLIENT");
    for (const k of [{}, { supp: true }, { supp: true, direto: true }, { supp: true, revoke: true, direto: true }] as Chaves[]) {
      chaves(k);
      for (const texto of ["quero sair", "Oi, tudo bem?", "sair agora", "parar de receber", "sairr", "Parar promoções", ""]) {
        const de = fone();
        const w = await postar(c, de, texto);
        const [it] = await itens(c, w);
        assert.equal(it.optout_candidate, false, `${JSON.stringify(k)} ${texto}`);
        assert.equal(it.kind, "message");
        await ciclo();
        assert.equal((await supressoes(de, "client")).length, 0, `${JSON.stringify(k)} ${texto}`);
      }
    }
  });

  // ---- número mestre ----

  test("mestre, V3.17 e 1.10b-2 desligadas: SAIR fica 'adiado:optout_mestre' marcado (pendente, não se perde)", async () => {
    for (const k of [{}, { supp: true }, { supp: true, revoke: true }] as Chaves[]) {
      chaves(k);
      const m = await conta("MASTER");
      const de = fone();
      const w = await postar(m, de, "SAIR");
      await ciclo();
      const [it] = await itens(m, w);
      assert.equal(it.scope, "MASTER");
      assert.equal(it.optout_candidate, true);
      assert.deepEqual([it.state, it.last_error], ["ignorado", "adiado:optout_mestre"], JSON.stringify(k));
      assert.equal((await supressoes(de, "organization")).length, 0);
    }
  });

  test("mestre, V3.17 desligada e 1.10b-2 ligada: SAIR descadastra a organização direto (D28), cancela a fila, sem tarefa; repetido não duplica", async () => {
    const m = await conta("MASTER");
    const chip = await conta("CLIENT");
    for (const texto of ["SAIR", "sair", "Parar", "cancelar"]) {
      chaves({ supp: true, direto: true });
      const de = fone();
      const q = await fila(chip.id, de);
      const w = await postar(m, de, texto);
      await ciclo();
      await postar(m, de, texto, w);
      await ciclo();
      const its = await itens(m, w);
      assert.equal(its.length, 1);
      assert.deepEqual([its[0].kind, its[0].state, its[0].last_error], ["message", "feito", "optout:mestre_direto"], texto);
      const s = await supressoes(de, "organization");
      assert.equal(s.length, 1, texto);
      assert.equal(s[0].source_item_id, its[0].id);
      assert.equal(await statusDe(q), "SKIPPED");
    }
    const t = await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM tasks WHERE organization_id = ${org.id}`;
    assert.equal(t[0].n, 0, "sem a V3.17 não abre tarefa");
  });

  test("mestre, V3.17 ligada: SAIR pelo webhook grava a organização e abre a tarefa, com ou sem a 1.10b-2; repetido não duplica", async () => {
    for (const direto of [false, true]) {
      chaves({ supp: true, mestre: true, direto });
      const m = await conta("MASTER");
      const de = fone();
      const w = await postar(m, de, "SAIR");
      await ciclo();
      await postar(m, de, "SAIR", w);
      await ciclo();
      const its = await itens(m, w);
      assert.deepEqual(its.map((i) => [i.optout_candidate, i.state]), [[true, "feito"]]);
      assert.equal((await supressoes(de, "organization")).length, 1, `direto=${direto}`);
    }
    const t = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM tasks WHERE organization_id = ${org.id} AND source_ref = ${`master-optout:${org.id}`} AND deleted_at IS NULL`;
    assert.equal(t[0].n, 1);
  });

  test("mestre: texto comum, SIM e ENTRAR não descadastram e o item continua 'message'", async () => {
    const m = await conta("MASTER");
    for (const k of [{ supp: true, direto: true }, { supp: true, revoke: true, direto: true }, { supp: true, revoke: true, direto: true, mestre: true }] as Chaves[]) {
      chaves(k);
      for (const texto of ["Oi", "SIM", "ENTRAR", "quero sair"]) {
        const de = fone();
        const w = await postar(m, de, texto);
        const [it] = await itens(m, w);
        assert.deepEqual([it.kind, it.optout_candidate], ["message", false], `${JSON.stringify(k)} ${texto}`);
        await ciclo();
        assert.equal((await supressoes(de, "organization")).length, 0);
        const [fim] = await itens(m, w);
        assert.notEqual(fim.last_error, "optout:mestre_direto");
      }
    }
  });

  // ---- travas ----

  /** Espera alguém na fila da trava consultiva (pg_locks, sem medir tempo), ou a gravação terminar sem esperar. */
  async function esperarTravaPedida(terminou: () => boolean) {
    for (;;) {
      if (terminou()) return;
      const [r] = await prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
      if (r.n > 0) return;
      await new Promise((res) => setImmediate(res));
    }
  }

  test("mestre: gravarSaidaMestre espera a trava org:<id> do contato antes de gravar", async () => {
    chaves({ supp: true, direto: true });
    const { gravarSaidaMestre } = await import("./masterReplies.js");
    const { travar } = await import("../whatsapp/descadastroConfirmacao.js");
    const { contactHash } = await import("./suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    const m = await conta("MASTER");
    const de = fone();
    const [it] = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, organization_id, scope, kind, dedupe_key, state, optout_candidate)
      VALUES ('whatsapp', ${m.id}, ${m.ext}, ${de}, ${org.id}, 'MASTER', 'message', ${`message:LK${++seq}`}, 'feito', true) RETURNING id`;
    let soltar!: () => void;
    const segurando = new Promise<void>((r) => { soltar = r; });
    let travou!: () => void;
    const travada = new Promise<void>((r) => { travou = r; });
    const dono = prisma.$transaction(async (tx) => {
      await travar(tx, `org:${org.id}`, contactHash("whatsapp", contactKey(de)!));
      travou();
      await segurando;
    }, { timeout: 600_000 });
    await travada;
    let terminou = false;
    const gravando = gravarSaidaMestre(prisma, { itemId: it.id, organizationId: org.id, sender: de }).then((r) => { terminou = true; return r; });
    await esperarTravaPedida(() => terminou);
    const naoEsperou = terminou;
    if (naoEsperou) soltar();
    assert.equal(naoEsperou, false, "a gravação tem de esperar a trava org:<id>");
    assert.equal((await supressoes(de, "organization")).length, 0, "nada gravado enquanto a trava está com outro");
    soltar();
    await dono;
    assert.deepEqual(await gravando, { gravada: true });
    assert.equal((await supressoes(de, "organization")).length, 1);
  });

  test("cliente: descadastro direto (1.9-boot) espera a trava do contato no cliente", async () => {
    chaves({ supp: true, direto: true });
    const { registrarSaidaDiretaWhatsapp } = await import("../whatsapp/optout.js");
    const { travar } = await import("../whatsapp/descadastroConfirmacao.js");
    const { contactHash } = await import("./suppressions.js");
    const { contactKey } = await import("../../utils/phone.js");
    const c = await conta("CLIENT");
    const de = fone();
    const chave = contactKey(`+${de}`)!;
    const [it] = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, state, optout_candidate)
      VALUES ('whatsapp', ${c.id}, ${c.ext}, ${de}, ${cli.id}, ${org.id}, 'CLIENT', 'message', ${`message:LK${++seq}`}, 'feito', true) RETURNING id`;
    let soltar!: () => void;
    const segurando = new Promise<void>((r) => { soltar = r; });
    let travou!: () => void;
    const travada = new Promise<void>((r) => { travou = r; });
    const dono = prisma.$transaction(async (tx) => {
      await travar(tx, cli.id, contactHash("whatsapp", chave));
      travou();
      await segurando;
    }, { timeout: 600_000 });
    await travada;
    let terminou = false;
    const gravando = registrarSaidaDiretaWhatsapp(prisma, { clientId: cli.id, organizationId: org.id, chave, itemId: String(it.id), telefone: de })
      .then((r) => { terminou = true; return r; });
    await esperarTravaPedida(() => terminou);
    const naoEsperou = terminou;
    if (naoEsperou) soltar();
    assert.equal(naoEsperou, false, "a gravação tem de esperar a trava do contato");
    assert.equal((await supressoes(de, "client")).length, 0);
    soltar();
    await dono;
    assert.equal((await gravando).gravada, true);
    assert.equal((await supressoes(de, "client")).length, 1);
  });
});
