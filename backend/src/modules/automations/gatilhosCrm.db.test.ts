/**
 * Gatilhos do CRM (4.3) com banco: um bloco por nome, D31 provisória, janela, chave desligada, isolamento.
 * Linhas por SQL cru, como o código vizinho.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/automations/gatilhosCrm.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const mod = () => import("./gatilhosCrm.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const H = 3600_000;
const antes = (ms: number) => new Date(T0.getTime() - ms);

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM automation_run_steps WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ads_lead_stage_events WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ads_leads WHERE client_id LIKE ${like}`;
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

// Cada bloco desliga os gatilhos que criou: as contagens da varredura são de todos os fluxos.
afterEach(async () => {
  if (!enabled) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`UPDATE automation_triggers SET enabled = false WHERE client_id LIKE ${`${f!.prefixo}%`}`;
});

async function ligar() {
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
type Cenario = { cli: Cli; conta: string; flow: string };

const GRAFO = {
  schemaVersion: 1,
  id: "g",
  inicio: "f",
  nos: [{ id: "f", tipo: "fim", sideEffect: "nenhum" }],
  arestas: [],
};

async function fluxo(cli: Cli, conta: string, publicada: Date): Promise<string> {
  const p = await db();
  const flow = `${f!.prefixo}-fl-${++seq}`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(GRAFO)}::jsonb, 'h1', ${publicada})`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  return flow;
}

async function cenario(o: {
  kind: string;
  keywords?: string[];
  oficial?: boolean;
  canal?: "whatsapp" | "instagram";
  publicada?: Date;
  cli?: Cli;
}): Promise<Cenario> {
  const p = await db();
  const cli = o.cli ?? ((await f!.cliente()) as Cli);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const canal = o.canal ?? "whatsapp";
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, ${canal}, ${conta}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${canal === "whatsapp" ? "nenhum" : "instagram"}, ${canal})`;
  if (o.oficial) {
    await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, updated_at) VALUES (${`${f!.prefixo}-wc-${n}`}, ${conta}, now())`;
  }
  const flow = await fluxo(cli, conta, o.publicada ?? antes(3 * H));
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, ${o.kind}, ${o.keywords ?? []})`;
  return { cli, conta, flow };
}

async function lead(cli: Cli, o: { em: Date; phone?: string | null; apagado?: boolean; adId?: string }): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ld-${++seq}`;
  const phone = o.phone === undefined ? `1199${String(1000000 + seq).slice(-7)}` : o.phone;
  await p.$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, phone, ad_id, erased_at, routing_state)
    VALUES (${cli.id}, ${id}, 'form', ${o.em}, ${phone}, ${o.adId ?? null}, ${o.apagado ? T0 : null}, 'OWNED')`;
  return id;
}

async function etapa(cli: Cli, leadId: string, para: string, em: Date): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ev-${++seq}`;
  await p.$executeRaw`INSERT INTO ads_lead_stage_events (id, client_id, lead_id, from_stage, to_stage, created_at)
    VALUES (${id}, ${cli.id}, ${leadId}, 'NOVO', ${para}, ${em})`;
  return id;
}

/** Passo `etiqueta` gravado por uma execução do fluxo `deFluxo` (na conta do cenário). */
async function passoEtiqueta(
  c: Cenario,
  o: { deFluxo?: string; etiqueta?: string; simulado?: boolean; em?: Date; ultimaEntrada?: Date | null },
): Promise<string> {
  const p = await db();
  const n = ++seq;
  const flow = o.deFluxo ?? (await fluxo(c.cli, c.conta, antes(5 * H)));
  const ct = `${f!.prefixo}-ct-${n}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at)
    VALUES (${ct}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'whatsapp', ${`55119${String(80000000 + n)}`}, ${o.ultimaEntrada ?? null})`;
  const run = `${f!.prefixo}-run-${n}`;
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status)
    VALUES (${run}, ${c.cli.id}, ${c.cli.organizationId}, ${flow}, ${`${flow}-v1`}, ${c.conta}, ${ct}, 'concluida')`;
  const chave = `${run}:e1:1`;
  const efeito = JSON.stringify({ tipo: "etiqueta", etiqueta: o.etiqueta ?? "quente", acao: "adicionar", nodeId: "e1", passagem: 1 });
  const em = o.em ?? antes(H);
  await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect, simulated, done_at, created_at, updated_at)
    VALUES (${run}, ${c.cli.id}, ${c.cli.organizationId}, 'e1', 1, ${chave}, 'feito', ${efeito}::jsonb, ${o.simulado ?? false}, ${em}, ${em}, ${em})`;
  return chave;
}

const runs = async (flow: string) =>
  (await db()).$queryRaw<Array<{ trigger_key: string; status: string; state: any; channel_contact_id: string }>>`
    SELECT trigger_key, status, state, channel_contact_id FROM automation_runs WHERE flow_id = ${flow} ORDER BY created_at`;

async function varrer() {
  const r = await (await mod()).varrerGatilhosCrm(await db(), { agora: T0 });
  assert.ok("porGatilho" in r, "varredura bloqueada");
  return r.porGatilho;
}

test("automations.run desligada: bloqueado e nenhuma execução", { skip }, async () => {
  const c = await cenario({ kind: "lead_criado", oficial: true });
  await lead(c.cli, { em: antes(H) });
  const r = await (await mod()).varrerGatilhosCrm(await db(), { agora: T0 });
  assert.deepEqual(r, { bloqueado: "automations.run" });
  assert.equal((await runs(c.flow)).length, 0);
});

test("lead_criado: conta oficial cria 1 execução e 1 contato com origem anuncio; a segunda varredura não cria", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "lead_criado", oficial: true });
  const id = await lead(c.cli, { em: antes(H), phone: "(11) 98765-4321", adId: "ad-1" });
  await lead(c.cli, { em: antes(4 * H) }); // antes da publicação
  await lead(c.cli, { em: antes(H), apagado: true });
  await lead(c.cli, { em: antes(H), phone: null });

  const n1 = await varrer();
  assert.equal(n1.lead_criado.criadas, 1);
  assert.equal(n1.lead_criado.sem_telefone, 1);
  const rs = await runs(c.flow);
  assert.equal(rs.length, 1);
  assert.equal(rs[0].trigger_key, `lead-criado:${id}`);
  assert.equal(rs[0].status, "nova");
  assert.equal(rs[0].state.evento.tipo, "tempo");
  assert.equal(rs[0].state.evento.texto, undefined);
  const [ct] = await (await db()).$queryRaw<Array<{ external_id: string; channel: string; origin_kind: string; origin_ref: string; origin_at: Date }>>`
    SELECT external_id, channel, origin_kind, origin_ref, origin_at FROM channel_contacts WHERE id = ${rs[0].channel_contact_id}`;
  assert.deepEqual(
    { ...ct, origin_at: ct.origin_at.getTime() },
    { external_id: "5511987654321", channel: "whatsapp", origin_kind: "anuncio", origin_ref: "ad-1", origin_at: T0.getTime() },
  );

  const n2 = await varrer();
  assert.equal(n2.lead_criado.criadas, 0);
  assert.equal((await runs(c.flow)).length, 1);
});

test("lead_criado: chip não oficial não cria (D31) e não cria contato", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "lead_criado", oficial: false });
  await lead(c.cli, { em: antes(H) });
  const n = await varrer();
  assert.equal(n.lead_criado.recusadas_d31, 1);
  assert.equal(n.lead_criado.criadas, 0);
  assert.equal((await runs(c.flow)).length, 0);
  const [k] = await (await db()).$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM channel_contacts WHERE channel_account_id = ${c.conta}`;
  assert.equal(k.n, 0);
});

test("lead_criado: conta de Instagram conta como recusado", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "lead_criado", canal: "instagram" });
  await lead(c.cli, { em: antes(H) });
  const n = await varrer();
  assert.equal(n.lead_criado.recusadas_d31, 1);
  assert.equal((await runs(c.flow)).length, 0);
});

test("lead_criado: lead de mais de 24 h não dispara, mesmo com publicação antiga", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "lead_criado", oficial: true, publicada: antes(72 * H) });
  await lead(c.cli, { em: antes(30 * H) });
  const novo = await lead(c.cli, { em: antes(2 * H) });
  await varrer();
  assert.deepEqual((await runs(c.flow)).map((r) => r.trigger_key), [`lead-criado:${novo}`]);
});

test("lead_criado: mesmo telefone em dois leads dá 1 execução (intervalo)", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "lead_criado", oficial: true });
  await lead(c.cli, { em: antes(2 * H), phone: "11977776666" });
  await lead(c.cli, { em: antes(H), phone: "+55 11 97777-6666" });
  const n = await varrer();
  assert.equal(n.lead_criado.criadas, 1);
  assert.equal(n.lead_criado.intervalo, 1);
});

test("etapa_mudou: QUALIFICADO pedido cria 1; VENDA não; lista vazia não dispara", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "etapa_mudou", keywords: ["QUALIFICADO"], oficial: true });
  const vazio = await cenario({ kind: "etapa_mudou", keywords: [], oficial: true, cli: c.cli });
  const l1 = await lead(c.cli, { em: antes(30 * H) });
  const l2 = await lead(c.cli, { em: antes(30 * H) });
  const ev = await etapa(c.cli, l1, "QUALIFICADO", antes(H));
  await etapa(c.cli, l2, "VENDA", antes(H));
  const n = await varrer();
  assert.equal(n.etapa_mudou.criadas, 1);
  assert.deepEqual((await runs(c.flow)).map((r) => r.trigger_key), [`etapa:${ev}`]);
  assert.equal((await runs(vazio.flow)).length, 0);
  assert.equal((await varrer()).etapa_mudou.criadas, 0);
});

test("etapa_mudou: lead apagado e chip não oficial não criam", { skip }, async () => {
  await ligar();
  const ofi = await cenario({ kind: "etapa_mudou", keywords: ["QUALIFICADO"], oficial: true });
  const apagado = await lead(ofi.cli, { em: antes(30 * H), apagado: true });
  await etapa(ofi.cli, apagado, "QUALIFICADO", antes(H));
  const chip = await cenario({ kind: "etapa_mudou", keywords: ["QUALIFICADO"], oficial: false });
  const l = await lead(chip.cli, { em: antes(30 * H) });
  await etapa(chip.cli, l, "QUALIFICADO", antes(H));
  const n = await varrer();
  assert.equal(n.etapa_mudou.recusadas_d31, 1);
  assert.equal((await runs(ofi.flow)).length, 0);
  assert.equal((await runs(chip.flow)).length, 0);
});

test("etiqueta_aplicada: passo real de outro fluxo cria 1; simulado e do próprio fluxo não", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "etiqueta_aplicada", keywords: ["quente"], oficial: true });
  const real = await passoEtiqueta(c, {});
  await passoEtiqueta(c, { simulado: true });
  await passoEtiqueta(c, { deFluxo: c.flow });
  await passoEtiqueta(c, { etiqueta: "frio" });
  const n = await varrer();
  assert.equal(n.etiqueta_aplicada.criadas, 1);
  assert.deepEqual((await runs(c.flow)).filter((r) => r.trigger_key).map((r) => r.trigger_key), [`etiqueta:${real}`]);
  assert.equal((await varrer()).etiqueta_aplicada.criadas, 0);
});

test("etiqueta_aplicada em chip não oficial: contato que escreveu há 2 h cria; há 30 h não", { skip }, async () => {
  await ligar();
  const c = await cenario({ kind: "etiqueta_aplicada", keywords: ["quente"], oficial: false });
  const recente = await passoEtiqueta(c, { ultimaEntrada: antes(2 * H) });
  await passoEtiqueta(c, { ultimaEntrada: antes(30 * H) });
  const n = await varrer();
  assert.equal(n.etiqueta_aplicada.criadas, 1);
  assert.equal(n.etiqueta_aplicada.recusadas_d31, 1);
  assert.deepEqual((await runs(c.flow)).map((r) => r.trigger_key), [`etiqueta:${recente}`]);
});

test("isolamento: lead, evento e passo do cliente A nunca criam execução no fluxo do cliente B", { skip }, async () => {
  await ligar();
  const a = await cenario({ kind: "lead_criado", oficial: true });
  const etiquetaA = await cenario({ kind: "etiqueta_aplicada", keywords: ["quente"], oficial: true, cli: a.cli });
  const la = await lead(a.cli, { em: antes(H) });
  await etapa(a.cli, la, "QUALIFICADO", antes(H));
  await passoEtiqueta(etiquetaA, {});
  const bLead = await cenario({ kind: "lead_criado", oficial: true });
  const bEtapa = await cenario({ kind: "etapa_mudou", keywords: ["QUALIFICADO"], oficial: true, cli: bLead.cli });
  const bEtiq = await cenario({ kind: "etiqueta_aplicada", keywords: ["quente"], oficial: true, cli: bLead.cli });
  await varrer();
  assert.equal((await runs(a.flow)).length, 1);
  for (const b of [bLead, bEtapa, bEtiq]) assert.equal((await runs(b.flow)).length, 0, b.flow);
});
