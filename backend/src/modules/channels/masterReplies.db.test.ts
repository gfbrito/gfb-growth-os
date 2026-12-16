/**
 * V3.17 (1B.11): respostas ao número mestre com banco real (Postgres descartável).
 * Prova:
 * - Chave desligada: item MASTER fica ignorado, zero conversa, zero tarefa, zero supressão.
 * - Chave ligada + resposta comum: não chama handler de atendimento, zero chat_conversations,
 *   cria 1 tarefa interna da agência (idempotente), item vira feito.
 * - Chave ligada + SAIR: grava supressão organizacional (D28 provisória conservadora),
 *   bloqueia isOptedOut em todos os clientes da organização e não afeta outra organização.
 * - listMasterReplies lista apenas as respostas da organização.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");

const f = enabled ? novaFabrica() : null;
const eventos: bigint[] = [];
const tarefasRefs: string[] = [];

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

const cycle = () => import("./inbound.cycle.js");
const master = () => import("./masterReplies.js");
const gate = () => import("../whatsapp/sendGate.js");

let seq = 0;

afterEach(async () => {
  delete process.env.WHATSAPP_MASTER_REPLIES_ENABLED;
  delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  if (!enabled) return;
  (await cycle()).resetInboundHandlersForTest();
});

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id LIKE ${`${f.prefixo}%`}`;
  if (eventos.length) {
    await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos.map(String)}::bigint[])`;
  }
  if (tarefasRefs.length) {
    await p.task.deleteMany({ where: { sourceRef: { in: tarefasRefs } } });
  }
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${`${f.prefixo}%`}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await f.limpar();
  await p.$disconnect();
});

async function inserirMensagemMestre(opts: {
  orgId: string;
  ext: string;
  sender: string;
  wamid: string;
  texto: string;
}): Promise<string> {
  const p = await db();
  const body = {
    object: "whatsapp_business_account",
    entry: [{
      id: "waba-master-test",
      changes: [{
        field: "messages",
        value: {
          metadata: { phone_number_id: opts.ext },
          messages: [{ id: opts.wamid, from: opts.sender, type: "text", text: { body: opts.texto } }],
        },
      }],
    }],
  };
  const [ev] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes)
    VALUES ('whatsapp', 'whatsapp_cloud', ${JSON.stringify(body)}::jsonb, 128)
    RETURNING id`;
  eventos.push(ev.id);
  const [it] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (event_id, channel, external_account_id, sender_external_id, organization_id, scope, kind, dedupe_key, state)
    VALUES (${ev.id}, 'whatsapp', ${opts.ext}, ${opts.sender}, ${opts.orgId}, 'MASTER', 'message', ${`message:${opts.wamid}`}, 'recebido')
    RETURNING id`;
  return String(it.id);
}

test("chave desligada: resposta ao mestre fica ignorada, zero tarefa e zero conversa", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const ext = `${f!.prefixo}-m-off-${++seq}`;
  const id = await inserirMensagemMestre({
    orgId: cli.organizationId,
    ext,
    sender: "5511981110001",
    wamid: `wamid.${f!.prefixo}.${seq}`,
    texto: "SAIR",
  });
  let handlerChamadas = 0;
  const c = await cycle();
  c.registerInboundHandler("whatsapp", async () => { handlerChamadas++; return "feito"; });

  await c.runInboundCycleOnce({ db: p, now: new Date() });

  assert.equal(handlerChamadas, 0);
  const [row] = await p.$queryRaw<Array<{ state: string }>>`SELECT state FROM inbound_items WHERE id = ${BigInt(id)}`;
  assert.equal(row.state, "ignorado");
  const tasks = await p.task.findMany({ where: { organizationId: cli.organizationId, source: "SYSTEM" } });
  assert.equal(tasks.length, 0);
  const convs = await p.chatConversation.count({ where: { clientId: cli.id } });
  assert.equal(convs, 0);
});

test("chave ligada + resposta normal: não cria conversa, abre 1 tarefa interna idempotente", { skip }, async () => {
  process.env.WHATSAPP_MASTER_REPLIES_ENABLED = "1";
  const p = await db();
  const cli = await f!.cliente();
  const ext = `${f!.prefixo}-m-ok-${++seq}`;
  const ref = `master-reply:${cli.organizationId}`;
  tarefasRefs.push(ref);

  const id1 = await inserirMensagemMestre({
    orgId: cli.organizationId,
    ext,
    sender: "5511981110002",
    wamid: `wamid.${f!.prefixo}.${++seq}`,
    texto: "Oi, recebi o aviso de lead",
  });
  const id2 = await inserirMensagemMestre({
    orgId: cli.organizationId,
    ext,
    sender: "5511981110003",
    wamid: `wamid.${f!.prefixo}.${++seq}`,
    texto: "Outra dúvida aqui",
  });

  let handlerChamadas = 0;
  const c = await cycle();
  c.registerInboundHandler("whatsapp", async () => { handlerChamadas++; return "feito"; });

  await c.runInboundCycleOnce({ db: p, now: new Date() });

  assert.equal(handlerChamadas, 0, "mestre nunca entra no processador de atendimento");
  const states = await p.$queryRaw<Array<{ id: bigint; state: string }>>`
    SELECT id, state FROM inbound_items WHERE id = ANY(${[id1, id2]}::bigint[]) ORDER BY id`;
  assert.deepEqual(states.map((s) => s.state), ["feito", "feito"]);

  const convs = await p.chatConversation.count({ where: { clientId: cli.id } });
  assert.equal(convs, 0, "resposta ao mestre nunca cria conversa de cliente");

  const tasks = await p.task.findMany({ where: { sourceRef: ref, deletedAt: null } });
  assert.equal(tasks.length, 1, "duas respostas mantêm 1 tarefa aberta (idempotente)");
  assert.equal(tasks[0].clientId, null);
  assert.equal(tasks[0].organizationId, cli.organizationId);
  assert.equal(tasks[0].visibility, "INTERNAL");
  assert.equal(tasks[0].source, "SYSTEM");
  assert.ok(tasks[0].descriptionMarkdown?.includes((await master()).MASTER_NO_REPLY_TEXT));
  assert.ok(!tasks[0].descriptionMarkdown?.includes("981110002"), "telefone não entra na tarefa");
  assert.ok(!tasks[0].descriptionMarkdown?.includes("Oi, recebi"), "texto do remetente não entra na tarefa");

  const lista = await (await master()).listMasterReplies(p, cli.organizationId);
  assert.equal(lista.length, 2);
});

test("chave ligada + SAIR no mestre: grava supressão organizacional (D28) e bloqueia todos os clientes da org", { skip }, async () => {
  process.env.WHATSAPP_MASTER_REPLIES_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  const p = await db();
  const cliA = await f!.cliente();
  const cliB = await f!.cliente({ id: cliA.organizationId });
  const outraOrg = await f!.cliente();
  const ext = `${f!.prefixo}-m-sair-${++seq}`;
  const ref = `master-optout:${cliA.organizationId}`;
  tarefasRefs.push(ref);

  const fone = "+5511981110099";
  const id = await inserirMensagemMestre({
    orgId: cliA.organizationId,
    ext,
    sender: "5511981110099",
    wamid: `wamid.${f!.prefixo}.${++seq}`,
    texto: "SAIR.",
  });

  const c = await cycle();
  c.registerInboundHandler("whatsapp", async () => "feito");
  await c.runInboundCycleOnce({ db: p, now: new Date() });

  const [row] = await p.$queryRaw<Array<{ state: string }>>`SELECT state FROM inbound_items WHERE id = ${BigInt(id)}`;
  assert.equal(row.state, "feito");

  const { isOptedOut } = await gate();
  assert.equal(await isOptedOut(cliA.id, fone), true, "cliente A da org fica bloqueado");
  assert.equal(await isOptedOut(cliB.id, fone), true, "cliente B da mesma org fica bloqueado (D28 conservadora)");
  assert.equal(await isOptedOut(outraOrg.id, fone), false, "outra organização não é afetada");

  const tasks = await p.task.findMany({ where: { sourceRef: ref, deletedAt: null } });
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].priority, "HIGH");
  assert.equal(tasks[0].clientId, null);
});
