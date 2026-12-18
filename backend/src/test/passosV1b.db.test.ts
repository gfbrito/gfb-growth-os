/**
 * IG.7b/2 com banco: pedir dado com 2 tentativas com a resposta entregue pelo Direct, imagem como 1º envio,
 * link rastreado (publicação com domínio liberado, fila com a URL, clique, 404 com fluxo pausado, versão nova
 * pede nova simulação) e linha de imagem que perdeu a chave. Nada chama a Meta.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/test/passosV1b.db.test.ts
 */
import { test, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import type { Grafo } from "../modules/automations/graph.js";
import * as fx from "../test-fixtures/meta/instagramMessaging.js";
import type { InboundItem } from "../modules/channels/inbound.cycle.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
let sysCriada = false;
let seq = 0;
const ENV = ["IG_FLOW_STEPS_V1B_ENABLED", "IG_FLOW_STEPS_V1_ENABLED", "IG_MESSAGING_TRIGGERS_ENABLED", "PUBLIC_BASE_URL"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const orgs = new Set<string>();
const eventos: string[] = [];

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}
const motor = () => import("../modules/automations/index.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);

async function limparExecucoes() {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM automation_link_clicks WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_run_replies WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
}

afterEach(async () => {
  for (const k of ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
  if (!enabled) return;
  await limparExecucoes();
});

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await limparExecucoes();
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM automation_links WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_allowed_domains WHERE organization_id = ANY(${[...orgs]}::text[])`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  if (eventos.length) {
    await p.$executeRaw`DELETE FROM inbound_items WHERE event_id = ANY(${eventos}::bigint[])`;
    await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos}::bigint[])`;
  }
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

/** A /2 só vale com a /1 (revisão, decisão 1). */
function ligarV1b() {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  process.env.IG_FLOW_STEPS_V1B_ENABLED = "1";
  process.env.PUBLIC_BASE_URL = "https://painel.exemplo.com";
}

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
}

type Cli = { id: string; organizationId: string };
type Cenario = { cli: Cli; conta: string; ext: string; flow: string; versao: string };

function grafo(id: string, nos: Array<Record<string, unknown>>, arestas: Array<[string, string, string]>): Grafo {
  return {
    schemaVersion: 1, id, gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: String(nos[0]!.id),
    nos: nos as unknown as Grafo["nos"], arestas: arestas.map(([de, rotulo, para]) => ({ de, rotulo, para })),
  };
}
const fim = { id: "f", tipo: "fim", sideEffect: "nenhum" };
const G_DADO = grafo(
  "g-dado",
  [
    { id: "pede", tipo: "pedir_dado", sideEffect: "envio", texto: "Qual seu e-mail?", textoInvalido: "Não entendi, manda de novo?", dado: "email", campo: "email" },
    { id: "ok", tipo: "mensagem", sideEffect: "envio", texto: "Obrigado!" },
    { id: "sem", tipo: "mensagem", sideEffect: "envio", texto: "Sem problema." },
    fim,
  ],
  [["pede", "valido", "ok"], ["pede", "invalido", "sem"], ["ok", "proximo", "f"], ["sem", "proximo", "f"]],
);

async function cenario(g: Grafo, status = "no_ar", o: { cli?: Cli; org?: { id: string }; canal?: "instagram" | "whatsapp" } = {}): Promise<Cenario> {
  const p = await db();
  const cli = o.cli ?? ((await f!.cliente(o.org)) as Cli);
  orgs.add(cli.organizationId);
  const n = ++seq;
  const ext = `79${Date.now()}${n}`;
  const conta = `${f!.prefixo}-ca-${n}`;
  if (o.canal === "whatsapp") {
    await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'whatsapp', ${conta}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'nenhum', 'evogo')`;
  } else {
    await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  }
  return fluxoNaConta({ cli, conta, ext }, g, status);
}

/** Outro fluxo (com versão publicada e gatilho) na mesma conta. */
async function fluxoNaConta(c: Pick<Cenario, "cli" | "conta" | "ext">, g: Grafo, status = "no_ar"): Promise<Cenario> {
  const p = await db();
  const { cli, conta, ext } = c;
  const flow = `${f!.prefixo}-fl-${++seq}`;
  const versao = `${flow}-v1`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', ${status})`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(g)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${versao} WHERE id = ${flow}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', ARRAY['quero'])`;
  return { cli, conta, ext, flow, versao };
}

async function contato(c: Cenario, externo = fx.IG_PESSOA): Promise<string> {
  const id = `${f!.prefixo}-ct-${++seq}`;
  await (await db()).$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at)
    VALUES (${id}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'instagram', ${externo}, ${T0})`;
  return id;
}

async function emitir(c: Cenario, ct: string, em = T0): Promise<string> {
  const p = await db();
  const { emitTrigger } = await motor();
  const r = await p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: c.cli.id, organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta, channelContactId: ct,
      evento: { id: `cmt-${++seq}`, tipo: "comentario", texto: "quero!", em }, triggerKey: `tk-${seq}`, agora: em,
    }),
  );
  return r.runId!;
}

async function ciclo(agora: Date) {
  const { runAutomationsOnce } = await motor();
  const r = await runAutomationsOnce({ agora, db: await db(), atrasoEnvioMs: () => 0 });
  assert.ok(!("bloqueado" in r));
  return r;
}

type Passo = { node_id: string; passagem: number; state: string; idempotency_key: string; outcome: string | null; effect: Record<string, unknown> };
const passos = async (runId: string) =>
  (await db()).$queryRaw<Passo[]>`SELECT node_id, passagem, state, idempotency_key, outcome, effect FROM automation_run_steps WHERE run_id = ${runId} ORDER BY id`;
const fila = async (key: string) =>
  (await (await db()).$queryRaw<Array<{ text: string; comment_id: string | null }>>`SELECT text, comment_id FROM instagram_outbox WHERE source_id = ${key}`)[0];
const runRow = async (id: string) =>
  (await (await db()).$queryRaw<Array<{ status: string; next_run_at: Date | null; state: any }>>`SELECT status, next_run_at, state FROM automation_runs WHERE id = ${id}`)[0]!;
type Resposta = { event_key: string; node_id: string; passagem: number; texto: string | null; consumed_at: Date | null; outcome: string | null };
const respostas = async (runId: string) =>
  (await db()).$queryRaw<Resposta[]>`SELECT event_key, node_id, passagem, texto, consumed_at, outcome FROM automation_run_replies WHERE run_id = ${runId} ORDER BY created_at, id`;
const textoDosPassos = async (runId: string) =>
  (await (await db()).$queryRaw<Array<{ t: string }>>`SELECT coalesce(string_agg(effect::text || ' ' || coalesce(outcome, ''), ' '), '') AS t FROM automation_run_steps WHERE run_id = ${runId}`)[0]!.t;

async function relatar(key: string, agora: Date) {
  const p = await db();
  const { reportStepOutcome } = await motor();
  await p.$transaction((tx) => reportStepOutcome(tx, key, "feito", agora));
}

/** Grava como a webhook grava (parser e chave da própria webhook). */
async function entrada(c: Cenario, ev: Record<string, unknown>): Promise<InboundItem> {
  const p = await db();
  const body = fx.igCorpo([ev as never], c.ext);
  const { splitInstagramBody } = await import("../modules/instagram/instagram.webhook.js");
  const [parsed] = splitInstagramBody(body).items;
  assert.ok(parsed, "a webhook aceita a fixture");
  const [e] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes) VALUES ('instagram', 'instagram', ${JSON.stringify(body)}::jsonb, 100)
    RETURNING id`;
  eventos.push(e!.id.toString());
  const [it] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, optout_candidate, meta_app_key, provider_at, created_at)
    VALUES (${e!.id}, 'instagram', ${c.conta}, ${c.ext}, ${parsed.senderExternalId}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT',
      ${parsed.kind}, ${parsed.dedupeKey}, 'recebido', ${parsed.optoutCandidate}, 'instagram', ${parsed.providerAt}, ${parsed.providerAt})
    RETURNING id`;
  return {
    id: it!.id.toString(), channel: "instagram", externalAccountId: c.ext, senderExternalId: parsed.senderExternalId,
    clientId: c.cli.id, kind: parsed.kind, optoutCandidate: parsed.optoutCandidate, eventId: e!.id.toString(),
  } as InboundItem;
}

async function itemTexto(c: Cenario, mid: string, texto: string, em: Date, de?: string): Promise<InboundItem> {
  return entrada(c, fx.igDirectTexto(mid, texto, { conta: c.ext, ts: em.getTime(), ...(de ? { de } : {}) }) as never);
}

async function processar(it: InboundItem, agora: Date) {
  const { criarProcessadorMensagem } = await import("../modules/instagram/messagingTrigger.js");
  return criarProcessadorMensagem({ db: await db(), agora: () => agora })(it);
}

async function responder(c: Cenario, mid: string, texto: string, em: Date, agora: Date) {
  return processar(await itemTexto(c, mid, texto, em), agora);
}

test("IG.7b/2: pedir dado pela fila; a resposta do Direct retoma; errada pede de novo (outra chave), válida grava no contato", { skip }, async () => {
  ligarV1b();
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  await ligarMotor();
  const c = await cenario(G_DADO);
  const ct = await contato(c);
  const runId = await emitir(c, ct);

  await ciclo(T0);
  let s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.passagem}:${x.state}`), ["pede:1:aguardando"]);
  assert.ok((await fila(s[0]!.idempotency_key))?.comment_id, "a 1ª pergunta é a resposta ao comentário");
  await relatar(s[0]!.idempotency_key, at(1000));
  await ciclo(at(1000));
  let r = await runRow(runId);
  assert.deepEqual([r.status, r.next_run_at], ["esperando", null]);

  // Resposta errada entregue pela webhook: a execução acorda com ela, sem abrir outro fluxo.
  assert.equal(await responder(c, "mid-e1", "nao sei", at(2000), at(3000)), "feito");
  r = await runRow(runId);
  assert.deepEqual((await respostas(runId)).map((x) => [x.node_id, x.passagem, x.texto, x.consumed_at]), [["pede", 1, "nao sei", null]]);
  assert.ok(r.next_run_at);
  await ciclo(at(4000));
  s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.passagem}:${x.state}`), ["pede:1:feito", "pede:2:aguardando"]);
  assert.notEqual(s[1]!.idempotency_key, s[0]!.idempotency_key);
  assert.deepEqual(await fila(s[1]!.idempotency_key), { text: "Não entendi, manda de novo?", comment_id: null });
  r = await runRow(runId);
  // Consumida: o texto sai da linha e não vai para o estado (só a hora, para a validade).
  assert.deepEqual((await respostas(runId)).map((x) => [x.texto, x.outcome]), [[null, "consumida"]]);
  assert.ok(!JSON.stringify(r.state).includes("nao sei"));
  assert.equal(r.state.ultimaRespostaEm, at(2000).toISOString());

  // O mesmo item de novo (aluguel vencido) não entrega duas vezes.
  const { criarProcessadorMensagem } = await import("../modules/instagram/messagingTrigger.js");
  const [it] = await (await db()).$queryRaw<Array<{ id: bigint }>>`SELECT id FROM inbound_items WHERE event_id = ${BigInt(eventos.at(-1)!)}`;
  assert.equal(await criarProcessadorMensagem({ db: await db(), agora: () => at(5000) })({ id: it!.id.toString(), channel: "instagram", kind: "message" } as InboundItem), "feito");
  assert.equal((await respostas(runId)).length, 1);

  await relatar(s[1]!.idempotency_key, at(6000));
  await ciclo(at(6000));
  assert.equal(await responder(c, "mid-e2", "  Ana@Exemplo.com ", at(7000), at(7500)), "feito");
  await ciclo(at(8000));
  s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.passagem}:${x.state}`), ["pede:1:feito", "pede:2:feito", "pede#dado:2:feito", "ok:1:aguardando"]);
  assert.equal(s[2]!.effect.tipo, "campo");
  assert.equal("valor" in s[2]!.effect, false, "o valor da pessoa não fica na linha do passo");
  const [contatoRow] = await (await db()).$queryRaw<Array<{ custom_fields: Record<string, string> }>>`SELECT custom_fields FROM channel_contacts WHERE id = ${ct}`;
  assert.equal(contatoRow!.custom_fields.email, "ana@exemplo.com");
  assert.ok(!(await textoDosPassos(runId)).toLowerCase().includes("ana@exemplo.com"), "o e-mail não fica em linha de passo");
});

test("IG.7b/2: segunda resposta errada segue por 'não informou'; chave desligada não entrega resposta", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const ct = await contato(c);
  const runId = await emitir(c, ct);
  await ciclo(T0);
  await relatar((await passos(runId))[0]!.idempotency_key, at(1000));
  await ciclo(at(1000));
  await responder(c, "mid-x1", "errado", at(2000), at(2000));
  await ciclo(at(3000));
  await relatar((await passos(runId))[1]!.idempotency_key, at(3000));
  await ciclo(at(3000));
  await responder(c, "mid-x2", "errado de novo", at(4000), at(4000));
  await ciclo(at(5000));
  const s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.passagem}`), ["pede:1", "pede:2", "sem:1"]);

  delete process.env.IG_FLOW_STEPS_V1B_ENABLED;
  const c2 = await cenario(G_DADO);
  const ct2 = await contato(c2);
  const run2 = await emitir(c2, ct2);
  await ciclo(at(6000));
  await relatar((await passos(run2))[0]!.idempotency_key, at(6000));
  await ciclo(at(6000));
  assert.equal(await responder(c2, "mid-y1", "a@b.com", at(7000), at(7000)), "ignorado");
  assert.deepEqual(await respostas(run2), []);
});

test("IG.7b/2: imagem como 1º envio de comentário fecha pulada e o texto seguinte ainda responde o comentário", { skip }, async () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  await ligarMotor();
  const g = grafo(
    "g-img",
    [{ id: "img", tipo: "mensagem", sideEffect: "envio", texto: "", imagem: "https://cdn.exemplo.com/a.png" }, { id: "m2", tipo: "mensagem", sideEffect: "envio", texto: "Oi" }, fim],
    [["img", "proximo", "m2"], ["m2", "proximo", "f"]],
  );
  const c = await cenario(g);
  const runId = await emitir(c, await contato(c));
  await ciclo(T0);
  let s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.state}:${x.outcome}`), ["img:feito:pulado: imagem não pode ser o primeiro envio"]);
  assert.equal(await fila(s[0]!.idempotency_key), undefined);
  await ciclo(at(1000));
  s = await passos(runId);
  assert.equal(s.length, 2);
  assert.ok((await fila(s[1]!.idempotency_key))?.comment_id, "o texto seguinte usa a resposta ao comentário");
});

test("IG.7b/2: link rastreado: publicação confere domínio e grava destino; fila leva a URL; clique conta; pausado dá 404; destino novo pede simulação", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const p = await db();
  const g = grafo("g-link", [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Veja:", link: "https://loja.exemplo.com.br/p" }, fim], [["m1", "proximo", "f"]]);
  const c = await cenario(grafo("g-base", [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "oi" }, fim], [["m1", "proximo", "f"]]));
  const { publicarVersaoFluxo, ativarFluxo } = await motor();
  const escopo = { organizationId: c.cli.organizationId } as never;
  const pub = (grafoPub: Grafo) => publicarVersaoFluxo(p as never, { flowId: c.flow, grafo: grafoPub, actorUserId: "u-teste", agora: T0, scope: escopo });

  const recusa = await pub(g);
  assert.equal(recusa.ok, false);
  assert.match(JSON.stringify(recusa), /domínio fora da lista/);
  await p.$executeRaw`INSERT INTO automation_allowed_domains (id, organization_id, domain) VALUES (${`${f!.prefixo}-dom-${++seq}`}, ${c.cli.organizationId}, 'exemplo.com.br')`;
  const ok = await pub(g);
  assert.ok(ok.ok, JSON.stringify(ok));
  const [link] = await p.$queryRaw<Array<{ token: string; destination_url: string }>>`
    SELECT token, destination_url FROM automation_links WHERE flow_version_id = ${ok.versionId} AND node_id = 'm1'`;
  assert.equal(link!.destination_url, "https://loja.exemplo.com.br/p");
  assert.match(link!.token, /^[A-Za-z0-9_-]{32}$/);

  // Destino trocado é versão nova (outro hash): ativar sem simular é recusado.
  const g2 = { ...g, nos: g.nos.map((n) => (n.id === "m1" ? { ...n, link: "https://loja.exemplo.com.br/outra" } : n)) } as Grafo;
  const ok2 = await pub(g2);
  assert.ok(ok2.ok && ok2.graphHash !== ok.graphHash);
  const at2 = await ativarFluxo(p as never, { flowId: c.flow, versionId: ok2.ok ? ok2.versionId : "", actorUserId: "u-teste", exigirSimulacao: true, agora: T0, scope: escopo });
  assert.equal(at2.ok, false);
  assert.match(JSON.stringify(at2), /SIMULATION_REQUIRED/);

  // Execução na versão com link: a fila leva a URL /r/<token>/<execução>.<assinatura>; o passo guarda a marca.
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${ok.versionId} WHERE id = ${c.flow}`;
  const runId = await emitir(c, await contato(c));
  await ciclo(T0);
  const [s] = await passos(runId);
  assert.equal(s!.effect.link, true);
  assert.equal(String(s!.effect.texto).includes("\u0001link\u0001"), true);
  const texto = (await fila(s!.idempotency_key))!.text;
  const m = new RegExp(`/r/(${link!.token})/(${runId}\\.[A-Za-z0-9_-]{22})\\n\\nMensagem automática\\.$`).exec(texto);
  assert.ok(m, texto);

  const { resolverClique } = await import("../modules/automations/linkRastreado.js");
  const clicar = (ua = "Mozilla/5.0 Instagram", ref = m[2]!) => resolverClique(p as never, { token: link!.token, ref, agora: T0, userAgent: ua, contar: true });
  assert.deepEqual(await clicar(), { destino: "https://loja.exemplo.com.br/p", gravou: true });
  assert.deepEqual(await clicar("facebookexternalhit/1.1"), { destino: "https://loja.exemplo.com.br/p", gravou: false });
  assert.deepEqual(await clicar(undefined, `${runId}.${"A".repeat(22)}`), { destino: "https://loja.exemplo.com.br/p", gravou: false });
  const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_link_clicks WHERE run_id = ${runId}`;
  assert.equal(n, 1);
  await p.$executeRaw`DELETE FROM automation_allowed_domains WHERE organization_id = ${c.cli.organizationId}`;
  assert.equal(await clicar(), null, "domínio tirado da lista: 404");
  await p.$executeRaw`INSERT INTO automation_allowed_domains (id, organization_id, domain) VALUES (${`${f!.prefixo}-dom-${++seq}`}, ${c.cli.organizationId}, 'exemplo.com.br')`;
  await p.$executeRaw`UPDATE automation_flows SET status = 'pausada' WHERE id = ${c.flow}`;
  assert.equal(await clicar(), null, "fluxo pausado: 404");
});

test("IG.7b/2: mensagem com link numa versão sem destino gravado fecha pulada, sem linha na fila", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const g = grafo("g-sem", [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Veja:", link: "https://loja.exemplo.com.br/p" }, fim], [["m1", "proximo", "f"]]);
  const c = await cenario(g);
  const runId = await emitir(c, await contato(c));
  await ciclo(T0);
  const [s] = await passos(runId);
  assert.deepEqual([s!.state, s!.outcome], ["feito", "pulado: link sem destino gravado (publique de novo)"]);
  assert.equal(await fila(s!.idempotency_key), undefined);
});

// ---------------------------------------------------------------- correções pós-revisão (IG.7b-2-rev.md)

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const G_FIM_DADO = grafo(
  "g-fim-dado",
  [{ id: "pede", tipo: "pedir_dado", sideEffect: "envio", texto: "Qual seu e-mail?", dado: "email", campo: "email" }, fim],
  [["pede", "valido", "f"], ["pede", "invalido", "f"]],
);

/** Execução esperando a resposta da pergunta (enviada e relatada). */
async function aguardandoResposta(c: Cenario, ct: string, em = T0): Promise<{ runId: string; chave: string }> {
  const runId = await emitir(c, ct, em);
  await ciclo(em);
  const [s0] = await passos(runId);
  assert.ok(s0, "a pergunta saiu");
  await relatar(s0.idempotency_key, new Date(em.getTime() + 1000));
  await ciclo(new Date(em.getTime() + 1000));
  assert.equal((await runRow(runId)).status, "esperando");
  return { runId, chave: s0.idempotency_key };
}

/** Execução gravada direto (só para a escolha da entrega; o executor não roda nela), com a pergunta já enviada. */
async function runDireto(c: Cenario, ct: string, no: string, atualizado = T0): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-run-${++seq}`;
  const state = { exec: { status: "esperando", noAtual: no, visitas: { [no]: 1 } } };
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id,
      channel_contact_id, status, state, current_node_id, trigger_key, updated_at)
    VALUES (${id}, ${c.cli.id}, ${c.cli.organizationId}, ${c.flow}, ${c.versao}, ${c.conta}, ${ct}, 'esperando', ${JSON.stringify(state)}::jsonb,
      ${no}, ${`direto-${seq}`}, ${atualizado})`;
  await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect,
      done_at, simulated, outcome, created_at, updated_at)
    VALUES (${id}, ${c.cli.id}, ${c.cli.organizationId}, ${no}, 1, ${`${id}:${no}:1`}, 'feito', '{"tipo":"enviar"}'::jsonb, ${atualizado}, false,
      'feito', ${atualizado}, ${atualizado})`;
  return id;
}

test("revisão F2: 2ª resposta antes do consumo não apaga a 1ª; volta para a fila e depois entra na pergunta seguinte", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const { runId } = await aguardandoResposta(c, await contato(c));
  const i1 = await itemTexto(c, "mid-s1", "errado um", at(2000));
  const i2 = await itemTexto(c, "mid-s2", "errado dois", at(2100));
  assert.equal(await processar(i1, at(3000)), "feito");
  // Sequencial, sem o executor no meio: a 2ª não sobrescreve; o item lança e volta para a fila (nada de gatilho).
  await assert.rejects(processar(i2, at(3000)), /ainda não consumiu a resposta anterior/);
  assert.deepEqual((await respostas(runId)).map((x) => [x.passagem, x.texto]), [[1, "errado um"]]);
  await ciclo(at(4000));
  const s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.passagem}`), ["pede:1", "pede:2"]);
  await relatar(s[1]!.idempotency_key, at(5000));
  await ciclo(at(5000));
  // A nova tentativa do mesmo item entra na pergunta seguinte e é usada.
  assert.equal(await processar(i2, at(6000)), "feito");
  assert.deepEqual((await respostas(runId)).map((x) => [x.passagem, x.texto, x.outcome]), [[1, null, "consumida"], [2, "errado dois", null]]);
  await ciclo(at(7000));
  assert.deepEqual((await passos(runId)).map((x) => `${x.node_id}:${x.passagem}`), ["pede:1", "pede:2", "sem:1"]);
});

test("revisão F2 (concorrência real): duas respostas ao mesmo tempo, só uma entra; a outra volta para a fila", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const { runId } = await aguardandoResposta(c, await contato(c));
  const i1 = await itemTexto(c, "mid-c1", "um", at(2000));
  const i2 = await itemTexto(c, "mid-c2", "dois", at(2000));
  const rs = await Promise.allSettled([processar(i1, at(3000)), processar(i2, at(3000))]);
  assert.equal(rs.filter((r) => r.status === "fulfilled" && r.value === "feito").length, 1, JSON.stringify(rs.map((r) => r.status)));
  assert.equal(rs.filter((r) => r.status === "rejected").length, 1);
  assert.equal((await respostas(runId)).length, 1);
});

test("revisão F2 (concorrência real): resposta chegando com o executor no meio do passo espera o commit e não entra em passagem velha nem em pergunta ainda não enviada", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const { runId } = await aguardandoResposta(c, await contato(c));
  assert.equal(await processar(await itemTexto(c, "mid-x1", "errado um", at(2000)), at(2500)), "feito");
  const i2 = await itemTexto(c, "mid-x2", "errado dois", at(2600));
  let p2: Promise<unknown> | null = null;
  let terminou = false;
  const { runAutomationsOnce } = await motor();
  await runAutomationsOnce({
    agora: at(3000), db: await db(), atrasoEnvioMs: () => 0,
    antesDoCommit: async () => {
      if (p2) return;
      p2 = processar(i2, at(3000)).finally(() => { terminou = true; });
      await espera(400);
      assert.equal(terminou, false, "a entrega espera a transação do executor");
    },
  });
  assert.ok(p2);
  // rev2 (R2.5): a nova pergunta (passagem 2) ainda está na fila quando a mensagem chega; não é resposta a ela.
  assert.equal(await p2, "ignorado");
  const r = await runRow(runId);
  assert.equal(r.state.exec.visitas.pede, 2);
  assert.deepEqual((await respostas(runId)).map((x) => [x.passagem, x.texto, x.outcome]), [[1, null, "consumida"]]);
  // Enviada a pergunta de novo, a resposta seguinte entra na passagem 2.
  const s2 = (await passos(runId)).find((x) => x.node_id === "pede" && x.passagem === 2)!;
  await relatar(s2.idempotency_key, at(4000));
  await ciclo(at(4000));
  assert.equal(await processar(await itemTexto(c, "mid-x3", "errado três", at(5000)), at(5000)), "feito");
  assert.deepEqual((await respostas(runId)).map((x) => [x.passagem, x.texto, x.outcome]), [[1, null, "consumida"], [2, "errado três", null]]);
});

test("revisão F3: dedupe durável; reprocessar depois da execução concluída não entrega a outra execução", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const a = await cenario(G_FIM_DADO);
  const ct = await contato(a);
  const b = await fluxoNaConta(a, G_DADO);
  const { runId: runB } = await aguardandoResposta(b, ct, T0);
  const { runId: runA } = await aguardandoResposta(a, ct, at(10_000));
  const i1 = await itemTexto(a, "mid-d1", "ana@exemplo.com", at(20_000));
  assert.equal(await processar(i1, at(20_000)), "feito");
  assert.equal((await respostas(runA)).length, 1, "vai para a pergunta mais recente");
  await ciclo(at(21_000));
  assert.equal((await runRow(runA)).status, "concluida");
  // Queda depois da entrega: o mesmo item de novo é "já entregue", e B (que ainda espera) não recebe.
  assert.equal(await processar(i1, at(22_000)), "feito");
  assert.deepEqual(await respostas(runB), []);
  assert.equal(await processar(await itemTexto(a, "mid-d2", "bia@exemplo.com", at(23_000)), at(23_000)), "feito");
  assert.equal((await respostas(runB)).length, 1);
  assert.equal(await processar(i1, at(24_000)), "feito");
  assert.equal((await respostas(runB)).length, 1);
  assert.equal((await respostas(runA)).length, 1);
});

test("revisão (decisão 4): só execuções que esperam resposta concorrem, sem limite antes do filtro", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const ct = await contato(c);
  const { runId } = await aguardandoResposta(c, ct);
  // Seis execuções mais novas do mesmo contato (outros fluxos da conta) paradas em mensagem: não esperam resposta.
  for (let i = 0; i < 6; i++) await runDireto(await fluxoNaConta(c, G_DADO), ct, "ok", at(60_000 + i));
  assert.equal(await processar(await itemTexto(c, "mid-l1", "oi", at(70_000)), at(70_000)), "feito");
  assert.equal((await respostas(runId)).length, 1);
});

test("revisão (decisão 4): botão de pergunta antiga não responde a execução atual nem abre fluxo; o da pergunta atual entra", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const { runId, chave } = await aguardandoResposta(c, await contato(c));
  const { refDaPergunta } = await import("../modules/automations/passosV1b.js");
  const botao = (mid: string, marca: string) => ({
    sender: { id: fx.IG_PESSOA }, recipient: { id: c.ext }, timestamp: at(2000).getTime(),
    postback: { mid, title: "Sim", payload: `opcao:1:${marca}` },
  });
  assert.deepEqual(await processar(await entrada(c, botao("mid-b1", refDaPergunta("cli:run-velho:pede:1"))), at(3000)), { ignorado: "resposta:botao_antigo" });
  assert.deepEqual(await respostas(runId), []);
  assert.equal(await processar(await entrada(c, botao("mid-b2", refDaPergunta(chave))), at(3000)), "feito");
  assert.deepEqual((await respostas(runId)).map((x) => x.texto), ["1"]);
});

test("revisão (isolamento): mesmo id externo em outra organização, outro cliente e outra conta não recebe a resposta", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const a = await cenario(G_DADO);
  const outraOrg = await cenario(G_DADO);
  const outroCliente = await cenario(G_DADO, "no_ar", { org: { id: a.cli.organizationId } });
  const outraConta = await cenario(G_DADO, "no_ar", { cli: a.cli });
  const runs: Record<string, string> = {};
  for (const [nome, c] of Object.entries({ a, outraOrg, outroCliente, outraConta })) runs[nome] = await runDireto(c, await contato(c), "pede");
  assert.equal(outroCliente.cli.organizationId, a.cli.organizationId);
  assert.notEqual(outroCliente.cli.id, a.cli.id);
  assert.equal(outraConta.cli.id, a.cli.id);
  assert.equal(await processar(await itemTexto(a, "mid-i1", "a@b.com", at(1000)), at(1000)), "feito");
  const n = async () => Object.fromEntries(await Promise.all(Object.entries(runs).map(async ([k, id]) => [k, (await respostas(id)).length])));
  assert.deepEqual(await n(), { a: 1, outraOrg: 0, outroCliente: 0, outraConta: 0 });
  assert.equal(await processar(await itemTexto(outraConta, "mid-i2", "a@b.com", at(1000)), at(1000)), "feito");
  assert.deepEqual(await n(), { a: 1, outraOrg: 0, outroCliente: 0, outraConta: 1 });
});

test("revisão F4: e-mail e telefone não ficam em linha de passo (campo e iniciar_lead), nem no modo sem envio", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const comLead = (dado: "email" | "telefone") => grafo(
    `g-lead-${dado}`,
    [
      { id: "pede", tipo: "pedir_dado", sideEffect: "envio", texto: "Seu contato?", dado, campo: dado },
      { id: "lead", tipo: "iniciar_lead", sideEffect: "crm" },
      fim,
    ],
    [["pede", "valido", "lead"], ["pede", "invalido", "f"], ["lead", "proximo", "f"]],
  );
  const c = await cenario(comLead("email"));
  const { runId } = await aguardandoResposta(c, await contato(c));
  assert.equal(await processar(await itemTexto(c, "mid-p1", "Ana@Exemplo.com", at(2000)), at(2000)), "feito");
  await ciclo(at(3000));
  const s = await passos(runId);
  assert.deepEqual(s.map((x) => x.node_id), ["pede", "pede#dado", "lead"]);
  assert.deepEqual(s[2]!.effect.camposNomes, ["email"]);
  assert.equal(s[2]!.effect.campos, undefined);
  assert.ok(!(await textoDosPassos(runId)).toLowerCase().includes("ana@exemplo.com"));
  assert.deepEqual((await respostas(runId)).map((x) => x.texto), [null]);

  // Telefone, execução sem envio: a pergunta é simulada e o dado também não vai para a linha.
  const t = await cenario(comLead("telefone"));
  const runT = await emitir(t, await contato(t));
  await (await db()).$executeRaw`UPDATE automation_runs SET mode = 'sem_envio' WHERE id = ${runT}`;
  await ciclo(at(4000));
  assert.equal((await runRow(runT)).status, "esperando");
  assert.equal(await processar(await itemTexto(t, "mid-p2", "+55 (11) 98888-7777", at(5000)), at(5000)), "feito");
  await ciclo(at(6000));
  assert.deepEqual((await passos(runT)).map((x) => x.node_id), ["pede", "pede#dado", "lead"]);
  const texto = await textoDosPassos(runT);
  assert.ok(!texto.includes("5511988887777") && !texto.includes("98888"), texto);
});

test("revisão F8: contato sem espaço para o campo: passo pulado com motivo e segue por 'não informou'; limites iguais aos do contato", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const ct = await contato(c);
  const cheio = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`c${i}`, "x"]));
  await (await db()).$executeRaw`UPDATE channel_contacts SET custom_fields = ${JSON.stringify(cheio)}::jsonb WHERE id = ${ct}`;
  const { runId } = await aguardandoResposta(c, ct);
  assert.equal(await processar(await itemTexto(c, "mid-f1", "ana@exemplo.com", at(2000)), at(2000)), "feito");
  await ciclo(at(3000));
  const s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.outcome}`), ["pede:feito", "pede#dado:pulado: contato sem espaço para mais um campo", "sem:null"]);
  const [ctRow] = await (await db()).$queryRaw<Array<{ custom_fields: Record<string, string> }>>`SELECT custom_fields FROM channel_contacts WHERE id = ${ct}`;
  assert.equal(ctRow!.custom_fields.email, undefined);
  const ef = await import("../modules/automations/efeito.js");
  const v1b = await import("../modules/automations/passosV1b.js");
  assert.equal(ef.CAMPOS_MAX, v1b.CAMPOS_MAX_CONTATO);
  assert.equal(ef.CAMPO_VALOR_MAX_CHARS, v1b.DADO_VALOR_MAX_CHARS);
});

test("revisão F9: resposta depois da validade do gatilho: o envio seguinte vale a partir da resposta", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  await (await db()).$executeRaw`UPDATE automation_triggers SET valid_for_seconds = 600 WHERE flow_id = ${c.flow}`;
  const { runId } = await aguardandoResposta(c, await contato(c));
  const resp = at(20 * 60_000);
  assert.equal(await processar(await itemTexto(c, "mid-t1", "errado", resp), resp), "feito");
  await ciclo(at(20 * 60_000 + 1000));
  const s = await passos(runId);
  assert.equal(s[1]?.node_id, "pede");
  const [o] = await (await db()).$queryRaw<Array<{ expires_at: Date; status: string }>>`SELECT expires_at, status FROM instagram_outbox WHERE source_id = ${s[1]!.idempotency_key}`;
  assert.equal(o!.expires_at.getTime(), resp.getTime() + 600_000);
  assert.ok(o!.expires_at > at(20 * 60_000 + 1000));
});

test("revisão F6/F7: matriz das chaves na publicação (texto da nova tentativa no Instagram, link no WhatsApp)", { skip }, async () => {
  await ligarMotor();
  const p = await db();
  const { publicarVersaoFluxo } = await motor();
  const longo = { ...G_DADO, nos: G_DADO.nos.map((n) => (n.id === "pede" ? { ...n, textoInvalido: "x".repeat(1500) } : n)) } as Grafo;
  const comLink = grafo("g-wa-link", [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Veja:", link: "https://loja.exemplo.com.br/p" }, fim], [["m1", "proximo", "f"]]);
  const ig = await cenario(G_DADO);
  const wa = await cenario(comLink, "no_ar", { canal: "whatsapp" });
  const pub = (c: Cenario, g: Grafo) => publicarVersaoFluxo(p as never, { flowId: c.flow, grafo: g, actorUserId: "u-teste", agora: T0, scope: { organizationId: c.cli.organizationId } as never });
  process.env.PUBLIC_BASE_URL = "https://painel.exemplo.com";
  for (const [v1, v1b] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    if (v1) process.env.IG_FLOW_STEPS_V1_ENABLED = "1"; else delete process.env.IG_FLOW_STEPS_V1_ENABLED;
    if (v1b) process.env.IG_FLOW_STEPS_V1B_ENABLED = "1"; else delete process.env.IG_FLOW_STEPS_V1B_ENABLED;
    const rIg = await pub(ig, longo);
    assert.equal(rIg.ok, !v1, `IG v1=${v1} v1b=${v1b}: ${JSON.stringify(rIg)}`);
    if (!rIg.ok) assert.match(JSON.stringify(rIg), /nova tentativa de pede passa do limite/);
    const rWa = await pub(wa, comLink);
    assert.equal(rWa.ok, !(v1 && v1b), `WA v1=${v1} v1b=${v1b}: ${JSON.stringify(rWa)}`);
    if (!rWa.ok) assert.match(JSON.stringify(rWa), /link rastreado só existe no Instagram/);
  }
});

test("revisão: clique exige a mesma organização no link, no fluxo e na execução", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const p = await db();
  const c = await cenario(grafo("g-org", [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Veja:", link: "https://loja.exemplo.com.br/p" }, fim], [["m1", "proximo", "f"]]));
  const outra = await cenario(G_DADO);
  const token = `tk${f!.prefixo}`.replace(/[^A-Za-z0-9_-]/g, "").padEnd(32, "z").slice(0, 64);
  for (const org of [c.cli.organizationId, outra.cli.organizationId]) {
    await p.$executeRaw`INSERT INTO automation_allowed_domains (id, organization_id, domain) VALUES (${`${f!.prefixo}-dom-${++seq}`}, ${org}, 'exemplo.com.br')`;
  }
  await p.$executeRaw`INSERT INTO automation_links (id, client_id, organization_id, flow_id, flow_version_id, node_id, token, destination_url)
    VALUES (${`${f!.prefixo}-lk-${++seq}`}, ${c.cli.id}, ${outra.cli.organizationId}, ${c.flow}, ${c.versao}, 'm1', ${token}, 'https://loja.exemplo.com.br/p')`;
  const { resolverClique } = await import("../modules/automations/linkRastreado.js");
  assert.equal(await resolverClique(p as never, { token, ref: `run_1.${"A".repeat(22)}`, agora: T0, userAgent: "Mozilla", contar: true }), null);
});

test("revisão F4: resposta pendente de execução encerrada por fora do executor perde o texto na varredura do ciclo", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const c = await cenario(G_DADO);
  const { runId } = await aguardandoResposta(c, await contato(c));
  assert.equal(await processar(await itemTexto(c, "mid-v1", "ana@exemplo.com", at(2000)), at(2000)), "feito");
  await (await db()).$executeRaw`UPDATE automation_runs SET status = 'cancelada', next_run_at = NULL WHERE id = ${runId}`;
  const { descartarRespostasParadas } = await import("../modules/automations/executor.js");
  assert.equal(await descartarRespostasParadas(await db(), at(3000)), 1);
  assert.deepEqual((await respostas(runId)).map((x) => [x.texto, x.outcome]), [[null, "descartada"]]);
  // O dedupe continua: o mesmo item de novo é "já entregue".
  const [it] = await (await db()).$queryRaw<Array<{ id: bigint }>>`SELECT id FROM inbound_items WHERE event_id = ${BigInt(eventos.at(-1)!)}`;
  assert.equal(await processar({ id: it!.id.toString(), channel: "instagram", kind: "message" } as InboundItem, at(4000)), "feito");
});


// ---------------------------------------------------------------- rev2 (IG.7b-2-rev.md, "## rev2")

const runsDoContato = async (ct: string) =>
  (await (await db()).$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_runs WHERE channel_contact_id = ${ct}`)[0]!.n;

test("rev2 R2.2: o mesmo evento duas vezes, a 2ª passando pelo 1º dedupe antes da entrega e com consumo e conclusão no meio: já entregue, sem gatilho", { skip }, async () => {
  ligarV1b();
  process.env.IG_MESSAGING_TRIGGERS_ENABLED = "1";
  await ligarMotor();
  const rf = await import("../modules/instagram/respostaFluxo.js");
  const c = await cenario(G_FIM_DADO);
  const ct = await contato(c);
  const { runId } = await aguardandoResposta(c, ct);
  const i1 = await itemTexto(c, "mid-r22", "ana@exemplo.com", at(2000));
  try {
    rf.ganchosTeste.antesDaTransacao = async () => {
      rf.ganchosTeste.antesDaTransacao = null;
      // A outra tentativa do mesmo item entrega; o executor consome e conclui antes desta seguir.
      assert.equal(await processar(i1, at(2500)), "feito");
      await ciclo(at(3000));
      assert.equal((await runRow(runId)).status, "concluida");
    };
    assert.equal(await processar(i1, at(3500)), "feito");
  } finally {
    rf.ganchosTeste.antesDaTransacao = null;
  }
  assert.equal(await runsDoContato(ct), 1, "nenhum gatilho abriu execução");
  assert.equal((await respostas(runId)).length, 1);

  // Pendente (sem consumo no meio): também "já entregue", não "ocupada".
  const d = await cenario(G_DADO);
  const ct2 = await contato(d);
  const { runId: run2 } = await aguardandoResposta(d, ct2);
  const i2 = await itemTexto(d, "mid-r22b", "errado", at(2000));
  try {
    rf.ganchosTeste.antesDaTransacao = async () => {
      rf.ganchosTeste.antesDaTransacao = null;
      assert.equal(await processar(i2, at(2500)), "feito");
    };
    assert.deepEqual(await rf.entregarResposta(await db(), i2.id, at(3000)), { tipo: "ja_entregue", runId: run2 });
  } finally {
    rf.ganchosTeste.antesDaTransacao = null;
    delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  }
});

test("rev2 R2.5: texto livre vai para a pergunta já enviada, não para a criada depois e ainda na fila", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const a = await cenario(G_DADO);
  const ct = await contato(a);
  const { runId: runA } = await aguardandoResposta(a, ct, T0);
  const b = await fluxoNaConta(a, G_DADO);
  const runB = await emitir(b, ct, at(10_000));
  await ciclo(at(10_000));
  assert.equal((await runRow(runB)).status, "aguardando", "a pergunta de B ainda está na fila");
  assert.equal(await processar(await itemTexto(a, "mid-r25a", "ana@exemplo.com", at(11_000)), at(11_000)), "feito");
  assert.equal((await respostas(runA)).length, 1);
  assert.deepEqual(await respostas(runB), []);
});

test("rev2 R2.5: com as duas enviadas fora da ordem de criação, vale a que saiu por último", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const a = await cenario(G_DADO);
  const ct = await contato(a);
  const b = await fluxoNaConta(a, G_DADO);
  const runA = await emitir(a, ct, T0);
  await ciclo(T0);
  const runB = await emitir(b, ct, at(1000));
  await ciclo(at(1000));
  const [sA] = await passos(runA);
  const [sB] = await passos(runB);
  // B (criada depois) sai primeiro; A sai por último.
  await relatar(sB!.idempotency_key, at(5000));
  await relatar(sA!.idempotency_key, at(6000));
  await ciclo(at(6000));
  assert.equal(await processar(await itemTexto(a, "mid-r25b", "ana@exemplo.com", at(7000)), at(7000)), "feito");
  assert.equal((await respostas(runA)).length, 1);
  assert.deepEqual(await respostas(runB), []);
});

test("rev2 R2.4: contato enche entre a leitura e a escrita: passo desfeito (resposta volta), decidido de novo por 'não informou', sem mensagem de sucesso", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const p = await db();
  const c = await cenario(G_DADO);
  const ct = await contato(c);
  const quase = Object.fromEntries(Array.from({ length: 49 }, (_, i) => [`c${i}`, "x"]));
  await p.$executeRaw`UPDATE channel_contacts SET custom_fields = ${JSON.stringify(quase)}::jsonb WHERE id = ${ct}`;
  const { runId } = await aguardandoResposta(c, ct);
  assert.equal(await processar(await itemTexto(c, "mid-r24", "ana@exemplo.com", at(2000)), at(2000)), "feito");

  const { logger } = await import("../utils/logger.js");
  const info = mock.method(logger, "info");
  let soltar!: () => void;
  const portao = new Promise<void>((r) => { soltar = r; });
  // Outra transação acrescenta o 50º campo e segura a linha do contato até o executor esperar por ela no UPDATE.
  let gravou!: () => void;
  const atualizado = new Promise<void>((r) => { gravou = r; });
  const outra = p.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE channel_contacts SET custom_fields = custom_fields || '{"c49":"x"}'::jsonb WHERE id = ${ct}`;
    gravou();
    await portao;
  }, { timeout: 30_000 });
  try {
    await atualizado;
    const cicloP = ciclo(at(3000));
    let esperando = false;
    for (let i = 0; i < 200 && !esperando; i++) {
      const [w] = await p.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%jsonb_build_object%custom_fields%'`;
      esperando = (w?.n ?? 0) > 0;
      if (!esperando) await espera(50);
    }
    assert.ok(esperando, "o executor chegou ao UPDATE do campo e esperou a outra transação");
    soltar();
    await outra;
    await cicloP;
  } finally {
    soltar();
    info.mock.restore();
  }
  assert.ok(info.mock.calls.some((x) => x.arguments[1] === "Motor: dado da pessoa recusado pelo contato; passo decidido de novo"));
  const s = await passos(runId);
  assert.deepEqual(s.map((x) => `${x.node_id}:${x.outcome}`), ["pede:feito", "pede#dado:pulado: contato sem espaço para mais um campo", "sem:null"]);
  assert.ok(!s.some((x) => x.node_id === "ok"), "nada do caminho de sucesso");
  const [row] = await p.$queryRaw<Array<{ custom_fields: Record<string, string> }>>`SELECT custom_fields FROM channel_contacts WHERE id = ${ct}`;
  assert.equal(Object.keys(row!.custom_fields).length, 50);
  assert.equal(row!.custom_fields.email, undefined);
  assert.deepEqual((await respostas(runId)).map((x) => [x.texto, x.outcome]), [[null, "consumida"]]);
  const r = await runRow(runId);
  assert.equal(r.state.exec.campos?.email, undefined, "o valor recusado não fica no estado");
});

// ---------------------------------------------------------------- rev3 (IG.7b-2-rev.md, "## rev3")

test("rev3 R3.1: dois workers da fila terminam fora da ordem de início; done_at = confirmação da Meta e o texto vai para a última enviada", { skip }, async () => {
  ligarV1b();
  await ligarMotor();
  const p = await db();
  const a = await cenario(G_DADO);
  await p.$executeRaw`UPDATE channel_accounts SET page_id = ${`9001${++seq}`} WHERE id = ${a.conta}`;
  const ct = await contato(a);
  const b = await fluxoNaConta(a, G_DADO);
  // Relógio coerente entre os dois workers (como em produção, cada um lê a hora real).
  const base = Date.now();
  const relogio = () => new Date(T0.getTime() + 3_600_000 + Date.now() - base);
  const runA = await emitir(a, ct, relogio());
  await ciclo(relogio());
  const runB = await emitir(b, ct, relogio());
  await ciclo(relogio());
  const [sA] = await passos(runA);
  const [sB] = await passos(runB);
  assert.equal(sA?.state, "aguardando");
  assert.equal(sB?.state, "aguardando");

  const { runInstagramOutboxOnce } = await import("../modules/instagram/instagram.send.js");
  const TOKEN = "EAA_FAKE_PAGE_TOKEN_123456789012345";
  const postOrder: string[] = [];
  const fetchDe = (rotulo: string): typeof fetch => async () => {
    postOrder.push(rotulo);
    return new Response(JSON.stringify({ recipient_id: "17841400001", message_id: `mid.${rotulo}` }), { status: 200, headers: { "content-type": "application/json" } });
  };
  let chegou!: () => void;
  const chegouP = new Promise<void>((r) => { chegou = r; });
  let soltar!: () => void;
  const portao = new Promise<void>((r) => { soltar = r; });
  // Worker 1 aluga A (a mais antiga) e para no token; worker 2 começa depois do intervalo mínimo, envia B e confirma.
  const w1 = runInstagramOutboxOnce({
    agora: relogio(), db: p, lote: 1, fetchFn: fetchDe("A"),
    getPageTokenFn: async () => { chegou(); await portao; return TOKEN; },
  });
  try {
    await chegouP;
    await espera(1100);
    const r2 = await runInstagramOutboxOnce({ agora: relogio(), db: p, lote: 1, fetchFn: fetchDe("B"), getPageTokenFn: async () => TOKEN });
    assert.ok(!("bloqueado" in r2) && r2.enviadas === 1, JSON.stringify(r2));
    await espera(200);
  } finally {
    soltar();
  }
  const r1 = await w1;
  assert.ok(!("bloqueado" in r1) && r1.enviadas === 1, JSON.stringify(r1));
  assert.deepEqual(postOrder, ["B", "A"]);

  const linhas = await p.$queryRaw<Array<{ source_id: string; sent_at: Date; done_at: Date; state: string }>>`
    SELECT o.source_id, o.sent_at, s.done_at, s.state FROM instagram_outbox o
    JOIN automation_run_steps s ON s.idempotency_key = o.source_id
    WHERE o.source_id IN (${sA!.idempotency_key}, ${sB!.idempotency_key})`;
  const porChave = Object.fromEntries(linhas.map((l) => [l.source_id, l]));
  const la = porChave[sA!.idempotency_key]!;
  const lb = porChave[sB!.idempotency_key]!;
  assert.deepEqual([la.state, lb.state], ["feito", "feito"]);
  assert.equal(la.done_at.getTime(), la.sent_at.getTime(), "done_at do passo = sent_at da fila");
  assert.equal(lb.done_at.getTime(), lb.sent_at.getTime());
  assert.ok(la.done_at > lb.done_at, `A confirmou depois de B: A=${la.done_at.toISOString()} B=${lb.done_at.toISOString()}`);

  await ciclo(relogio());
  assert.equal(await processar(await itemTexto(a, "mid-r31", "ana@exemplo.com", relogio()), relogio()), "feito");
  assert.equal((await respostas(runA)).length, 1, "a resposta vai para a última pergunta confirmada (A)");
  assert.deepEqual(await respostas(runB), []);
});

test("rev3 (R2.5 positivo): com a nova pergunta ainda na fila, a mensagem segue para os gatilhos e abre outro fluxo", { skip }, async () => {
  ligarV1b();
  process.env.IG_MESSAGING_TRIGGERS_ENABLED = "1";
  await ligarMotor();
  const p = await db();
  try {
    const c = await cenario(G_DADO);
    const ct = await contato(c);
    const { runId } = await aguardandoResposta(c, ct);
    const outro = await fluxoNaConta(c, grafo("g-msg", [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Oi!" }, fim], [["m1", "proximo", "f"]]));
    await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, keywords)
      VALUES (${`${outro.flow}-tm`}, ${outro.flow}, ${c.cli.id}, ${c.cli.organizationId}, 'mensagem', true, ARRAY['quero'])`;
    // 1ª resposta (inválida) entra na pergunta; o executor consome e põe a nova pergunta na fila (ainda não enviada).
    assert.equal(await processar(await itemTexto(c, "mid-p1", "quero", at(2000)), at(2000)), "feito");
    await ciclo(at(3000));
    const s2 = (await passos(runId)).find((x) => x.node_id === "pede" && x.passagem === 2);
    assert.equal(s2?.state, "aguardando");
    // 2ª mensagem antes do envio: não é resposta à nova pergunta; o gatilho de mensagem abre o outro fluxo.
    assert.equal(await processar(await itemTexto(c, "mid-p2", "quero", at(4000)), at(4000)), "feito");
    const [n] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_runs WHERE flow_id = ${outro.flow} AND channel_contact_id = ${ct}`;
    assert.equal(n!.n, 1, "o outro fluxo abriu uma execução para o contato");
    assert.deepEqual((await respostas(runId)).map((x) => [x.passagem, x.outcome]), [[1, "consumida"]]);
  } finally {
    delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  }
});
