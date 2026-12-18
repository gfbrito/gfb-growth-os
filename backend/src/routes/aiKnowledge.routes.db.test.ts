/**
 * 6.6/1 com banco, pelo app inteiro (buildApp, login por cookie): CRUD da base de conhecimento, chave, login, papéis
 * (OWNER, ADMIN, GESTOR com módulo; CLIENT e COLLABORATOR não), isolamento por organização e por cliente, versão e
 * updated_by a cada edição, conflito de versão, cliente cancelado, teto de itens e a prévia do montador. Nada chama a IA.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/aiKnowledge.routes.db.test.ts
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
const ENV = ["AI_KNOWLEDGE_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_KNOWLEDGE_MAX_CHARS"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

type P = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  for (const k of ENV) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!f) return;
  const p = await db();
  // FK do cliente é RESTRICT: os itens saem antes da limpeza da fábrica.
  await p.$executeRaw`DELETE FROM knowledge_items WHERE client_id LIKE ${`${f.prefixo}%`}`;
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

test("6.6/1 base: chave, login, papéis, isolamento, CRUD com versão e updated_by, conflito, cancelado, teto e prévia", { skip }, async () => {
  const p = await db();
  const cliA: any = await f!.cliente();
  const cliA2: any = await f!.cliente({ id: cliA.organizationId });
  const cliB: any = await f!.cliente();
  const dono = await pessoa("OWNER", { organizationId: cliA.organizationId });
  const admin = await pessoa("ADMIN", { organizationId: cliA.organizationId });
  const gestorA = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["automacoes"] });
  const gestorCrm = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["crm"] });
  const gestorSoRelatorio = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["reports"] });
  const colab = await pessoa("COLLABORATOR", { clientIds: [cliA.id], modules: ["automacoes", "crm"] });
  const clienteUser = await pessoa("CLIENT", { clientIds: [cliA.id], modules: ["automacoes", "crm"] });
  const donoB = await pessoa("OWNER", { organizationId: cliB.organizationId });
  process.env.AI_KNOWLEDGE_MAX_CHARS = "600";
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    const cA = await logar(url, admin.email as string);
    const cG = await logar(url, gestorA.email as string);
    const cGc = await logar(url, gestorCrm.email as string);
    const cGr = await logar(url, gestorSoRelatorio.email as string);
    const cC = await logar(url, colab.email as string);
    const cK = await logar(url, clienteUser.email as string);
    const cB = await logar(url, donoB.email as string);
    const lista = (c: string | null, cli = cliA.id) => chamar(url, c, "GET", `/api/ai/knowledge?clientId=${cli}`);
    const criar = (c: string | null, body: unknown) => chamar(url, c, "POST", "/api/ai/knowledge", body);
    const editar = (c: string | null, id: string, body: unknown) => chamar(url, c, "PATCH", `/api/ai/knowledge/${id}`, body);
    const apagar = (c: string | null, id: string, cli: string, v: unknown) => chamar(url, c, "DELETE", `/api/ai/knowledge/${id}?clientId=${cli}&version=${v}`);
    const novo = { clientId: cliA.id, title: "Horário", content: "Seg a sex, 9h às 18h.", kind: "HORARIOS" };

    // chave desligada: 404 antes do login, em todas as rotas
    delete process.env.AI_KNOWLEDGE_ENABLED;
    for (const r of [await lista(cD), await criar(cD, novo), await editar(cD, "x", { clientId: cliA.id, version: 1, title: "t" }), await apagar(cD, "x", cliA.id, 1), await lista(null)]) {
      assert.deepEqual([r.status, r.json.code], [404, "NOT_FOUND"]);
    }
    process.env.AI_KNOWLEDGE_ENABLED = "1";

    // login e papéis
    assert.equal((await lista(null)).status, 401);
    assert.equal((await criar(null, novo)).status, 401);
    for (const c of [cC, cK]) {
      assert.equal((await lista(c)).status, 403, "cliente e atendente não leem a base");
      assert.equal((await criar(c, novo)).status, 403, "cliente e atendente não escrevem a base");
    }
    assert.equal((await lista(cGr)).status, 403, "gestor sem automacoes nem crm");
    assert.equal((await criar(cGr, novo)).status, 403);

    // criar: dono, admin e gestor (automacoes ou crm)
    const a1 = await criar(cD, novo);
    assert.equal(a1.status, 201, JSON.stringify(a1.json));
    assert.deepEqual([a1.json.item.version, a1.json.item.kind, a1.json.item.isActive, a1.json.item.createdBy, a1.json.item.updatedBy], [1, "HORARIOS", true, dono.id, dono.id]);
    const a2 = await criar(cG, { clientId: cliA.id, title: "Nunca", content: "Não prometer prazo de entrega. Contato: loja@exemplo.com", kind: "NUNCA_PROMETER" });
    assert.equal(a2.status, 201);
    assert.deepEqual(a2.json.item.mascaras, { telefone: 0, email: 1, cpf: 0 });
    const a3 = await criar(cGc, { clientId: cliA.id, title: "Sem tipo", content: "Outro fato." });
    assert.deepEqual([a3.status, a3.json.item.kind], [201, "OUTROS"]);
    const a4 = await criar(cA, { clientId: cliA.id, title: "Inativo", content: "Rascunho.", isActive: false });
    assert.equal(a4.status, 201);
    const linha = await p.knowledgeItem.findUniqueOrThrow({ where: { id: a1.json.item.id } });
    assert.deepEqual([linha.organizationId, linha.clientId], [cliA.organizationId, cliA.id]);

    // corpo
    assert.equal((await criar(cD, { title: "t", content: "c" })).json.code, "MISSING_CLIENT");
    assert.equal((await criar(cD, { clientId: cliA.id, title: "t".repeat(201), content: "c" })).json.code, "INVALID_TITLE");
    assert.equal((await criar(cD, { clientId: cliA.id, title: "t", content: "é".repeat(50_001) })).json.code, "INVALID_CONTENT", "acima de 50.000 caracteres");
    assert.equal((await criar(cD, { clientId: cliA.id, title: "t", content: "   " })).json.code, "INVALID_CONTENT");
    assert.equal((await criar(cD, { clientId: cliA.id, title: "t", content: "c", kind: "x" })).json.code, "INVALID_KIND");

    // isolamento: outro cliente que o gestor não tem, outra organização, item de outro cliente
    assert.ok([403, 404].includes((await lista(cG, cliA2.id)).status), "cliente que o gestor não tem");
    assert.ok([403, 404].includes((await criar(cG, { ...novo, clientId: cliA2.id })).status));
    assert.equal((await lista(cB)).status, 404, "outra organização");
    assert.equal((await criar(cB, novo)).status, 404);
    assert.equal((await editar(cB, a1.json.item.id, { clientId: cliA.id, version: 1, title: "invadido" })).status, 404);
    const b1 = await criar(cB, { clientId: cliB.id, title: "B", content: "Fato do B." });
    assert.equal(b1.status, 201);
    // dono de A com o próprio cliente na mão não alcança o item de B, nem o de A pelo cliente A2
    assert.equal((await editar(cD, b1.json.item.id, { clientId: cliA.id, version: 1, title: "x" })).status, 404);
    assert.equal((await apagar(cD, b1.json.item.id, cliA.id, 1)).status, 404);
    assert.equal((await editar(cD, a1.json.item.id, { clientId: cliA2.id, version: 1, title: "x" })).status, 404);
    assert.equal((await editar(cB, b1.json.item.id, { clientId: cliB.id, version: 1, title: "B2" })).json.item.version, 2);
    const listaB = await lista(cB, cliB.id);
    assert.deepEqual(listaB.json.itens.map((i: any) => i.id), [b1.json.item.id]);
    // gestor de A pelo id de um item de B (guarda por recurso): não enxerga
    assert.ok([403, 404].includes((await editar(cG, b1.json.item.id, { clientId: cliA.id, version: 2, title: "x" })).status));

    // lista: ordem do montador (nunca prometer, horários, outros...), ativos e inativos, resumo e prévia
    const l = await lista(cG);
    assert.equal(l.status, 200);
    assert.deepEqual(l.json.itens.map((i: any) => i.title), ["Nunca", "Horário", "Sem tipo", "Inativo"]);
    assert.deepEqual([l.json.resumo.total, l.json.resumo.ativos, l.json.resumo.semBase, l.json.resumo.teto, l.json.resumo.usoNaIa], [4, 3, false, 600, false]);
    assert.deepEqual(l.json.resumo.previa, { enviados: [a2.json.item.id, a1.json.item.id, a3.json.item.id], cortado: null, omitidos: 0 });
    assert.equal((await lista(cD, cliA2.id)).json.resumo.semBase, true, "cliente sem base: avisa");

    // editar: versão soma 1, updated_by muda, created_by fica
    const e1 = await editar(cG, a1.json.item.id, { clientId: cliA.id, version: 1, content: "Seg a sáb, 9h às 18h." });
    assert.equal(e1.status, 200, JSON.stringify(e1.json));
    assert.deepEqual([e1.json.item.version, e1.json.item.createdBy, e1.json.item.updatedBy, e1.json.item.content], [2, dono.id, gestorA.id, "Seg a sáb, 9h às 18h."]);
    const e2 = await editar(cA, a1.json.item.id, { clientId: cliA.id, version: "2", isActive: false });
    assert.deepEqual([e2.status, e2.json.item.version, e2.json.item.updatedBy, e2.json.item.isActive], [200, 3, admin.id, false]);
    // a lista traz o nome de quem criou e de quem editou (só de membros da organização do cliente)
    const comNomes = await lista(cD, cliA.id);
    const nomeDe = async (id: string) => (await p.user.findUniqueOrThrow({ where: { id } })).name;
    assert.equal(comNomes.json.pessoas[dono.id], await nomeDe(dono.id as string));
    assert.equal(comNomes.json.pessoas[admin.id], await nomeDe(admin.id as string));
    // negativos de `pessoas`: só autores dos itens listados, só membros da organização do cliente
    const autores = new Set<string>(comNomes.json.itens.flatMap((i: any) => [i.createdBy, i.updatedBy]).filter(Boolean));
    assert.deepEqual(Object.keys(comNomes.json.pessoas).sort(), [...autores].sort(), "só autores aparecem");
    for (const naoAutor of [dono, admin, gestorA, gestorCrm, gestorSoRelatorio, colab, clienteUser, donoB].filter((u) => !autores.has(u.id as string))) assert.equal(comNomes.json.pessoas[naoAutor.id], undefined, "membro que não é autor ou de outra organização está ausente");
    const forasteiro = await p.knowledgeItem.create({ data: { id: `${f!.prefixo}-kn-forasteiro`, organizationId: cliA.organizationId, clientId: cliA.id, title: "f", content: "c", createdBy: donoB.id, updatedBy: donoB.id } });
    const comForasteiro = await lista(cD, cliA.id);
    assert.equal(comForasteiro.json.itens.some((i: any) => i.id === forasteiro.id), true);
    assert.equal(comForasteiro.json.pessoas[donoB.id], undefined, "autor de outra organização não vaza nome");
    await p.knowledgeItem.delete({ where: { id: forasteiro.id } });
    assert.deepEqual((await lista(cD, cliA2.id)).json.pessoas, {}, "lista vazia: sem pessoas");
    const doGestor = await lista(cG, cliA.id);
    assert.equal(doGestor.status, 200);
    assert.deepEqual(Object.keys(doGestor.json.pessoas).sort(), [...autores].sort(), "GESTOR restrito ao cliente vê os mesmos autores, nada além");
    assert.equal((await lista(cG, cliB.id)).status, 403, "GESTOR sem acesso ao cliente");
    // versão velha: 409, nada muda
    const velho = await editar(cD, a1.json.item.id, { clientId: cliA.id, version: 2, title: "Sobrescrito" });
    assert.deepEqual([velho.status, velho.json.code, velho.json.versaoAtual], [409, "VERSION_CONFLICT", 3]);
    assert.equal((await p.knowledgeItem.findUniqueOrThrow({ where: { id: a1.json.item.id } })).title, "Horário");
    assert.equal((await editar(cD, a1.json.item.id, { clientId: cliA.id, title: "t" })).json.code, "MISSING_VERSION");
    assert.equal((await editar(cD, a1.json.item.id, { clientId: cliA.id, version: 0, title: "t" })).json.code, "MISSING_VERSION");
    assert.equal((await editar(cD, a1.json.item.id, { clientId: cliA.id, version: 3 })).json.code, "EMPTY");
    assert.equal((await editar(cD, "nao-existe", { clientId: cliA.id, version: 1, title: "t" })).status, 404);
    // edição concorrente com a mesma versão: só uma passa
    const [x, y] = await Promise.all([
      editar(cD, a3.json.item.id, { clientId: cliA.id, version: 1, title: "Primeiro" }),
      editar(cA, a3.json.item.id, { clientId: cliA.id, version: 1, title: "Segundo" }),
    ]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    assert.equal((await p.knowledgeItem.findUniqueOrThrow({ where: { id: a3.json.item.id } })).version, 2);

    // apagar: exige versão; versão velha 409; certa 204
    assert.equal((await apagar(cD, a4.json.item.id, cliA.id, "")).json.code, "MISSING_VERSION");
    assert.equal((await apagar(cD, a4.json.item.id, cliA.id, 9)).status, 409);
    assert.equal((await apagar(cG, a4.json.item.id, cliA.id, 1)).status, 204);
    assert.equal(await p.knowledgeItem.count({ where: { id: a4.json.item.id } }), 0);
    assert.equal((await apagar(cG, a4.json.item.id, cliA.id, 1)).status, 404);

    // cliente cancelado: não cria nem edita; apagar e ler continuam
    await p.client.update({ where: { id: cliA2.id }, data: { status: "CANCELADO" } });
    assert.deepEqual([(await criar(cD, { ...novo, clientId: cliA2.id })).status, (await criar(cD, { ...novo, clientId: cliA2.id })).json.code], [409, "CANCELADO"]);
    await p.client.update({ where: { id: cliA2.id }, data: { status: "ATIVO" } });
    const doA2 = await criar(cD, { ...novo, clientId: cliA2.id });
    await p.client.update({ where: { id: cliA2.id }, data: { status: "CANCELADO" } });
    assert.equal((await editar(cD, doA2.json.item.id, { clientId: cliA2.id, version: 1, title: "x" })).json.code, "CANCELADO");
    assert.equal((await lista(cD, cliA2.id)).status, 200);
    assert.equal((await apagar(cD, doA2.json.item.id, cliA2.id, 1)).status, 204);

    // teto de itens por cliente, sem corrida: com 99 itens, dois pedidos juntos, só um entra
    const ja = await p.knowledgeItem.count({ where: { clientId: cliA.id } });
    await p.knowledgeItem.createMany({ data: Array.from({ length: 99 - ja }, (_, i) => ({ id: `${f!.prefixo}-kn-${i}`, organizationId: cliA.organizationId, clientId: cliA.id, title: `t${i}`, content: "c" })) });
    const [m, n] = await Promise.all([criar(cD, novo), criar(cA, novo)]);
    assert.deepEqual([m.status, n.status].sort(), [201, 409]);
    assert.equal([m, n].find((r) => r.status === 409)!.json.code, "LIMITE");
    assert.equal(await p.knowledgeItem.count({ where: { clientId: cliA.id } }), 100);
    // prévia com teto 600: o montador corta e conta os omitidos
    const cheia = await lista(cD);
    assert.equal(cheia.json.itens.length, 100);
    assert.ok(cheia.json.resumo.previa.omitidos > 0);
  });
});
