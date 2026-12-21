/**
 * 6.5/2 com banco, pelo app inteiro (buildApp, login por cookie): disparo do lote (leadIds e filtro, só anúncio),
 * resumo, papéis, isolamento por organização e por cliente, chaves, lista e ficha do lead com a nota APROVADA (a
 * pendente só como "aguardando"), edição validada e aprovação. Nada chama a IA.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/aiQualification.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SENHA = "Senha-de-teste-123";
const ENV = ["AI_LEAD_QUALIFY_UI_ENABLED", "AI_LEAD_QUALIFY_ENABLED", "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const ligar = (extra: Partial<Record<(typeof ENV)[number], string | undefined>> = {}) => {
  for (const k of ENV) process.env[k] = "1";
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
const J = (nota: unknown, motivo = "Veio do anúncio de consulta", acao = "Chamar hoje") => JSON.stringify({ nota, motivo, proxima_acao: acao });

type P = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  for (const k of ENV) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ai_qualification_jobs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${like}`;
  await f.limpar();
  await p.$disconnect();
});

async function comServidor(fn: (url: string) => Promise<void>): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);
  const { buildApp } = await import("../app.js");
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }); }
}
async function logar(url: string, email: string): Promise<string> {
  const r = await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: SENHA }) });
  assert.equal(r.status, 200, `login ${email}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}
async function pessoa(role: string, o: { clientIds?: string[]; organizationId?: string; modules?: string[] }) {
  return f!.usuario({ role, clientIds: o.clientIds ?? [], modules: o.modules, organizationId: o.organizationId, extra: { passwordHash: await bcrypt.hash(SENHA, 4) } });
}
const chamar = async (url: string, cookie: string | null, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
};

test("6.5/2 disparo: chaves, login, papéis, escopo, só anúncio, filtro e resumo", { skip }, async () => {
  const p = await db();
  const cliA: any = await f!.cliente();
  const cliA2: any = await f!.cliente({ id: cliA.organizationId });
  const cliB: any = await f!.cliente();
  const ads = [await f!.lead(cliA, { origin: "ADS", temperature: "HOT" }), await f!.lead(cliA, { origin: "ADS", temperature: "COLD" })];
  const manual: any = await f!.lead(cliA, { origin: "MANUAL", temperature: "HOT" });
  const adsA2: any = await f!.lead(cliA2, { origin: "ADS" });
  const adsB: any = await f!.lead(cliB, { origin: "ADS" });
  const dono = await pessoa("OWNER", { organizationId: cliA.organizationId });
  const gestorA = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["crm"] });
  const gestorSemCrm = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["automacoes"] });
  const colab = await pessoa("COLLABORATOR", { organizationId: cliA.organizationId });
  const donoB = await pessoa("OWNER", { organizationId: cliB.organizationId });
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    const cG = await logar(url, gestorA.email as string);
    const cGs = await logar(url, gestorSemCrm.email as string);
    const cC = await logar(url, colab.email as string);
    const cB = await logar(url, donoB.email as string);
    const post = (c: string | null, body: unknown) => chamar(url, c, "POST", "/api/ai/qualification/batches", body);

    // chave de UI desligada: 404 antes do login
    ligar({ AI_LEAD_QUALIFY_UI_ENABLED: undefined });
    assert.equal((await post(cD, { clientId: cliA.id, leadIds: [ads[0].id] })).status, 404);
    assert.equal((await post(null, {})).status, 404);
    ligar();
    // login e papéis
    assert.equal((await post(null, { clientId: cliA.id, leadIds: [ads[0].id] })).status, 401);
    assert.equal((await post(cC, { clientId: cliA.id, leadIds: [ads[0].id] })).status, 403);
    assert.equal((await post(cGs, { clientId: cliA.id, leadIds: [ads[0].id] })).status, 403, "gestor sem o módulo do CRM");
    // corpo
    assert.equal((await post(cD, { leadIds: [ads[0].id] })).status, 400);
    assert.equal((await post(cD, { clientId: cliA.id })).json.code, "INVALID_BODY");
    assert.equal((await post(cD, { clientId: cliA.id, leadIds: [], })).json.code, "INVALID_LEADS");
    assert.equal((await post(cD, { clientId: cliA.id, leadIds: [ads[0].id], filtro: {} })).json.code, "INVALID_BODY");
    assert.equal((await post(cD, { clientId: cliA.id, filtro: { origin: "ORGANIC" } })).json.code, "INVALID_FILTER");
    // isolamento: outro cliente da mesma org que o gestor não enxerga, e outra organização
    assert.ok([403, 404].includes((await post(cG, { clientId: cliA2.id, leadIds: [adsA2.id] })).status), "cliente que o gestor não tem");
    assert.equal((await post(cB, { clientId: cliA.id, leadIds: [ads[0].id] })).status, 404);
    assert.equal((await post(cD, { clientId: cliB.id, leadIds: [adsB.id] })).status, 404);
    // lead de outro cliente no lote do meu cliente: ignorado, sem entrar
    const cruzado = await post(cD, { clientId: cliA.id, leadIds: [adsB.id] });
    assert.equal(cruzado.status, 202);
    assert.equal(cruzado.json.enfileirados, 0);
    assert.equal((await p.$queryRaw<any[]>`SELECT 1 FROM ai_qualification_jobs WHERE lead_id = ${adsB.id}`).length, 0);
    // lead que não é de anúncio recusa o lote inteiro
    const naoAds = await post(cD, { clientId: cliA.id, leadIds: [ads[0].id, manual.id] });
    assert.deepEqual([naoAds.status, naoAds.json.code], [400, "NAO_ANUNCIO"]);
    // flag da fila desligada ou pré-requisito faltando: recusa honesta
    ligar({ AI_LEAD_QUALIFY_ENABLED: undefined });
    assert.deepEqual([(await post(cD, { clientId: cliA.id, leadIds: [ads[0].id] })).status, (await post(cD, { clientId: cliA.id, leadIds: [ads[0].id] })).json.code], [409, "DISABLED"]);
    ligar({ AI_BUDGET_ENABLED: undefined });
    assert.equal((await post(cD, { clientId: cliA.id, leadIds: [ads[0].id] })).json.code, "NOT_READY");
    ligar();
    // filtro: só ADS do cliente, respeita temperatura
    const quente = await post(cG, { clientId: cliA.id, filtro: { temperature: "HOT" } });
    assert.equal(quente.status, 202);
    assert.equal(quente.json.enfileirados, 1);
    const jobs = await p.$queryRaw<any[]>`SELECT lead_id, organization_id, created_by FROM ai_qualification_jobs WHERE batch_id = ${quente.json.loteId}`;
    assert.deepEqual(jobs.map((j) => j.lead_id), [ads[0].id]);
    assert.equal(jobs[0].organization_id, cliA.organizationId);
    assert.equal(jobs[0].created_by, gestorA.id);
    // de novo na mesma janela: ninguém entra
    assert.equal((await post(cD, { clientId: cliA.id, filtro: { temperature: "HOT" } })).json.enfileirados, 0);
    // filtro sem resultado
    const vazio = await post(cD, { clientId: cliA.id, filtro: { temperature: "INACTIVE" } });
    assert.deepEqual([vazio.status, vazio.json.loteId, vazio.json.enfileirados], [200, null, 0]);
    // escolha por id
    const um = await post(cD, { clientId: cliA.id, leadIds: [ads[1].id] });
    assert.deepEqual([um.status, um.json.enfileirados], [202, 1]);

    // resumo do lote: escopo, formato e isolamento
    const get = (c: string | null, id: string, cli = cliA.id) => chamar(url, c, "GET", `/api/ai/qualification/batches/${id}?clientId=${cli}`);
    const r = await get(cG, quente.json.loteId);
    assert.deepEqual([r.status, r.json.total, r.json.estados, r.json.concluido], [200, 1, { na_fila: 1 }, false]);
    assert.equal((await get(null, quente.json.loteId)).status, 401);
    assert.ok([403, 404].includes((await get(cC, quente.json.loteId)).status), "colaborador sem acesso");
    assert.equal((await get(cB, quente.json.loteId)).status, 404, "outra organização");
    assert.equal((await get(cD, quente.json.loteId, cliA2.id)).status, 404, "lote de outro cliente");
    assert.equal((await get(cD, "nao-e-uuid")).status, 404);
    assert.equal((await get(cD, "00000000-0000-0000-0000-000000000000")).status, 404);
    ligar({ AI_LEAD_QUALIFY_UI_ENABLED: undefined });
    assert.equal((await get(cD, quente.json.loteId)).status, 404);
  });
  void adsA2;
});

test("6.5/2 lista e ficha: só a nota aprovada vira dado; pendente é 'aguardando'; só quem aprova vê; edição validada", { skip }, async () => {
  const p = await db();
  const cli: any = await f!.cliente();
  const l1: any = await f!.lead(cli, { origin: "ADS" });
  const l2: any = await f!.lead(cli, { origin: "ADS" });
  const l3: any = await f!.lead(cli, { origin: "ADS" });
  const l4: any = await f!.lead(cli, { origin: "ADS" });
  const sug = (leadId: string, output: string, status: string, extra: object = {}) => p.aiSuggestion.create({
    data: { organizationId: cli.organizationId, clientId: cli.id, leadId, type: "LEAD_QUALIFICATION", inputSummary: "campos", output, model: "m", inputTokens: 1, outputTokens: 1, costUsd: "0.0001", status, ...extra },
  });
  const aprovada = await sug(l1.id, J(5), "APPROVED", { reviewedAt: new Date("2026-12-10T12:00:00Z") });
  await sug(l2.id, J(4), "PENDING");
  await sug(l3.id, J(1), "REJECTED", { reviewedAt: new Date("2026-12-10T12:00:00Z") });
  await sug(l4.id, J(2), "EDITED", { editedOutput: J(3, "Editado pela agência", "Visitar"), reviewedAt: new Date("2026-12-11T12:00:00Z") });
  await sug(l4.id, J(5), "PENDING");
  const dono = await pessoa("OWNER", { organizationId: cli.organizationId });
  const colab = await pessoa("COLLABORATOR", { clientIds: [cli.id], modules: ["crm"] });
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    const cC = await logar(url, colab.email as string);
    const lista = async (c: string) => {
      const r = await chamar(url, c, "GET", `/api/crm/leads?clientId=${cli.id}&limit=50`);
      assert.equal(r.status, 200);
      return new Map<string, any>(r.json.leads.map((l: any) => [l.id, l]));
    };
    // chave desligada: a resposta do CRM não muda
    ligar({ AI_LEAD_QUALIFY_UI_ENABLED: undefined });
    let m = await lista(cD);
    assert.ok(!("qualificacao" in m.get(l1.id)) && !("qualificacaoPendente" in m.get(l1.id)));
    ligar();
    m = await lista(cD);
    assert.deepEqual(m.get(l1.id).qualificacao, { nota: 5, motivo: "Veio do anúncio de consulta", proximaAcao: "Chamar hoje", aprovadaEm: "2026-12-10T12:00:00.000Z", editada: false });
    assert.equal(m.get(l1.id).qualificacaoPendente, false);
    assert.deepEqual([m.get(l2.id).qualificacao, m.get(l2.id).qualificacaoPendente], [null, true], "pendente nunca é fato");
    assert.deepEqual([m.get(l3.id).qualificacao, m.get(l3.id).qualificacaoPendente], [null, false], "rejeitada nunca aparece");
    assert.deepEqual([m.get(l4.id).qualificacao.nota, m.get(l4.id).qualificacao.motivo, m.get(l4.id).qualificacao.editada, m.get(l4.id).qualificacaoPendente], [3, "Editado pela agência", true, true]);
    // quem não aprova não recebe o campo
    const mc = await lista(cC);
    assert.ok(!("qualificacao" in mc.get(l1.id)));
    // ficha
    const t = await chamar(url, cD, "GET", `/api/crm/leads/${l1.id}/timeline`);
    assert.equal(t.json.lead.qualificacao.nota, 5);
    const t2 = await chamar(url, cD, "GET", `/api/crm/leads/${l2.id}/timeline`);
    assert.deepEqual([t2.json.lead.qualificacao, t2.json.lead.qualificacaoPendente], [null, true]);
    const tc = await chamar(url, cC, "GET", `/api/crm/leads/${l1.id}/timeline`);
    assert.ok(!("qualificacao" in tc.json.lead));

    // edição e aprovação (tela 6.11): formato validado
    const pend = await chamar(url, cD, "GET", `/api/ai/suggestions?clientId=${cli.id}`);
    const s2 = pend.json.sugestoes.find((s: any) => s.tipo === "LEAD_QUALIFICATION" && s.texto === J(4));
    const edit = (texto: string, versao: string) => chamar(url, cD, "PATCH", `/api/ai/suggestions/${s2.id}`, { texto, versao });
    for (const ruim of ["oi", J(7), J(3, ""), J(3, "m", "x".repeat(141)), J(3, "x".repeat(281))]) {
      const r = await edit(ruim, s2.versao);
      assert.deepEqual([r.status, r.json.code], [400, "INVALID_FORMAT"], ruim.slice(0, 20));
    }
    const ok = await edit(` ${J(2, " Pouco interesse ", " Esperar ")} `, s2.versao);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.textoEditado, J(2, "Pouco interesse", "Esperar"), "grava o JSON normalizado");
    // ainda pendente: não é fato
    assert.equal((await lista(cD)).get(l2.id).qualificacao, null);
    const ap = await chamar(url, cD, "POST", `/api/ai/suggestions/${s2.id}/approve`, { versao: ok.json.versao });
    assert.deepEqual([ap.status, ap.json.status], [200, "EDITED"]);
    const depois = (await lista(cD)).get(l2.id);
    assert.deepEqual([depois.qualificacao.nota, depois.qualificacao.motivo, depois.qualificacao.editada, depois.qualificacaoPendente], [2, "Pouco interesse", true, false]);
    // sugestão pendente que não está no formato não aprova
    const ruimSug = await sug(l3.id, "texto fora do formato", "PENDING");
    const lista2 = await chamar(url, cD, "GET", `/api/ai/suggestions?clientId=${cli.id}`);
    const rv = lista2.json.sugestoes.find((s: any) => s.id === ruimSug.id);
    const apRuim = await chamar(url, cD, "POST", `/api/ai/suggestions/${ruimSug.id}/approve`, { versao: rv.versao });
    assert.deepEqual([apRuim.status, apRuim.json.code], [400, "INVALID_FORMAT"]);
    // a máscara alonga o texto: o tamanho vale depois dela, recusa em vez de cortar
    const l5: any = await f!.lead(cli, { origin: "ADS" });
    const sMask = await sug(l5.id, J(4), "PENDING");
    const lm = await chamar(url, cD, "GET", `/api/ai/suggestions?clientId=${cli.id}`);
    const vm = lm.json.sugestoes.find((s: any) => s.id === sMask.id).versao;
    const exp = await chamar(url, cD, "PATCH", `/api/ai/suggestions/${sMask.id}`, { texto: J(3, `${"x".repeat(273)} a@b.co`), versao: vm });
    assert.deepEqual([exp.status, exp.json.code], [400, "INVALID_FORMAT"]);
    const semCorte = await chamar(url, cD, "PATCH", `/api/ai/suggestions/${sMask.id}`, { texto: J(3, `${"x".repeat(200)} a@b.co`), versao: vm });
    assert.equal(semCorte.status, 200);
    assert.ok(JSON.parse(semCorte.json.textoEditado).motivo.endsWith("[email]"));
    // lista da 6.11 sem a chave de UI: nota de lead não aparece
    ligar({ AI_LEAD_QUALIFY_UI_ENABLED: undefined });
    const semUi = await chamar(url, cD, "GET", `/api/ai/suggestions?clientId=${cli.id}`);
    assert.equal(semUi.status, 200);
    assert.ok(semUi.json.sugestoes.every((s: any) => s.tipo !== "LEAD_QUALIFICATION"));
    ligar();
    assert.ok((await chamar(url, cD, "GET", `/api/ai/suggestions?clientId=${cli.id}`)).json.sugestoes.some((s: any) => s.tipo === "LEAD_QUALIFICATION"));
    // outros tipos continuam editando texto livre
    const outra = await p.aiSuggestion.create({ data: { organizationId: cli.organizationId, clientId: cli.id, leadId: l1.id, type: "CONVERSATION_SUMMARY", inputSummary: "x", output: "Oi!", model: "m", inputTokens: 1, outputTokens: 1, costUsd: "0.0001" } });
    const l3r = await chamar(url, cD, "GET", `/api/ai/suggestions?clientId=${cli.id}`);
    const ov = l3r.json.sugestoes.find((s: any) => s.id === outra.id);
    const eo = await chamar(url, cD, "PATCH", `/api/ai/suggestions/${outra.id}`, { texto: "Olá, tudo bem?", versao: ov.versao });
    assert.equal(eo.status, 200);
  });
  void aprovada;
});

test("6.5/2 leitura: histórico acima de 2000 sugestões e datas de criação e revisão diferentes não escondem a nota", { skip }, async () => {
  const p = await db();
  const cli: any = await f!.cliente();
  const a: any = await f!.lead(cli, { origin: "ADS" });
  const b: any = await f!.lead(cli, { origin: "ADS" });
  const c: any = await f!.lead(cli, { origin: "ADS" });
  const base = { organizationId: cli.organizationId, clientId: cli.id, type: "LEAD_QUALIFICATION", inputSummary: "x", model: "m", inputTokens: 1, outputTokens: 1, costUsd: "0.0001" };
  // lead A: 2100 rejeitadas recentes por cima de uma aprovada antiga
  await p.aiSuggestion.createMany({ data: Array.from({ length: 2100 }, (_, i) => ({ ...base, leadId: a.id, output: J(1), status: "REJECTED", createdAt: new Date(Date.UTC(2026, 11, 17, 0, 0, 0, i)) })) });
  await p.aiSuggestion.create({ data: { ...base, leadId: a.id, output: J(5, "Antiga aprovada"), status: "APPROVED", createdAt: new Date("2026-12-01T00:00:00Z"), reviewedAt: new Date("2026-12-12T00:00:00Z") } });
  // lead B: duas aprovadas; a criada antes mas revisada depois vence
  await p.aiSuggestion.create({ data: { ...base, leadId: b.id, output: J(2, "Criada depois, revisada antes"), status: "APPROVED", createdAt: new Date("2026-12-10T00:00:00Z"), reviewedAt: new Date("2026-12-11T00:00:00Z") } });
  await p.aiSuggestion.create({ data: { ...base, leadId: b.id, output: J(4, "Criada antes, revisada depois"), status: "APPROVED", createdAt: new Date("2026-12-05T00:00:00Z"), reviewedAt: new Date("2026-12-14T00:00:00Z") } });
  // lead C: só pendente, com 2100 rejeitadas mais novas por cima
  await p.aiSuggestion.create({ data: { ...base, leadId: c.id, output: J(3), status: "PENDING", createdAt: new Date("2026-12-01T00:00:00Z") } });
  await p.aiSuggestion.createMany({ data: Array.from({ length: 2100 }, (_, i) => ({ ...base, leadId: c.id, output: J(1), status: "REJECTED", createdAt: new Date(Date.UTC(2026, 11, 17, 1, 0, 0, i)) })) });
  const { qualificacoesDosLeads } = await import("../modules/ai/qualify.leitura.js");
  const m = await qualificacoesDosLeads(p as any, [cli.id], [a.id, b.id, c.id]);
  assert.equal(m.get(a.id)!.aprovada!.motivo, "Antiga aprovada");
  assert.equal(m.get(a.id)!.aprovada!.aprovadaEm, "2026-12-12T00:00:00.000Z");
  assert.equal(m.get(b.id)!.aprovada!.motivo, "Criada antes, revisada depois");
  assert.equal(m.get(b.id)!.aprovada!.nota, 4);
  assert.deepEqual([m.get(c.id)!.aprovada, m.get(c.id)!.aguardandoAprovacao], [null, true]);
});
