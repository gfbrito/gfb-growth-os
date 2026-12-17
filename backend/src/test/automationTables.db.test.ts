/**
 * IG.3a-e e IG.3a-e2: channel_contacts e tabelas do motor (só schema; nada grava até a IG.3b).
 * Só SQL cru: o cliente Prisma gerado é compartilhado e pode não ter as tabelas.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import { stepKey, MAX_PASSAGENS } from "../modules/automations/stepKey.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = enabled ? novaFabrica() : null;
const TROCA = /troca de dono por UPDATE não é aceita; libere a conta e crie outra/;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_links WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = NULL, current_version_id = NULL WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE external_id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

let n = 0;
const novoId = (t: string) => `${f!.prefixo}-${t}-${++n}`;

type Cli = { id: string; org: string };
async function cliente(org?: string): Promise<Cli> {
  const c = await f!.cliente(org ? { id: org } : undefined);
  return { id: c.id, org: c.organizationId };
}

async function conta(c: Cli, canal = "instagram"): Promise<string> {
  const p = await db();
  const id = novoId("ca");
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, ${canal}, ${id}, ${c.id}, ${c.org}, 'CLIENT', 'gfb', 'facebook')`;
  return id;
}

async function contato(c: Cli, contaId: string, ext = novoId("igsid"), canal = "instagram"): Promise<string> {
  const p = await db();
  const id = novoId("cc");
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
    VALUES (${id}, ${contaId}, ${c.id}, ${c.org}, ${canal}, ${ext}, now())`;
  return id;
}

async function fluxo(c: Cli, status = "rascunho", contaId: string | null = null): Promise<string> {
  const p = await db();
  const id = novoId("fl");
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status, updated_at)
    VALUES (${id}, ${c.id}, ${c.org}, ${contaId}, 'Fluxo', ${status}, now())`;
  return id;
}

async function versao(c: Cli, flowId: string, v = 1): Promise<string> {
  const p = await db();
  const id = novoId("fv");
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash)
    VALUES (${id}, ${flowId}, ${c.id}, ${c.org}, ${v}, 1, '{"nodes":[]}'::jsonb, 'h')`;
  return id;
}

async function gatilho(c: Cli, flowId: string, o: { kind?: string; validFor?: number | null } = {}): Promise<void> {
  const p = await db();
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, valid_for_seconds, updated_at)
    VALUES (${novoId("tg")}, ${flowId}, ${c.id}, ${c.org}, ${o.kind ?? "comentario"}, ${o.validFor ?? null}, now())`;
}

type Base = { c: Cli; contaId: string; contatoId: string; flowId: string; versionId: string };
async function base(): Promise<Base> {
  const c = await cliente();
  const contaId = await conta(c);
  const contatoId = await contato(c, contaId);
  const flowId = await fluxo(c, "no_ar");
  const versionId = await versao(c, flowId);
  return { c, contaId, contatoId, flowId, versionId };
}

async function execucao(b: Base, o: { status?: string; triggerKey?: string | null; contatoId?: string; contaId?: string } = {}): Promise<string> {
  const p = await db();
  const id = novoId("run");
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, trigger_key, status, updated_at)
    VALUES (${id}, ${b.c.id}, ${b.c.org}, ${b.flowId}, ${b.versionId}, ${o.contaId ?? b.contaId}, ${o.contatoId ?? b.contatoId}, ${o.triggerKey ?? null}, ${o.status ?? "nova"}, now())`;
  return id;
}

async function passo(c: Cli, runId: string, nodeId: string, passagem: number, chave?: string): Promise<void> {
  const p = await db();
  const k = chave ?? stepKey({ clientId: c.id, runId, nodeId, passagem });
  await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, updated_at)
    VALUES (${runId}, ${c.id}, ${c.org}, ${nodeId}, ${passagem}, ${k}, now())`;
}

test("contato: único por conta e external_id; cliente é o da conta", { skip }, async () => {
  const c = await cliente();
  const outro = await cliente(c.org);
  const a = await conta(c);
  const b = await conta(c);
  const ext = novoId("igsid");
  await contato(c, a, ext);
  await assert.rejects(contato(c, a, ext), /23505.*Key \(channel_account_id, external_id\)/);
  await contato(c, b, ext);
  await assert.rejects(contato(outro, a), /channel_contacts_channel_account_id_client_id_fkey/);
});

test("contato: UPDATE de dono falha com a mensagem do gatilho; last_inbound_at muda", { skip }, async () => {
  const p = await db();
  const c = await cliente();
  const outro = await cliente(c.org);
  const a = await conta(c);
  const b = await conta(c);
  await conta(outro);
  const id = await contato(c, a);
  await assert.rejects(p.$executeRaw`UPDATE channel_contacts SET client_id = ${outro.id} WHERE id = ${id}`, TROCA);
  await assert.rejects(p.$executeRaw`UPDATE channel_contacts SET channel_account_id = ${b} WHERE id = ${id}`, TROCA);
  await p.$executeRaw`UPDATE channel_contacts SET last_inbound_at = now(), username = 'ana' WHERE id = ${id}`;
  // IG.4b-e: etiquetas, campos e origem nascem vazios; origem e campos fora do formato são recusados
  const [novo] = await p.$queryRaw<Array<{ tags: string[]; custom_fields: unknown; origin_kind: string | null }>>`
    SELECT tags, custom_fields, origin_kind FROM channel_contacts WHERE id = ${id}`;
  assert.deepEqual(novo, { tags: [], custom_fields: {}, origin_kind: null });
  await p.$executeRaw`UPDATE channel_contacts SET tags = ARRAY['vip'], custom_fields = '{"email":"a@b.c"}'::jsonb, origin_kind = 'post', origin_ref = 'm1', origin_at = now() WHERE id = ${id}`;
  await assert.rejects(p.$executeRaw`UPDATE channel_contacts SET origin_kind = 'outro' WHERE id = ${id}`, /channel_contacts_origin_kind_chk/);
  await assert.rejects(p.$executeRaw`UPDATE channel_contacts SET custom_fields = '[]'::jsonb WHERE id = ${id}`, /channel_contacts_custom_fields_obj_chk/);
  const [r] = await p.$queryRaw<Array<{ ok: boolean; client_id: string }>>`
    SELECT last_inbound_at IS NOT NULL AS ok, client_id FROM channel_contacts WHERE id = ${id}`;
  assert.deepEqual(r, { ok: true, client_id: c.id });
});

test("contato: channel fora da lista falha", { skip }, async () => {
  const p = await db();
  const c = await cliente();
  const a = await conta(c);
  await assert.rejects(
    p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
      VALUES (${novoId("cc")}, ${a}, ${c.id}, ${c.org}, 'outro', 'x', now())`,
    /channel_contacts_channel_chk/,
  );
});

test("fluxo e versão: versão de outro cliente falha; (flow_id, version) único; status fora da lista falha", { skip }, async () => {
  const p = await db();
  const c = await cliente();
  const outro = await cliente(c.org);
  const fl = await fluxo(c);
  await assert.rejects(versao(outro, fl), /automation_flow_versions_flow_id_client_id_fkey/);
  const v1 = await versao(c, fl, 1);
  await assert.rejects(versao(c, fl, 1), /23505.*Key \(flow_id, version\)/);
  await versao(c, fl, 2);
  await assert.rejects(fluxo(c, "outro"), /automation_flows_status_chk/);
  await assert.rejects(
    p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash)
      VALUES (${novoId("fv")}, ${fl}, ${c.id}, ${c.org}, 3, 0, '{}'::jsonb, 'h')`,
    /automation_flow_versions_schema_version_chk/,
  );

  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = ${v1}, current_version_id = ${v1} WHERE id = ${fl}`;
  await assert.rejects(p.$executeRaw`DELETE FROM automation_flow_versions WHERE id = ${v1}`, /automation_flows_(draft|current)_version_id_id_fkey/);
});

test("gatilho: valid_for_seconds até 7 dias ou nulo; kind fora da lista falha; padrões", { skip }, async () => {
  const p = await db();
  const c = await cliente();
  const fl = await fluxo(c);
  await assert.rejects(gatilho(c, fl, { validFor: 604801 }), /automation_triggers_valid_for_chk/);
  await assert.rejects(gatilho(c, fl, { validFor: 0 }), /automation_triggers_valid_for_chk/);
  await gatilho(c, fl, { validFor: 604800 });
  await gatilho(c, fl, { validFor: null });
  await assert.rejects(gatilho(c, fl, { kind: "outro" }), /automation_triggers_kind_v2_chk/);
  // 4.3-e: os gatilhos do CRM e do WhatsApp entram, um teste por nome
  for (const kind of ["lead_criado", "etapa_mudou", "etiqueta_aplicada", "mensagem_recebida", "sem_resposta", "aniversario"]) await gatilho(c, fl, { kind });
  await assert.rejects(gatilho(await cliente(c.org), fl), /automation_triggers_flow_id_client_id_fkey/);

  const r = await p.$queryRaw<Array<{ media_ids: string[]; keywords: string[]; min_interval_seconds: number; all_posts: boolean; enabled: boolean }>>`
    SELECT media_ids, keywords, min_interval_seconds, all_posts, enabled FROM automation_triggers WHERE flow_id = ${fl} ORDER BY id`;
  assert.deepEqual(r[0], { media_ids: [], keywords: [], min_interval_seconds: 86400, all_posts: false, enabled: true });
  await assert.rejects(p.$executeRaw`UPDATE automation_triggers SET keywords = NULL WHERE flow_id = ${fl}`, /23502/);
});

test("execução: uma aberta por fluxo e contato; concluída libera a próxima", { skip }, async () => {
  const p = await db();
  const b = await base();
  const r1 = await execucao(b);
  const ABERTA = /23505.*Key \(flow_id, channel_contact_id\)/;
  await assert.rejects(execucao(b), ABERTA);
  await assert.rejects(execucao(b, { status: "aguardando" }), ABERTA);
  await p.$executeRaw`UPDATE automation_runs SET status = 'concluida', finished_at = now() WHERE id = ${r1}`;
  await execucao(b);
  await assert.rejects(execucao(b, { status: "outro" }), /automation_runs_status_chk/);
});

test("IG.8/b-e: execução nasce real; modo fora da lista é recusado; passo nasce não simulado", { skip }, async () => {
  const p = await db();
  const b = await base();
  const r1 = await execucao(b);
  const [row] = await p.$queryRaw<Array<{ mode: string }>>`SELECT mode FROM automation_runs WHERE id = ${r1}`;
  assert.equal(row.mode, "real");
  await p.$executeRaw`UPDATE automation_runs SET mode = 'sem_envio' WHERE id = ${r1}`;
  await assert.rejects(p.$executeRaw`UPDATE automation_runs SET mode = 'outro' WHERE id = ${r1}`, /automation_runs_mode_chk/);
  const [col] = await p.$queryRaw<Array<{ d: string | null }>>`
    SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'automation_run_steps' AND column_name = 'simulated'`;
  assert.equal(col.d, "false");
});

test("execução: o mesmo item de entrada não abre duas execuções do mesmo fluxo", { skip }, async () => {
  const p = await db();
  const b = await base();
  const r1 = await execucao(b, { triggerKey: "ig:comment:1" });
  await p.$executeRaw`UPDATE automation_runs SET status = 'concluida' WHERE id = ${r1}`;
  await assert.rejects(execucao(b, { triggerKey: "ig:comment:1" }), /23505.*Key \(flow_id, trigger_key\)/);
  await execucao(b, { triggerKey: "ig:comment:2", status: "parada" });
  await execucao(b, { status: "parada" });
  await execucao(b, { status: "parada" });
});

test("execução: contato, fluxo e versão de outro cliente falham", { skip }, async () => {
  const b = await base();
  const outro = await cliente(b.c.org);
  const contatoOutro = await contato(outro, await conta(outro));
  await assert.rejects(execucao(b, { contatoId: contatoOutro }), /automation_runs_channel_contact_id_channel_account_id_fkey/);
  const bOutro = await base();
  await assert.rejects(execucao({ ...b, flowId: bOutro.flowId }), /automation_runs_flow_id_client_id_fkey/);
  await assert.rejects(execucao({ ...b, versionId: bOutro.versionId }), /automation_runs_flow_version_id_flow_id_fkey/);
});

// IG.3a-e2: conta e versão presas ao mesmo cliente e ao mesmo fluxo.
test("fluxo: conta de outro cliente falha; conta do próprio cliente e conta nula passam", { skip }, async () => {
  const p = await db();
  const c = await cliente();
  const outro = await cliente(c.org);
  const contaOutro = await conta(outro);
  await assert.rejects(fluxo(c, "rascunho", contaOutro), /automation_flows_channel_account_id_client_id_fkey/);
  const fl = await fluxo(c, "rascunho", await conta(c));
  await fluxo(c);
  await assert.rejects(
    p.$executeRaw`UPDATE automation_flows SET channel_account_id = ${contaOutro} WHERE id = ${fl}`,
    /automation_flows_channel_account_id_client_id_fkey/,
  );
});

test("execução: conta de outro cliente falha, mesmo com contato dessa conta", { skip }, async () => {
  const b = await base();
  const outro = await cliente(b.c.org);
  const contaOutro = await conta(outro);
  const contatoOutro = await contato(outro, contaOutro);
  await assert.rejects(
    execucao(b, { contaId: contaOutro, contatoId: contatoOutro }),
    /automation_runs_channel_account_id_client_id_fkey/,
  );
});

test("execução: conta diferente da conta do contato falha; a mesma conta passa", { skip }, async () => {
  const b = await base();
  const outraConta = await conta(b.c);
  await assert.rejects(execucao(b, { contaId: outraConta }), /automation_runs_channel_contact_id_channel_account_id_fkey/);
  await execucao(b, { contatoId: await contato(b.c, outraConta), contaId: outraConta });
});

test("versão de outro fluxo do mesmo cliente falha no fluxo e na execução", { skip }, async () => {
  const p = await db();
  const b = await base();
  const fl2 = await fluxo(b.c);
  const v2 = await versao(b.c, fl2);
  await assert.rejects(
    p.$executeRaw`UPDATE automation_flows SET current_version_id = ${v2} WHERE id = ${b.flowId}`,
    /automation_flows_current_version_id_id_fkey/,
  );
  await assert.rejects(
    p.$executeRaw`UPDATE automation_flows SET draft_version_id = ${v2} WHERE id = ${b.flowId}`,
    /automation_flows_draft_version_id_id_fkey/,
  );
  await assert.rejects(execucao({ ...b, versionId: v2 }), /automation_runs_flow_version_id_flow_id_fkey/);

  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = ${b.versionId}, current_version_id = ${b.versionId} WHERE id = ${b.flowId}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL WHERE id = ${b.flowId}`;
  await execucao(b);
});

test("contato: canal diferente do canal da conta falha", { skip }, async () => {
  const p = await db();
  const c = await cliente();
  const ig = await conta(c);
  const wa = await conta(c, "whatsapp");
  const MESMO_CANAL = /canal do contato diferente do canal da conta/;
  await assert.rejects(contato(c, ig, novoId("x"), "whatsapp"), MESMO_CANAL);
  const id = await contato(c, wa, novoId("x"), "whatsapp");
  await assert.rejects(p.$executeRaw`UPDATE channel_contacts SET channel = 'instagram' WHERE id = ${id}`, MESMO_CANAL);
});

test("passo: a chave do stepKey não grava duas vezes; passagem 1 e 2 do mesmo nó entram", { skip }, async () => {
  const p = await db();
  const b = await base();
  const run = await execucao(b);
  await passo(b.c, run, "pedir_email", 1);
  const k1 = stepKey({ clientId: b.c.id, runId: run, nodeId: "pedir_email", passagem: 1 });
  await assert.rejects(passo(b.c, run, "outro_no", 1, k1), /23505.*Key \(idempotency_key\)/);
  await assert.rejects(passo(b.c, run, "pedir_email", 1, "outra-chave"), /23505.*Key \(run_id, node_id, passagem\)/);

  // e-mail inválido: o mesmo nó de novo, com chave nova
  await passo(b.c, run, "pedir_email", 2);
  await passo(b.c, run, "pedir_email", MAX_PASSAGENS);
  await assert.rejects(passo(b.c, run, "pedir_email", MAX_PASSAGENS + 1, "k-4"), /automation_run_steps_passagem_chk/);
  await assert.rejects(passo(b.c, run, "pedir_email", 0, "k-0"), /automation_run_steps_passagem_chk/);
  await assert.rejects(
    p.$executeRaw`UPDATE automation_run_steps SET state = 'outro' WHERE run_id = ${run}`,
    /automation_run_steps_state_chk/,
  );

  const outro = await cliente(b.c.org);
  await assert.rejects(passo(outro, run, "x", 1), /automation_run_steps_run_id_client_id_fkey/);

  const [antes] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${run}`;
  assert.equal(antes.n, 3);
  await p.$executeRaw`DELETE FROM automation_runs WHERE id = ${run}`;
  const [depois] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${run}`;
  assert.equal(depois.n, 0);
});

test("cliente com contato não sai por DELETE (RESTRICT)", { skip }, async () => {
  const p = await db();
  const c = await cliente();
  await contato(c, await conta(c));
  await assert.rejects(p.$executeRaw`DELETE FROM clients WHERE id = ${c.id}`, /_client_id_fkey/);
});

test("pg_indexes, pg_constraint e pg_trigger têm os objetos", { skip }, async () => {
  const p = await db();
  const idx = await p.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema()
      AND indexname IN ('automation_runs_aberta_uniq', 'automation_runs_fila_idx', 'channel_contacts_conta_externo_uniq', 'channel_accounts_id_client_id_key')
    ORDER BY indexname`;
  assert.deepEqual(idx.map((i) => i.indexname), [
    "automation_runs_aberta_uniq", "automation_runs_fila_idx", "channel_accounts_id_client_id_key", "channel_contacts_conta_externo_uniq",
  ]);
  const abertas = /WHERE \(status = ANY \(ARRAY\['nova'::text, 'esperando'::text, 'aguardando'::text\]\)\)/;
  assert.match(idx[0].indexdef, /UNIQUE INDEX .*\(flow_id, channel_contact_id\)/);
  assert.match(idx[0].indexdef, abertas);
  assert.match(idx[1].indexdef, /\(next_run_at\)/);
  assert.match(idx[1].indexdef, abertas);

  const trg = await p.$queryRaw<Array<{ tabela: string; tgname: string }>>`
    SELECT c.relname::text AS tabela, t.tgname::text AS tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE NOT t.tgisinternal AND t.tgfoid = 'recusa_troca_de_dono_contato()'::regprocedure`;
  assert.deepEqual(trg, [{ tabela: "channel_contacts", tgname: "channel_contacts_recusa_troca_de_dono" }]);

  const tabelas = ["channel_contacts", "automation_flows", "automation_flow_versions", "automation_triggers", "automation_runs", "automation_run_steps"];
  const chk = await p.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT k.conname::text AS conname, k.convalidated FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relname = ANY(${tabelas}) AND k.contype = 'c' ORDER BY 1`;
  // CHECKs acrescentados depois em tabela já existente entram NOT VALID (docs/MIGRACOES.md, N-1).
  const depois = new Set([
    "automation_runs_mode_chk", "automation_triggers_kind_v2_chk", "channel_contacts_custom_fields_obj_chk", "channel_contacts_origin_kind_chk",
    "channel_contacts_whatsapp_opt_in_category_chk", "channel_contacts_whatsapp_opt_in_source_chk", "channel_contacts_whatsapp_opt_in_todos_chk",
  ]);
  const daIg3a = chk.filter((k) => !depois.has(k.conname));
  // o kind_chk da IG.3a virou automation_triggers_kind_v2_chk (4.3-e)
  assert.equal(daIg3a.length, 8);
  assert.ok(daIg3a.every((k) => k.convalidated), "tabela nova: CHECK entra validado");
  assert.deepEqual(chk.filter((k) => depois.has(k.conname)).map((k) => [k.conname, k.convalidated]), [...depois].sort().map((n) => [n, false]));

  // toda tabela nova: client_id e organization_id NOT NULL, client_id com FK RESTRICT para clients
  const cols = await p.$queryRaw<Array<{ tabela: string; n: number }>>`
    SELECT table_name::text AS tabela, count(*)::int AS n FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ANY(${tabelas})
      AND column_name IN ('client_id', 'organization_id') AND is_nullable = 'NO'
    GROUP BY 1 ORDER BY 1`;
  assert.deepEqual(cols.map((r) => r.n), [2, 2, 2, 2, 2, 2]);
  const fks = await p.$queryRaw<Array<{ tabela: string }>>`
    SELECT c.relname::text AS tabela FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE k.contype = 'f' AND k.confrelid = 'clients'::regclass AND k.confdeltype = 'r' AND c.relname = ANY(${tabelas})
    ORDER BY 1`;
  assert.deepEqual(fks.map((r) => r.tabela), [...tabelas].sort());
});

test("IG.7a-l-e: destino do link só https, token na forma, um por nó da versão, preso ao cliente do fluxo", { skip }, async () => {
  const p = await db();
  const b = await base();
  const link = (o: { url?: string; token?: string; node?: string; c?: Cli; versionId?: string } = {}) => {
    const c = o.c ?? b.c;
    return p.$executeRaw`INSERT INTO automation_links (id, client_id, organization_id, flow_id, flow_version_id, node_id, token, destination_url)
      VALUES (${novoId("lk")}, ${c.id}, ${c.org}, ${b.flowId}, ${o.versionId ?? b.versionId}, ${o.node ?? "n1"}, ${o.token ?? novoId("tok").replace(/[^A-Za-z0-9_-]/g, "_").padEnd(16, "x")}, ${o.url ?? "https://exemplo.com.br/a"})`;
  };
  await link();
  await assert.rejects(link(), /23505.*Key \(flow_version_id, node_id\)/);
  await assert.rejects(link({ node: "n2", url: "http://exemplo.com.br" }), /automation_links_https_chk/);
  await assert.rejects(link({ node: "n3", token: "curto" }), /automation_links_token_chk/);
  await assert.rejects(link({ node: "n4", c: await cliente(b.c.org) }), /automation_links_flow_id_client_id_fkey/);
  const outro = await fluxo(b.c);
  await assert.rejects(link({ node: "n5", versionId: await versao(b.c, outro) }), /automation_links_flow_version_id_flow_id_fkey/);
  const [fk] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM pg_constraint k WHERE k.conrelid = 'automation_links'::regclass AND k.contype = 'f'
      AND k.confrelid = 'clients'::regclass AND k.confdeltype = 'r'`;
  assert.equal(fk.n, 1);
});
