/**
 * 4.10 com banco: passo "enviar modelo" e regra da janela no motor do WhatsApp (número oficial).
 * A Meta nunca é chamada: a linha só entra na fila de modelo (whatsapp_outbox, mediaType TEMPLATE).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/test/automacaoModelo.db.test.ts
 */
import { test, after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import type { Grafo } from "../modules/automations/graph.js";
import { setEncryptionKeyForTests } from "../utils/crypto.js";
import { deriveParameterSpec } from "../modules/channels/templateParams.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const CHAVE_CRIPTO = Buffer.alloc(32, 9).toString("base64");
process.env.APP_ENCRYPTION_KEY = CHAVE_CRIPTO;
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
let sysCriada = false;
let seq = 0;
const ENV = ["AUTOMATIONS_WHATSAPP_ENABLED", "AUTOMATION_WHATSAPP_TEMPLATES_ENABLED", "WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}
const motor = () => import("../modules/automations/index.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);
const H = 3600_000;
const BODY = [{ type: "BODY", text: "Olá {{1}}, seu pedido {{2}} saiu." }];

before(() => {
  if (!enabled) return;
  setEncryptionKeyForTests(CHAVE_CRIPTO, { kid: "a410-k1" });
});

after(async () => {
  for (const k of ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

afterEach(async () => {
  if (!enabled) return;
  const p = await db();
  const like = `${f!.prefixo}%`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
});

async function ligarMotor() {
  const p = await db();
  if (!sysCriada) {
    const [o] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM organizations WHERE id = ${SYS}`;
    if (!o) {
      await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
      sysCriada = true;
    }
  }
  const value = JSON.stringify({ desligado: false, motivo: "teste", por: "teste", em: T0.toISOString() });
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES (${SYS}, 'automations.run', ${value}::jsonb, now())
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`;
  (await import("../boot/automationPorts.js")).registrarPortasAutomacao();
}

const MODELO = { nome: "pedido_saiu", idioma: "pt_BR", valores: ["{{first_name}}", "123"] };
function grafo(m1: Record<string, unknown>): Grafo {
  return {
    schemaVersion: 1,
    id: "g-410",
    gatilho: { tipo: "comentario", palavras: ["nunca"] },
    inicio: "m1",
    nos: [
      { id: "m1", sideEffect: "envio", ...m1 },
      { id: "e1", tipo: "etiqueta", sideEffect: "contato", etiqueta: "seguiu", acao: "adicionar" },
      { id: "f", tipo: "fim", sideEffect: "nenhum" },
    ] as never,
    arestas: [
      { de: "m1", rotulo: "proximo", para: "e1" },
      { de: "e1", rotulo: "proximo", para: "f" },
    ],
  };
}
const MSG_COM_MODELO = grafo({ tipo: "mensagem", texto: "Oi {{first_name}}", modelo: MODELO });

type Cli = { id: string; organizationId: string };
type Cen = { cli: Cli; conta: string; flow: string; contato: string; fone: string };

async function cenario(o: { grafo?: Grafo; ultima?: Date | null; oficial?: boolean; status?: string; modeloStatus?: string; categoria?: string } = {}): Promise<Cen> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const oficial = o.oficial ?? true;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${`10000004100${n}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${oficial ? "whatsapp_cloud" : "nenhum"}, ${oficial ? "whatsapp" : "chip"})`;
  if (oficial) {
    const wa = `${f!.prefixo}-wc-${n}`;
    await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at) VALUES (${wa}, ${conta}, ${`10229012934${n}`}, 'CONNECTED', now())`;
    await p.whatsAppCloudAccount.update({ where: { id: wa }, data: { accessToken: `EAA${randomBytes(16).toString("hex")}` } });
    await p.whatsAppTemplate.create({
      data: {
        organizationId: cli.organizationId, clientId: cli.id, whatsappCloudAccountId: wa, name: "pedido_saiu", language: "pt_BR",
        category: o.categoria ?? "UTILITY", status: o.modeloStatus ?? "APPROVED", components: BODY as object[],
        parameterSpec: deriveParameterSpec(BODY) as object[], contentHash: `${f!.prefixo}-h${n}`, syncedAt: new Date(),
      },
    });
  }
  const flow = `${f!.prefixo}-fl-${n}`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', ${o.status ?? "no_ar"})`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(o.grafo ?? MSG_COM_MODELO)}::jsonb, 'h1', now() - interval '1 hour')`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  const fone = `55629${String(81000000 + n).slice(-8)}`;
  const contato = `${f!.prefixo}-ct-${n}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, display_name, updated_at)
    VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'whatsapp', ${fone}, 'Ana Souza', now())`;
  const ultima = o.ultima === undefined ? at(-30 * H) : o.ultima;
  if (ultima) {
    const { acharOuCriarConversa, marcarEntrada } = await import("../modules/whatsapp/chatIdentity.js");
    const { contactKey } = await import("../utils/phone.js");
    const conv = await acharOuCriarConversa(p, { clientId: cli.id, numberId: conta, contactKey: contactKey(fone)! }, {
      phone: fone, contactName: "Contato", contactPhone: fone, chipKey: `chip-${conta}`, stage: "Atendimento",
      lastMessage: "", lastMessageTime: "", tags: [], at: ultima,
    });
    await marcarEntrada(p, conv.id, ultima);
  }
  return { cli, conta, flow, contato, fone };
}

async function emitir(c: Cen): Promise<string> {
  const p = await db();
  const { emitTrigger } = await motor();
  const r = await p.$transaction((tx) => emitTrigger(tx, {
    clientId: c.cli.id, organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta,
    channelContactId: c.contato, evento: { id: `lead:${++seq}`, tipo: "tempo", em: T0 }, triggerKey: `lead:${seq}`, agora: T0,
  }));
  assert.ok(r.runId);
  return r.runId!;
}
async function ciclo(agora = T0) {
  const { runAutomationsOnce } = await motor();
  return runAutomationsOnce({ agora, db: await db() });
}
const runDe = async (id: string) =>
  (await (await db()).$queryRaw<Array<{ status: string; reason: string | null }>>`SELECT status, reason FROM automation_runs WHERE id = ${id}`)[0];
const passos = async (id: string) =>
  (await db()).$queryRaw<Array<{ node_id: string; state: string; outcome: string | null; idempotency_key: string; effect: { tipo: string } }>>`
    SELECT node_id, state, outcome, idempotency_key, effect FROM automation_run_steps WHERE run_id = ${id} ORDER BY id`;
const fila = async (cli: Cli) =>
  (await db()).$queryRaw<Array<{ source_type: string; source_id: string; recipient: string; media_type: string | null; status: string; text: string; channel_account_id: string; expires_at: Date }>>`
    SELECT source_type, source_id, recipient, media_type, status, text, channel_account_id, expires_at FROM whatsapp_outbox WHERE client_id = ${cli.id}`;

function ligarTudo() {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
}

test("chave 4.10 desligada: número oficial com janela fechada para como hoje, sem fila", { skip }, async () => {
  ligarTudo();
  delete process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED;
  await ligarMotor();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  assert.deepEqual(await runDe(id), { status: "parada", reason: "janela de 24 h" });
  assert.equal((await fila(c.cli)).length, 0);
});

test("oficial, janela fechada: o modelo entra na fila de modelo com a chave do passo; repetir não duplica; SENT segue o fluxo", { skip }, async () => {
  ligarTudo();
  await ligarMotor();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  assert.equal((await runDe(id)).status, "aguardando");
  const [m1] = await passos(id);
  assert.equal(m1.state, "aguardando");
  const linhas = await fila(c.cli);
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0].source_type, "AUTOMATION");
  assert.equal(linhas[0].source_id, m1.idempotency_key);
  assert.equal(linhas[0].media_type, "TEMPLATE");
  assert.equal(linhas[0].recipient, c.fone);
  assert.equal(linhas[0].channel_account_id, c.conta);
  assert.equal(linhas[0].expires_at.getTime(), T0.getTime() + 6 * H, "modelo não vence com a janela, só com as 6 h da fila");
  const payload = JSON.parse(linhas[0].text) as { templateName: string; languageCode: string; channelContactId: string; components: Array<{ parameters: Array<{ text: string }> }> };
  assert.equal(payload.templateName, "pedido_saiu");
  assert.equal(payload.languageCode, "pt_BR");
  assert.equal(payload.channelContactId, c.contato);
  assert.deepEqual(payload.components[0].parameters.map((x) => x.text), ["Ana", "123"]);
  assert.ok(!linhas[0].text.includes("Oi Ana"), "texto livre nunca vai fora da janela");

  // Mesma chave de novo (queda antes do commit, reprocesso): a fila é única por origem e telefone.
  const p = await db();
  const r2 = await p.$transaction(async (tx) => {
    const { enfileirarModeloAutomacao } = await import("../modules/whatsapp/automationTemplate.js");
    return enfileirarModeloAutomacao(tx, { clientId: c.cli.id, organizationId: c.cli.organizationId, channelAccountId: c.conta, channelContactId: c.contato, sourceId: m1.idempotency_key, nome: "pedido_saiu", idioma: "pt_BR", valores: ["Ana", "123"], agora: at(10), expiresAt: at(6 * H) });
  });
  assert.deepEqual(r2, { ok: true });
  assert.equal((await fila(c.cli)).length, 1);

  const { reportarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
  assert.equal(await reportarAutomacao({ sourceId: m1.idempotency_key, clientId: c.cli.id }, "SENT", null, at(500), p), true);
  await ciclo(at(1000));
  assert.equal((await runDe(id)).status, "concluida");
  assert.deepEqual((await passos(id)).map((s) => [s.node_id, s.state]), [["m1", "feito"], ["e1", "feito"]]);
});

test("oficial, janela aberta: sai o texto livre pela fila de texto, sem modelo", { skip }, async () => {
  ligarTudo();
  await ligarMotor();
  const c = await cenario({ ultima: at(-H) });
  const id = await emitir(c);
  await ciclo();
  const linhas = await fila(c.cli);
  assert.equal(linhas.length, 1);
  assert.notEqual(linhas[0].media_type, "TEMPLATE");
  assert.equal(linhas[0].text, "Oi Ana");
  assert.equal((await runDe(id)).status, "aguardando");
});

test("oficial, janela fechada sem modelo: seguir grava o passo pulado e segue; parar para com motivo legível", { skip }, async () => {
  ligarTudo();
  await ligarMotor();
  const seguir = await cenario({ grafo: grafo({ tipo: "mensagem", texto: "Oi", semModelo: "seguir" }) });
  const a = await emitir(seguir);
  await ciclo();
  assert.equal((await runDe(a)).status, "concluida");
  const ps = await passos(a);
  assert.deepEqual(ps.map((s) => [s.node_id, s.state, s.outcome]), [
    ["m1", "feito", "pulado: janela de 24 h fechada e o passo não tem modelo aprovado"],
    ["e1", "feito", null],
  ]);
  assert.equal((await fila(seguir.cli)).length, 0);

  const parar = await cenario({ grafo: grafo({ tipo: "mensagem", texto: "Oi" }) });
  const b = await emitir(parar);
  await ciclo();
  assert.deepEqual(await runDe(b), { status: "parada", reason: "janela de 24 h fechada e o passo não tem modelo aprovado" });
  assert.equal((await passos(b)).length, 0);
});

test("modelo deixou de ser aprovado: parar = execução parada com o motivo da fila; seguir = passo pulado e segue", { skip }, async () => {
  ligarTudo();
  await ligarMotor();
  const parar = await cenario({ grafo: grafo({ tipo: "modelo", modelo: MODELO }), modeloStatus: "PAUSED" });
  const a = await emitir(parar);
  await ciclo();
  assert.deepEqual(await runDe(a), { status: "parada", reason: "modelo não saiu: modelo não aprovado na Meta (PAUSED)" });
  assert.deepEqual((await passos(a)).map((s) => [s.state, s.outcome]), [["falhou", "modelo não saiu: modelo não aprovado na Meta (PAUSED)"]]);
  assert.equal((await fila(parar.cli)).length, 0);

  const seguir = await cenario({ grafo: grafo({ tipo: "modelo", modelo: MODELO, semModelo: "seguir" }), modeloStatus: "PAUSED" });
  const b = await emitir(seguir);
  await ciclo();
  await ciclo(at(1000));
  assert.equal((await runDe(b)).status, "concluida");
  assert.deepEqual((await passos(b)).map((s) => [s.node_id, s.state]), [["m1", "feito"], ["e1", "feito"]]);
});

test("nó modelo no chip não oficial: não sai (D31 e sem modelo), para com motivo legível", { skip }, async () => {
  ligarTudo();
  await ligarMotor();
  const c = await cenario({ grafo: grafo({ tipo: "modelo", modelo: MODELO }), oficial: false, ultima: at(-H) });
  const id = await emitir(c);
  await ciclo();
  assert.deepEqual(await runDe(id), { status: "parada", reason: "modelo só sai pelo número oficial" });
  assert.equal((await fila(c.cli)).length, 0);
});

test("publicação: modelo conferido no número oficial do fluxo; inexistente, categoria fora e chip não oficial recusam", { skip }, async () => {
  ligarTudo();
  await ligarMotor();
  const p = await db();
  const { publicarVersaoFluxo } = await motor();
  const publicar = (c: Cen, g: Grafo) => publicarVersaoFluxo(p as never, { flowId: c.flow, grafo: g, actorUserId: "u-teste", agora: T0, scope: { organizationId: c.cli.organizationId } });
  const ok = await cenario();
  assert.equal((await publicar(ok, grafo({ tipo: "modelo", modelo: MODELO }))).ok, true);
  const semModelo = await publicar(ok, grafo({ tipo: "modelo", modelo: { ...MODELO, nome: "nao_existe" } }));
  assert.equal(semModelo.ok, false);
  assert.match(!semModelo.ok ? semModelo.error : "", /não sincronizado/);
  const variaveis = await publicar(ok, grafo({ tipo: "mensagem", texto: "Oi", modelo: { ...MODELO, valores: ["só uma"] } }));
  assert.match(!variaveis.ok ? variaveis.error : "", /variável/);
  const auth = await cenario({ categoria: "AUTHENTICATION" });
  assert.match(((r) => (!r.ok ? r.error : ""))(await publicar(auth, grafo({ tipo: "modelo", modelo: MODELO }))), /categorias aceitas/);
  const mkt = await cenario({ categoria: "MARKETING" });
  assert.equal((await publicar(mkt, grafo({ tipo: "modelo", modelo: MODELO }))).ok, true, "marketing publica (a prova é conferida no envio)");
  const chip = await cenario({ oficial: false });
  assert.match(((r) => (!r.ok ? r.error : ""))(await publicar(chip, grafo({ tipo: "modelo", modelo: MODELO }))), /não é um número oficial/);

  delete process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED;
  assert.match(((r) => (!r.ok ? r.error : ""))(await publicar(ok, MSG_COM_MODELO)), /AUTOMATION_WHATSAPP_TEMPLATES_ENABLED/);
});
