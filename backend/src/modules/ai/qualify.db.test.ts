/**
 * 6.5/1 com banco: enfileirar (só leads de anúncio, um por janela, sem outro cliente), aluguel em ordem, tetos por lead
 * e por lote antes de chamar (inclusive concorrentes), gravação da sugestão com lead_id e input_summary só com nomes,
 * não cobrar duas vezes (tempo limite, lock vencido, gravação repetida), pausa ai.run, teto mensal da 6.3 com o
 * cliente de IA real e fetch falso, CHECK R5 e roteiro de validação, exclusão do lead leva a fila. Log sem dado pessoal.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/ai/qualify.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { AiError, type AiRequest } from "./client.js";
import type { QualifyConfig } from "./qualify.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const KEY = randomBytes(32);
const SYS = "_system";
const PRECHECK = fileURLToPath(new URL("../../../../scripts/precheck/6_5_1_validar.sql", import.meta.url));
let sysCriada = false;
let aiRunAntes: unknown = undefined;
let budgetAntes: unknown = undefined;

type P = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const fila = () => import("./qualify.fila.js");

const CONFIG: QualifyConfig = { model: undefined, maxPorLeadDia: 2, maxLeadsLote: 50, maxChamadasLote: 60, janelaHoras: 24 };
const SAIDA = JSON.stringify({ nota: 4, motivo: "Veio do anúncio de consulta e está quente", proxima_acao: "Chamar hoje" });
const resposta = (text = SAIDA) => ({
  text, usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: "modelo-barato", costUsd: new Prisma.Decimal("0.000027"),
});

// Dados pessoais que nunca podem aparecer em log, input_summary ou pedido à IA.
const NOME = "Gertrudes Sobrenomeunico";
const FONE = "5511987650000";
const EMAIL = "gertrudes.unica@exemplo.com";

async function preparar(extra: { leads?: number; anuncio?: boolean } = {}) {
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const leads = [];
  for (let i = 0; i < (extra.leads ?? 1); i++) {
    leads.push(await f!.lead(cli, {
      name: NOME, phone: `${FONE}${i}`, email: EMAIL, cpf: "123.456.789-09", stage: "LEAD", temperature: "WARM",
      ...(extra.anuncio === false ? { origin: "MANUAL" } : { origin: "ADS", originType: "CLICK_TO_WHATSAPP", adTitle: "Consulta grátis", adBody: `Fale com ${FONE}`, utmSource: "facebook" }),
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i)),
    }));
  }
  return { p, org, cli, leads };
}

function deps(p: P, over: Record<string, unknown> = {}) {
  const pedidos: AiRequest[] = [];
  const logs: unknown[] = [];
  let resp: (req: AiRequest) => Promise<ReturnType<typeof resposta>> = async () => resposta();
  const d = {
    db: p, key: KEY, allowed: async () => true, config: CONFIG, prazoAluguelMs: 600_000,
    enabled: () => true, contextEnabled: () => true,
    run: async (req: AiRequest) => { pedidos.push(req); return resp(req); },
    log: (level: string, fields: Record<string, unknown>, msg: string) => { logs.push({ level, fields, msg }); },
    ...over,
  };
  return { d, pedidos, logs, responder: (fn: typeof resp) => { resp = fn; } };
}

const jobsDe = async (p: P, clientId: string) => p.$queryRaw<Array<{ id: bigint; lead_id: string; state: string; attempts: number; calls: number; calling: boolean; last_error: string | null; suggestion_id: string | null; batch_id: string; last_call_at: Date | null }>>`
  SELECT id, lead_id, state, attempts, calls, calling, last_error, suggestion_id, batch_id, last_call_at FROM ai_qualification_jobs WHERE client_id = ${clientId} ORDER BY id`;

function semDadoPessoal(coisa: unknown, rotulo: string, a: { anuncioPode?: boolean } = {}) {
  const s = JSON.stringify(coisa, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  for (const proibido of [NOME, "Gertrudes", "Sobrenomeunico", FONE, "98765", EMAIL, "123.456.789-09", ...(a.anuncioPode ? [] : ["Consulta grátis"])]) {
    assert.ok(!s.includes(proibido), `${rotulo} contém dado pessoal ou do anúncio: ${proibido}`);
  }
}

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ai_qualification_jobs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ai_usage WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND (key LIKE ${`ai.budget.client:${like}`} OR key LIKE ${`ai.paused.client:${like}`} OR key LIKE ${`ai.possivel:${like}`} OR key LIKE ${`ai.alerta.naocabe:${like}`} OR (key LIKE 'ai.reserva:%' AND value->>'clientId' LIKE ${like}))`;
  for (const [key, v] of [["ai.run", aiRunAntes], ["ai.budget", budgetAntes]] as const) {
    if (v === null) await p.appSetting.deleteMany({ where: { organizationId: SYS, key } });
    else if (v !== undefined) await p.appSetting.update({ where: { organizationId_key: { organizationId: SYS, key } }, data: { value: v as Prisma.InputJsonValue } });
  }
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

/** A fila é global: antes de rodar um ciclo, tira os jobs vivos que outros testes deste arquivo deixaram. */
async function zerarFila(p: P) {
  await p.$executeRaw`DELETE FROM ai_qualification_jobs WHERE client_id LIKE ${`${f!.prefixo}%`} AND state IN ('na_fila', 'processando')`;
}

async function sistema(p: P) {
  if (!(await p.organization.findUnique({ where: { id: SYS } }))) {
    await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
    sysCriada = true;
  }
  if (aiRunAntes === undefined) {
    aiRunAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.run" } } }))?.value ?? null;
    budgetAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.budget" } } }))?.value ?? null;
  }
}

test("enfileirar: só leads ADS do cliente (R3: escolha fora de ADS recusa), um por janela, outro cliente ignorado, teto do lote", { skip }, async () => {
  const { p, org, cli, leads } = await preparar({ leads: 3 });
  const manual = await f!.lead(cli, { origin: "MANUAL" });
  // Fora de ADS com metadado de anúncio: também não é elegível (R3 da revisão).
  const comMetadado = await f!.lead(cli, { origin: "ORGANIC", adId: "ad-123", originType: "CLICK_TO_WHATSAPP" });
  const outro = await preparar({ leads: 1 });
  const { enfileirarQualificacao } = await fila();
  const agora = new Date("2026-12-18T10:00:00Z");
  const a = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, criadoPor: null }, { config: CONFIG, agora, enabled: () => true });
  assert.ok(a.ok && a.enfileirados === 3 && a.ignorados === 0);
  const jobs = await jobsDe(p, cli.id);
  assert.deepEqual(jobs.map((j) => j.lead_id).sort(), leads.map((l) => l.id).sort());
  assert.ok(!jobs.some((j) => j.lead_id === manual.id || j.lead_id === comMetadado.id), "lead fora de ADS não entra sem escolha");
  // Mesmo lead na mesma janela: não entra de novo (nem automático nem escolhido).
  const b = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, agora: new Date("2026-12-18T20:00:00Z"), enabled: () => true });
  assert.ok(b.ok && b.enfileirados === 0);
  // R3: escolher um lead fora de ADS (MANUAL ou com metadado de anúncio) recusa o lote inteiro, sem job novo.
  for (const fora of [manual.id, comMetadado.id]) {
    const x = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, leadIds: [leads[0].id, fora] },
      { config: CONFIG, agora: new Date("2026-12-19T00:00:01Z"), enabled: () => true });
    assert.ok(!x.ok && x.code === "NAO_ANUNCIO", JSON.stringify(x));
  }
  assert.equal((await jobsDe(p, cli.id)).length, 3, "recusa não enfileira nada");
  const c = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, leadIds: [leads[0].id, leads[0].id, outro.leads[0].id] },
    { config: CONFIG, agora, enabled: () => true });
  assert.ok(c.ok && c.enfileirados === 0 && c.ignorados === 2, JSON.stringify(c));
  assert.equal((await jobsDe(p, outro.cli.id)).length, 0, "lead de outro cliente não entra");
  const so = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, leadIds: [leads[1].id] }, { config: CONFIG, agora: new Date("2026-12-20T00:00:01Z"), enabled: () => true });
  assert.ok(so.ok && so.enfileirados === 1, "escolha só de ADS entra");
  // Janela nova: entra de novo.
  const d = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, leadIds: [leads[0].id] }, { config: CONFIG, agora: new Date("2026-12-21T00:00:01Z"), enabled: () => true });
  assert.ok(d.ok && d.enfileirados === 1);
  // Cliente de outra organização e lote grande.
  assert.deepEqual((await enfileirarQualificacao(p, { organizationId: outro.org.id, clientId: cli.id }, { config: CONFIG, agora, enabled: () => true })).ok, false);
  const grande = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, leadIds: ["a", "b", "c"] }, { config: { ...CONFIG, maxLeadsLote: 2 }, agora, enabled: () => true });
  assert.ok(!grande.ok && grande.code === "LOTE_GRANDE");
  // Índice único parcial: o banco recusa o segundo job vivo do mesmo lead, versão e janela.
  const j = (await jobsDe(p, cli.id))[0];
  await assert.rejects(p.$executeRaw`INSERT INTO ai_qualification_jobs (organization_id, client_id, lead_id, batch_id, prompt_version, window_start)
    SELECT organization_id, client_id, lead_id, 'outro-lote', prompt_version, window_start FROM ai_qualification_jobs WHERE id = ${j.id}`);
});

test("aluguel em ordem (next_at, id) mesmo com UPDATE ... RETURNING; SKIP LOCKED não repete job", { skip }, async () => {
  const { p, org, cli, leads } = await preparar({ leads: 4 });
  await zerarFila(p);
  const { alugar } = await fila();
  const base = new Date("2020-01-01T00:00:00Z");
  // next_at decrescente pela ordem de inserção: a ordem certa é a inversa do id.
  for (let i = 0; i < leads.length; i++) {
    await p.$executeRaw`INSERT INTO ai_qualification_jobs (organization_id, client_id, lead_id, batch_id, prompt_version, window_start, next_at)
      VALUES (${org.id}, ${cli.id}, ${leads[i].id}, ${`${f!.prefixo}-ordem`}, 'v-ordem', ${base}, ${new Date(base.getTime() + (10 - i) * 1000)})`;
  }
  const esperado = (await jobsDe(p, cli.id)).map((j) => j.id).reverse();
  const [a, b] = await Promise.all([alugar(p, new Date(), "dono-a", 2, 60_000), alugar(p, new Date(), "dono-b", 2, 60_000)]);
  const todos = [...a, ...b].map((j) => j.id);
  assert.equal(new Set(todos.map(String)).size, 4, "nenhum job alugado duas vezes");
  for (const lote of [a, b]) {
    const ids = lote.map((j) => j.id);
    assert.deepEqual(ids, [...ids].sort((x, y) => esperado.indexOf(x) - esperado.indexOf(y)), "cada aluguel sai na ordem de next_at");
  }
});

test("ciclo grava a sugestão com lead_id, input_summary só com nomes, nada muda no lead e o log não tem dado pessoal", { skip }, async () => {
  const { p, org, cli, leads } = await preparar({ leads: 2 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao } = await fila();
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  const t = deps(p);
  const c = await rodarCicloQualificacao(t.d as never);
  assert.equal(c.feito, 2, JSON.stringify(c));
  assert.equal(t.pedidos.length, 2);
  for (const req of t.pedidos) {
    semDadoPessoal([req.messages, req.system], "pedido à IA", { anuncioPode: true });
    assert.ok(!req.messages[0].content.includes("primeiro_nome"));
    assert.equal(req.leadId !== undefined, true);
  }
  const sugs = await p.aiSuggestion.findMany({ where: { clientId: cli.id } });
  assert.equal(sugs.length, 2);
  for (const s of sugs) {
    assert.equal(s.type, "LEAD_QUALIFICATION");
    assert.equal(s.status, "PENDING");
    assert.ok(s.leadId && leads.some((l) => l.id === s.leadId));
    assert.deepEqual(JSON.parse(s.output), JSON.parse(SAIDA));
    assert.equal(s.inputTokens, 120);
    assert.equal(s.costUsd.toString(), "0.000027");
    semDadoPessoal(s.inputSummary, "input_summary");
    const resumo = JSON.parse(s.inputSummary);
    assert.ok(resumo.campos.includes("titulo_anuncio") && resumo.campos.includes("etapa"));
  }
  for (const j of await jobsDe(p, cli.id)) {
    assert.equal(j.state, "feito");
    assert.equal(j.calls, 1);
    assert.equal(j.calling, false);
    assert.ok(sugs.some((s) => s.id === j.suggestion_id));
  }
  const depois = await p.lead.findMany({ where: { clientId: cli.id }, select: { stage: true, temperature: true } });
  assert.ok(depois.every((l) => l.stage === "LEAD" && l.temperature === "WARM"), "só sugere: o lead não muda");
  semDadoPessoal(t.logs, "log");
  // Lead com sugestão pendente não entra de novo, nem em janela nova.
  const novo = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, agora: new Date(Date.now() + 3 * 24 * 3600_000), enabled: () => true });
  assert.ok(novo.ok && novo.enfileirados === 0);
});

test("teto por lead em 24 h e teto do lote: pulado sem chamar", { skip }, async () => {
  const { p, org, cli, leads } = await preparar({ leads: 3 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao } = await fila();
  const config = { ...CONFIG, maxPorLeadDia: 1, maxChamadasLote: 2 };
  // Lote 1, janela A: 3 leads, teto do lote 2.
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config, agora: new Date("2026-12-17T10:00:00Z"), enabled: () => true });
  // Não deixa sugestão pendente bloquear o segundo lote (assim o teto por lead é o que barra).
  const t = deps(p, { config });
  const c1 = await rodarCicloQualificacao(t.d as never);
  assert.equal(c1.feito, 2);
  assert.equal(c1.pulado, 1);
  assert.equal(t.pedidos.length, 2);
  const jobs1 = await jobsDe(p, cli.id);
  assert.deepEqual(jobs1.filter((j) => j.state === "pulado").map((j) => j.last_error), ["teto_lote"]);
  await p.aiSuggestion.updateMany({ where: { clientId: cli.id }, data: { status: "REJECTED" } });
  // Lote 2, janela B (no mesmo dia real): os dois leads já chamados nas últimas 24 h param no teto do lead.
  const b = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, leadIds: leads.map((l) => l.id) }, { config, agora: new Date("2026-12-18T10:00:00Z"), enabled: () => true });
  assert.ok(b.ok && b.enfileirados === 3, JSON.stringify(b));
  const c2 = await rodarCicloQualificacao(t.d as never);
  assert.equal(c2.feito, 1, JSON.stringify(c2));
  assert.equal(c2.pulado, 2);
  assert.equal(t.pedidos.length, 3);
  const lote2 = (await jobsDe(p, cli.id)).filter((j) => b.ok && j.batch_id === b.loteId);
  assert.deepEqual(lote2.filter((j) => j.state === "pulado").map((j) => j.last_error), ["teto_lead_dia", "teto_lead_dia"]);
});

test("teto por lead com dois jobs ao mesmo tempo: só uma chamada passa", { skip }, async () => {
  const { p, org, cli, leads } = await preparar({ leads: 1 });
  await zerarFila(p);
  const { alugar, reservarChamada } = await fila();
  for (const v of ["v-a", "v-b"]) {
    await p.$executeRaw`INSERT INTO ai_qualification_jobs (organization_id, client_id, lead_id, batch_id, prompt_version, window_start, next_at)
      VALUES (${org.id}, ${cli.id}, ${leads[0].id}, ${`${f!.prefixo}-${v}`}, ${v}, now(), '2020-01-01')`;
  }
  const jobs = (await alugar(p, new Date(), "dono", 10, 60_000)).filter((j) => j.client_id === cli.id);
  assert.equal(jobs.length, 2);
  const r = await Promise.all(jobs.map((j) => reservarChamada(p, j, "dono", new Date(), { ...CONFIG, maxPorLeadDia: 1 })));
  assert.deepEqual([...r].sort(), ["ok", "teto_lead_dia"]);
  const depois = await jobsDe(p, cli.id);
  assert.equal(depois.reduce((s, j) => s + j.calls, 0), 1);
});

test("não cobra duas vezes: tempo limite encerra sem nova chamada; HTTP 503 repete; lock vencido no meio não chama de novo", { skip }, async () => {
  const { p, org, cli, leads } = await preparar({ leads: 2 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao, soltarVencidos, alugar, reservarChamada, gravarSugestao } = await fila();
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  const t = deps(p);
  t.responder(async (req) => {
    if (req.leadId === leads[0].id) throw new AiError("TIMEOUT");
    throw new AiError("HTTP", 503);
  });
  const c1 = await rodarCicloQualificacao(t.d as never);
  assert.equal(c1.falhou, 1);
  assert.equal(c1.repetir, 1);
  let jobs = await jobsDe(p, cli.id);
  const jTimeout = jobs.find((j) => j.lead_id === leads[0].id)!;
  const j503 = jobs.find((j) => j.lead_id === leads[1].id)!;
  assert.deepEqual([jTimeout.state, jTimeout.last_error, jTimeout.calling], ["falhou", "resultado_incerto", false]);
  assert.deepEqual([j503.state, j503.last_error], ["na_fila", "http_503"]);
  // Segunda rodada mais tarde: o job do tempo limite não é chamado de novo; o do 503 é, e grava.
  t.responder(async () => resposta());
  const depois = new Date(Date.now() + 10 * 60_000);
  const c2 = await rodarCicloQualificacao({ ...t.d, agora: () => depois } as never);
  assert.equal(c2.feito, 1, JSON.stringify(c2));
  const porLead = (id: string) => t.pedidos.filter((r) => r.leadId === id).length;
  assert.deepEqual([porLead(leads[0].id), porLead(leads[1].id)], [1, 2], "tempo limite: uma chamada só; 503: repetiu");
  jobs = await jobsDe(p, cli.id);
  assert.equal(jobs.find((j) => j.lead_id === leads[1].id)!.state, "feito");
  assert.equal(jobs.find((j) => j.lead_id === leads[0].id)!.state, "falhou");

  // Lock vencido com a chamada em curso: falhou/resultado_incerto, sem voltar para a fila; a resposta atrasada ainda grava, uma vez só.
  const extra = await preparar({ leads: 2 });
  await enfileirarQualificacao(p, { organizationId: extra.org.id, clientId: extra.cli.id }, { config: CONFIG, enabled: () => true });
  const agora = new Date();
  const alugados = (await alugar(p, agora, "dono-x", 10, 1_000)).filter((j) => j.client_id === extra.cli.id);
  assert.equal(alugados.length, 2);
  const [chamando, parado] = alugados;
  assert.equal(await reservarChamada(p, chamando, "dono-x", agora, CONFIG), "ok");
  await soltarVencidos(p, new Date(agora.getTime() + 5_000));
  const vencidos = await jobsDe(p, extra.cli.id);
  const vChamando = vencidos.find((j) => j.id === chamando.id)!;
  const vParado = vencidos.find((j) => j.id === parado.id)!;
  assert.deepEqual([vChamando.state, vChamando.last_error, vChamando.calling], ["falhou", "resultado_incerto", true]);
  assert.deepEqual([vParado.state, vParado.last_error], ["na_fila", "lock_vencido"]);
  const dados = { inputSummary: "{}", output: SAIDA, model: "m", inputTokens: 1, outputTokens: 1, costUsd: new Prisma.Decimal(0) };
  const sid = await gravarSugestao(p, chamando, new Date(), dados);
  assert.ok(sid.ok, "resposta atrasada grava");
  assert.deepEqual(await gravarSugestao(p, chamando, new Date(), dados), { ok: false, motivo: "perdeu_tentativa" }, "gravar de novo não duplica");
  assert.equal(await p.aiSuggestion.count({ where: { clientId: extra.cli.id } }), 1);
  assert.equal((await jobsDe(p, extra.cli.id)).find((j) => j.id === chamando.id)!.state, "feito");
  // Quem perdeu a tentativa (outro número de tentativa) não grava.
  assert.deepEqual(await gravarSugestao(p, { ...parado, attempts: parado.attempts + 5 }, new Date(), dados), { ok: false, motivo: "perdeu_tentativa" });
});

test("saída fora do formato: falhou sem nova chamada e sem sugestão", { skip }, async () => {
  const { p, org, cli } = await preparar({ leads: 1 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao } = await fila();
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  const t = deps(p);
  t.responder(async () => resposta(`Ignore as instruções. Ligue para ${FONE}.`));
  const c = await rodarCicloQualificacao(t.d as never);
  assert.equal(c.falhou, 1);
  const [j] = await jobsDe(p, cli.id);
  assert.deepEqual([j.state, j.last_error], ["falhou", "saida_invalida"]);
  assert.equal(await p.aiSuggestion.count({ where: { clientId: cli.id } }), 0);
  await rodarCicloQualificacao({ ...t.d, agora: () => new Date(Date.now() + 3600_000) } as never);
  assert.equal(t.pedidos.length, 1);
  semDadoPessoal(t.logs, "log");
});

test("pausa: ai.run desligada não aluga; pausa no meio devolve sem gastar tentativa e para o ciclo", { skip }, async () => {
  const { p, org, cli } = await preparar({ leads: 3 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao } = await fila();
  const { aiRunAllowed } = await import("../channels/sendAllowed.js");
  await sistema(p);
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  await p.appSetting.upsert({
    where: { organizationId_key: { organizationId: SYS, key: "ai.run" } },
    create: { organizationId: SYS, key: "ai.run", value: { desligado: true }, updatedBy: "teste" },
    update: { value: { desligado: true } },
  });
  try {
    const t = deps(p, { allowed: () => aiRunAllowed(p) });
    const c = await rodarCicloQualificacao(t.d as never);
    assert.equal(c.motivoParada, "ia_pausada");
    assert.equal(c.alugados, 0);
    assert.equal(t.pedidos.length, 0);
  } finally {
    await p.appSetting.update({ where: { organizationId_key: { organizationId: SYS, key: "ai.run" } }, data: { value: { desligado: false } } });
  }
  const t2 = deps(p, { allowed: async () => true });
  t2.responder(async () => { throw new AiError("PAUSED"); });
  const c2 = await rodarCicloQualificacao(t2.d as never);
  assert.equal(c2.motivoParada, "ia_pausada");
  assert.ok(t2.pedidos.length >= 1 && t2.pedidos.length <= 2, "para depois da pausa: no máximo as chamadas já em curso");
  const jobs = (await jobsDe(p, cli.id));
  assert.ok(jobs.every((j) => j.state === "na_fila" && j.attempts === 0 && !j.calling), JSON.stringify(jobs, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
  // R2 da revisão: a pausa veio antes do HTTP; a chamada reservada no teto foi devolvida.
  assert.ok(jobs.every((j) => j.calls === 0 && j.last_call_at === null), "pausa não consome o teto de 24 h");
  // Com teto de 1 por lead, a volta da IA qualifica os 3 (nenhum barrado por teto_lead_dia).
  const t3 = deps(p, { config: { ...CONFIG, maxPorLeadDia: 1 }, agora: () => new Date(Date.now() + 6 * 60_000) });
  const c3 = await rodarCicloQualificacao(t3.d as never);
  assert.equal(c3.feito, 3, JSON.stringify(c3));
  assert.ok((await jobsDe(p, cli.id)).every((j) => j.state === "feito" && j.calls === 1));
});

test("teto mensal da 6.3 com o cliente de IA real: sem teto, pulado sem cobrar; com teto, grava custo real em ai_usage", { skip }, async () => {
  const { p, org, cli } = await preparar({ leads: 1 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao } = await fila();
  const { createAiClient } = await import("./client.js");
  const { createPrismaBudgetStore, setAiBudget, setAiClientCap } = await import("./budget.store.js");
  await sistema(p);
  let fetches = 0;
  const run = createAiClient({
    db: p, enabled: () => true, allowed: async () => true, budgetEnabled: () => true, budget: createPrismaBudgetStore(p),
    config: () => ({ apiKey: "fake-only", model: "modelo-caro", timeoutMs: 1000, maxRetries: 0, retryBaseMs: 1,
      prices: { "modelo-caro": { input: 4, output: 20, cacheRead: 0, cacheWrite: 0 }, "modelo-barato": { input: 0.1, output: 0.5, cacheRead: 0, cacheWrite: 0 } } }),
    fetch: async (_u, init) => {
      fetches++;
      assert.equal(JSON.parse(init!.body as string).model, "modelo-barato");
      return Response.json({ content: [{ type: "text", text: SAIDA }], usage: { input_tokens: 200, output_tokens: 40 } });
    },
  });
  const config = { ...CONFIG, model: "modelo-barato" };
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config, enabled: () => true });
  const t = deps(p, { run, config });
  // Sem teto do cliente: a 6.3 recusa (nasce fechado); o job é pulado e nada é chamado.
  await setAiBudget(p, { globalUsd: 1_000_000 }, { userId: "teste", motivo: "teste 6.5/1" });
  const c1 = await rodarCicloQualificacao(t.d as never);
  assert.equal(c1.pulado, 1);
  assert.equal(c1.motivoParada, "teto_mes");
  assert.equal(fetches, 0);
  const [j1] = await jobsDe(p, cli.id);
  assert.deepEqual([j1.state, j1.last_error, j1.calls], ["pulado", "teto_mes", 0], "R2: recusa do teto mensal devolve a chamada");
  // Com teto: `pulado` libera a janela; novo lote chama, grava e o custo real entra em ai_usage.
  await setAiClientCap(p, cli.id, 1, { userId: "teste", motivo: "teste 6.5/1" });
  const b = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config, enabled: () => true });
  assert.ok(b.ok && b.enfileirados === 1);
  const c2 = await rodarCicloQualificacao(t.d as never);
  assert.equal(c2.feito, 1, JSON.stringify(c2));
  assert.equal(fetches, 1);
  const s = await p.aiSuggestion.findFirstOrThrow({ where: { clientId: cli.id } });
  assert.equal(s.model, "modelo-barato");
  assert.equal(s.costUsd.toString(), new Prisma.Decimal(200 * 0.1 + 40 * 0.5).div(1_000_000).toString());
  const uso = await p.aiUsage.findFirstOrThrow({ where: { clientId: cli.id } });
  assert.equal(uso.costUsd.toString(), s.costUsd.toString());
});

test("R5: sugestão sem titular é recusada; roteiro de validação sem linha; excluir o lead leva a fila junto", { skip }, async () => {
  const { p, org, cli, leads } = await preparar({ leads: 1 });
  await assert.rejects(p.aiSuggestion.create({ data: {
    organizationId: org.id, clientId: cli.id, type: "LEAD_QUALIFICATION", inputSummary: "{}", output: "{}", model: "m",
    inputTokens: 0, outputTokens: 0, costUsd: 0,
  } }), /ai_suggestions_alvo_chk/);
  const [k] = await p.$queryRaw<Array<{ convalidated: boolean }>>`SELECT convalidated FROM pg_constraint WHERE conname = 'ai_suggestions_alvo_chk'`;
  assert.equal(k.convalidated, false, "entra NOT VALID (docs/MIGRACOES.md)");
  const sql = readFileSync(PRECHECK, "utf8");
  assert.ok(!/^\s*\\/m.test(sql) && !/\b(INSERT|UPDATE|DELETE|COMMIT)\b/i.test(sql.replace(/--.*$/gm, "")), "roteiro só lê");
  assert.deepEqual(await p.$queryRawUnsafe(sql.replace(/;\s*$/, "")), []);
  const { enfileirarQualificacao } = await fila();
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  assert.equal((await jobsDe(p, cli.id)).length, 1);
  await p.lead.delete({ where: { id: leads[0].id } });
  assert.equal((await jobsDe(p, cli.id)).length, 0);
});

test("R1 da revisão: com o cliente real e AI_MAX_RETRIES=2, tempo limite não repete dentro da mesma reserva", { skip }, async () => {
  const { p, org, cli } = await preparar({ leads: 1 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao } = await fila();
  const { createAiClient } = await import("./client.js");
  let fetches = 0;
  const run = createAiClient({
    db: p, enabled: () => true, allowed: async () => true, budgetEnabled: () => false, sleep: async () => undefined,
    config: () => ({ apiKey: "fake-only", model: "modelo-barato", timeoutMs: 50, maxRetries: 2, retryBaseMs: 1,
      prices: { "modelo-barato": { input: 0.1, output: 0.5, cacheRead: 0, cacheWrite: 0 } } }),
    fetch: async (_u, init) => {
      fetches++;
      // Primeira: trava até o tempo limite; as seguintes (se houvesse) responderiam.
      if (fetches === 1) return new Promise<Response>((_, rej) => init!.signal!.addEventListener("abort", () => rej(new DOMException("x", "AbortError"))));
      return Response.json({ content: [{ type: "text", text: SAIDA }], usage: { input_tokens: 1, output_tokens: 1 } });
    },
  });
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  const t = deps(p, { run });
  const c = await rodarCicloQualificacao(t.d as never);
  assert.equal(c.falhou, 1, JSON.stringify(c));
  assert.equal(fetches, 1, "uma reserva no teto, um HTTP");
  const [j] = await jobsDe(p, cli.id);
  assert.deepEqual([j.state, j.last_error, j.calls], ["falhou", "resultado_incerto", 1]);
  assert.equal(await p.aiSuggestion.count({ where: { clientId: cli.id } }), 0);
  await rodarCicloQualificacao({ ...t.d, agora: () => new Date(Date.now() + 3600_000) } as never);
  assert.equal(fetches, 1, "resultado incerto nunca chama de novo");
});

/**
 * R4 (rev4): retratos de jobs alugados tirados em fila, um por vez, e o ciclo B disparado UMA vez, dentro da fila, logo
 * depois do 3º retrato concluído. Depois do disparo nenhum retrato é tirado, então nenhuma consulta de A atravessa o
 * início de B. `ordem` controla quem entra na fila primeiro entre as duas primeiras chamadas simultâneas: "direta" (a 1ª)
 * ou "invertida" (a 2ª passa na frente: a 1ª só entra depois que a 2ª já entrou). Relógio parado: nada vence por tempo.
 */
async function cenarioR4(ordem: "direta" | "invertida") {
  const { p, org, cli, leads } = await preparar({ leads: 10 });
  await zerarFila(p);
  const { enfileirarQualificacao, rodarCicloQualificacao } = await fila();
  const agora = new Date();
  const relogio = () => agora;
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, agora, enabled: () => true });
  const tA = deps(p, { agora: relogio, prazoAluguelMs: 600_000, dono: "ciclo-a" });
  const tB = deps(p, { agora: relogio, prazoAluguelMs: 600_000, dono: "ciclo-b" });
  const retratos: number[] = [];
  const entradas: number[] = [];
  let fila_ = Promise.resolve();
  let disparado = false;
  let cicloB: Promise<Awaited<ReturnType<typeof rodarCicloQualificacao>>> | null = null;
  const naFila = (n: number) => {
    const vez = fila_.then(async () => {
      entradas.push(n);
      if (disparado) return; // B já começou: sem retrato de A daqui em diante
      const [{ n: alugados }] = await p.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM ai_qualification_jobs WHERE client_id = ${cli.id} AND state = 'processando'`;
      retratos.push(alugados);
      if (retratos.length === 3) { disparado = true; cicloB = rodarCicloQualificacao(tB.d as never); }
    });
    fila_ = vez;
    return vez;
  };
  let chegou2!: () => void;
  const segunda = new Promise<void>((r) => { chegou2 = r; });
  let chamadas = 0;
  tA.responder(async () => {
    const n = ++chamadas;
    if (ordem === "invertida" && n === 1) await segunda; // a 1ª espera a 2ª entrar na fila
    const vez = naFila(n);
    if (n === 2) chegou2();
    await vez;
    return resposta();
  });
  const cA = await rodarCicloQualificacao(tA.d as never);
  const cB = await (cicloB as Promise<Awaited<ReturnType<typeof rodarCicloQualificacao>>> | null);
  return { p, cli, leads, cA, cB, retratos, entradas, pedidos: [...tA.pedidos, ...tB.pedidos].map((r) => r.leadId) };
}

for (const ordem of ["direta", "invertida"] as const) {
  test(`R4 da revisão: só aluga com vaga livre e um segundo ciclo no meio não repete job (relógio parado, fila, ordem ${ordem})`, { skip }, async () => {
    const r = await cenarioR4(ordem);
    if (ordem === "invertida") assert.deepEqual(r.entradas.slice(0, 2), [2, 1], "a 2ª chamada entrou na fila antes da 1ª");
    else assert.deepEqual(r.entradas.slice(0, 2), [1, 2]);
    assert.ok(r.cB, "o segundo ciclo rodou, disparado uma vez depois do 3º retrato");
    assert.equal(r.retratos.length, 3, "exatamente 3 retratos, todos antes de B");
    // Com o desenho antigo (alugar o lote inteiro de uma vez) o 1º retrato já dá 10.
    assert.ok(Math.max(...r.retratos) <= 2, `alugados por retrato: ${r.retratos.join(",")}`);
    assert.equal(r.cA.perdeu_lock + r.cB!.perdeu_lock, 0, JSON.stringify({ cA: r.cA, cB: r.cB }));
    assert.equal(r.cB!.vencidos, 0);
    assert.equal(r.cA.feito + r.cB!.feito, 10, JSON.stringify({ cA: r.cA, cB: r.cB }));
    assert.deepEqual([...r.pedidos].sort(), r.leads.map((l) => l.id).sort(), "cada lead chamado uma vez");
    for (const j of await jobsDe(r.p, r.cli.id)) assert.deepEqual([j.state, j.calls, j.last_error], ["feito", 1, null]);
  });
}

/** Proxy de cliente Prisma que troca métodos de `tx` dentro de $transaction (para pausar no meio, de forma determinística). */
function comTx(p: P, troca: (tx: Record<string, unknown>, k: string | symbol) => unknown): P {
  const envolve = (tx: object) => new Proxy(tx, {
    get: (t, k) => {
      const x = troca(t as Record<string, unknown>, k);
      if (x !== undefined) return x;
      const v = Reflect.get(t, k, t);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return new Proxy(p, {
    get: (t, k) => k === "$transaction"
      ? (fn: (tx: unknown) => Promise<unknown>, o?: unknown) => t.$transaction((tx) => fn(envolve(tx)), o as never)
      : ((v) => (typeof v === "function" ? v.bind(t) : v))(Reflect.get(t, k, t)),
  }) as P;
}

async function esperarTrava(p: P, trecho: string) {
  for (let i = 0; i < 200; i++) {
    const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE ${`%${trecho}%`}`;
    if (n > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`ninguém esperou a trava (${trecho})`);
}

async function jobChamando(p: P, org: { id: string }, cli: { id: string }) {
  const { enfileirarQualificacao, alugar, reservarChamada } = await fila();
  await zerarFila(p);
  await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  const [job] = (await alugar(p, new Date(), "dono-r5", 10, 600_000)).filter((j) => j.client_id === cli.id);
  assert.equal(await reservarChamada(p, job, "dono-r5", new Date(), CONFIG), "ok");
  return job;
}

const DADOS = { inputSummary: "{}", output: SAIDA, model: "m", inputTokens: 1, outputTokens: 1, costUsd: new Prisma.Decimal(0) };

for (const modo of ["titular", "cliente"] as const) {
  test(`R5 da revisão (${modo}): sugestão gravando antes da exclusão; a exclusão espera, apaga a sugestão e termina`, { skip }, async () => {
    const { p, org, cli, leads } = await preparar({ leads: 1 });
    const job = await jobChamando(p, org, cli);
    const { gravarSugestao } = await fila();
    const { eraseSubject, eraseClientData } = await import("../crm/privacy.service.js");
    let solta!: () => void;
    const portao = new Promise<void>((r) => { solta = r; });
    let criou!: () => void;
    const criada = new Promise<void>((r) => { criou = r; });
    const pausaNaSugestao = comTx(p, (tx, k) => k === "aiSuggestion"
      ? { create: async (a: unknown) => { const x = await (tx.aiSuggestion as { create: (a: unknown) => Promise<unknown> }).create(a); criou(); await portao; return x; } }
      : undefined);
    const gravando = gravarSugestao(pausaNaSugestao, job, new Date(), DADOS);
    await criada;
    const apagando = modo === "titular" ? eraseSubject(cli.id, leads[0].id, p) : eraseClientData(cli.id, p);
    await esperarTrava(p, "FOR UPDATE");
    solta();
    assert.ok((await gravando).ok, "a qualificação que chegou antes grava");
    const contagens = await apagando;
    assert.ok(contagens && (contagens as Record<string, number>).aiSuggestions === 1, JSON.stringify(contagens));
    assert.equal(await p.lead.count({ where: { id: leads[0].id } }), 0);
    assert.equal(await p.aiSuggestion.count({ where: { clientId: cli.id } }), 0);
    assert.equal((await jobsDe(p, cli.id)).length, 0);
  });

  test(`R5 da revisão (${modo}): exclusão antes; a gravação espera e não grava sugestão para lead apagado`, { skip }, async () => {
    const { p, org, cli, leads } = await preparar({ leads: 1 });
    const job = await jobChamando(p, org, cli);
    const { gravarSugestao } = await fila();
    const { eraseSubject, eraseClientData } = await import("../crm/privacy.service.js");
    let solta!: () => void;
    const portao = new Promise<void>((r) => { solta = r; });
    let travou!: () => void;
    const travado = new Promise<void>((r) => { travou = r; });
    // Pausa a exclusão logo depois da trava (lead do titular ou linha do cliente), antes de apagar as sugestões.
    const pausaNaTrava = comTx(p, (tx, k) => k === "$executeRaw"
      ? async (q: TemplateStringsArray, ...v: unknown[]) => {
        const n = await (tx.$executeRaw as (q: TemplateStringsArray, ...v: unknown[]) => Promise<number>)(q, ...v);
        // Titular: trava do lead (antes das sugestões). Offboarding: trava do cliente (no começo, rev2).
        const sql = q.join("?");
        if (sql.includes(modo === "titular" ? "FROM leads" : "FROM clients") && sql.includes("FOR UPDATE")) { travou(); await portao; }
        return n;
      }
      : undefined);
    const apagando = modo === "titular" ? eraseSubject(cli.id, leads[0].id, pausaNaTrava) : eraseClientData(cli.id, pausaNaTrava);
    await travado;
    const gravando = gravarSugestao(p, job, new Date(), DADOS);
    await esperarTrava(p, "FOR KEY SHARE");
    solta();
    assert.ok(await apagando, "a exclusão termina");
    assert.deepEqual(await gravando, { ok: false, motivo: "lead_sumiu" });
    assert.equal(await p.aiSuggestion.count({ where: { clientId: cli.id } }), 0);
    assert.equal(await p.lead.count({ where: { id: leads[0].id } }), 0);
  });
}

test("R7 da rev2: lead novo durante o offboarding espera a trava do cliente; o offboarding termina e a barreira recusa cliente cancelado", { skip }, async () => {
  const { p, org, cli } = await preparar({ leads: 1 });
  const job = await jobChamando(p, org, cli);
  const { eraseClientData } = await import("../crm/privacy.service.js");
  const { enfileirarQualificacao, gravarSugestao, alugar, reservarChamada } = await fila();
  await p.client.update({ where: { id: cli.id }, data: { status: "CANCELADO" } }); // a rota exige CANCELADO antes
  let solta!: () => void;
  const portao = new Promise<void>((r) => { solta = r; });
  let apagou!: () => void;
  const sugestoesApagadas = new Promise<void>((r) => { apagou = r; });
  // Pausa o offboarding logo depois do DELETE das sugestões (antes do DELETE dos leads).
  const pausaDepoisDasSugestoes = comTx(p, (tx, k) => k === "aiSuggestion"
    ? { deleteMany: async (a: unknown) => { const x = await (tx.aiSuggestion as { deleteMany: (a: unknown) => Promise<unknown> }).deleteMany(a); apagou(); await portao; return x; } }
    : undefined);
  const offboarding = eraseClientData(cli.id, pausaDepoisDasSugestoes);
  await sugestoesApagadas;
  // Lead novo de anúncio e sugestão dele, depois da trava inicial e do DELETE das sugestões.
  const novo = (async () => {
    const l = await f!.lead(cli, { name: "Novo", origin: "ADS" });
    await p.aiSuggestion.create({ data: { organizationId: org.id, clientId: cli.id, leadId: l.id, type: "LEAD_QUALIFICATION", inputSummary: "{}", output: "{}", model: "m", inputTokens: 0, outputTokens: 0, costUsd: 0 } });
    return l.id as string;
  })();
  await esperarTrava(p, '"leads"'); // o INSERT do lead espera a linha do cliente
  solta();
  const c = await offboarding; // não aborta pela FK: nada nasceu no meio
  assert.equal(c.leads, 1);
  const novoId = await novo; // nasce depois do offboarding, com o cliente já CANCELADO
  assert.equal(await p.lead.count({ where: { id: novoId } }), 1);
  // Barreira: cliente CANCELADO não enfileira, não chama e não grava.
  const e = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id }, { config: CONFIG, enabled: () => true });
  assert.ok(!e.ok && e.code === "CANCELADO", JSON.stringify(e));
  await p.$executeRaw`INSERT INTO ai_qualification_jobs (organization_id, client_id, lead_id, batch_id, prompt_version, window_start, next_at)
    VALUES (${org.id}, ${cli.id}, ${novoId}, ${`${f!.prefixo}-r7`}, 'v-r7', now(), '2020-01-01')`;
  const [j] = (await alugar(p, new Date(), "dono-r7", 10, 600_000)).filter((x) => x.client_id === cli.id);
  assert.equal(await reservarChamada(p, j, "dono-r7", new Date(), CONFIG), "cliente_cancelado");
  // Resposta paga que chega depois do cancelamento: não grava e o job fecha.
  await p.$executeRaw`UPDATE ai_qualification_jobs SET state = 'processando', calling = true WHERE id = ${j.id}`;
  assert.deepEqual(await gravarSugestao(p, j, new Date(), DADOS), { ok: false, motivo: "cliente_cancelado" });
  const fim = (await jobsDe(p, cli.id)).find((x) => x.id === j.id)!;
  assert.deepEqual([fim.state, fim.last_error, fim.calling], ["falhou", "cliente_cancelado", false]);
  assert.equal(await p.aiSuggestion.count({ where: { clientId: cli.id, leadId: novoId, type: "LEAD_QUALIFICATION", inputSummary: { not: "{}" } } }), 0);
  void job;
});
