/**
 * 6.11 com banco real: chave desligada (404), isolamento por organização e por cliente liberado, papéis,
 * editar só pendente, aprovar e rejeitar gravam quem e quando, decisão dupla recusada, nada é enviado.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/aiSuggestions.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import type { UserRole } from "@prisma/client";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";
import { versaoDe as versaoHash } from "../modules/ai/review.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const original = process.env.AI_SUGGESTIONS_REVIEW_ENABLED;
let f: ReturnType<typeof novaFabrica> | undefined;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (original === undefined) delete process.env.AI_SUGGESTIONS_REVIEW_ENABLED;
  else process.env.AI_SUGGESTIONS_REVIEW_ENABLED = original;
  if (!enabled || !f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${`${f.prefixo}%`}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

async function montarApp() {
  await import("../app.js");
  const { clientResourceGuard } = await import("../middlewares/clientResourceGuard.js");
  const { enforceAccess } = await import("../middlewares/access.js");
  const { aiSuggestionsRoutes } = await import("./aiSuggestions.routes.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers["x-role"] || "OWNER") as UserRole;
    const cliId = String(req.headers["x-client"] || "");
    const scoped = role === "GESTOR" || role === "CLIENT" || role === "COLLABORATOR";
    req.user = {
      id: String(req.headers["x-user"] || ""),
      name: role,
      role,
      growthRole: "MASTER_AGENCY",
      organizationId: String(req.headers["x-org"] || "") || null,
      clientId: cliId || null,
      access: scoped && cliId ? { [cliId]: ["automacoes"] } : scoped ? {} : null,
    } as any;
    next();
  });
  app.use(clientResourceGuard);
  app.use(enforceAccess);
  app.use(aiSuggestionsRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const req = async (method: string, path: string, o: { role?: string; orgId: string; userId?: string; clientId?: string; body?: object }) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-role": o.role ?? "OWNER",
        "x-org": o.orgId,
        "x-user": o.userId ?? "",
        ...(o.clientId ? { "x-client": o.clientId } : {}),
      },
      body: method === "GET" ? undefined : JSON.stringify(o.body ?? {}),
    });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  return { server, req };
}

test("6.11 lista, edita, aprova e rejeita com chave, papel e isolamento", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const a2: any = await f.cliente({ id: a.organizationId });
  const b: any = await f.cliente();
  const orgA = a.organizationId as string;
  const orgB = b.organizationId as string;
  const dono: any = await f.usuario({ role: "OWNER", clientIds: [], organizationId: orgA });
  const gestor: any = await f.usuario({ role: "GESTOR", clientIds: [a.id], modules: ["automacoes"], organizationId: orgA });
  const { server, req } = await montarApp();
  // 6.5/1 (R5 da 6.10): toda sugestão tem titular; aqui, um lead do próprio cliente.
  const nova = async (cli: any, extra: Record<string, unknown> = {}) =>
    (await p.aiSuggestion.create({
      data: {
        organizationId: cli.organizationId, clientId: cli.id, leadId: (await f!.lead(cli)).id, type: "CONVERSATION_SUMMARY", // 6.8/2: WHATSAPP_REPLY agora envia ao aprovar; aqui vale um tipo sem efeito
        inputSummary: "Pergunta sobre preço", output: "Oi! Posso ajudar.", model: "teste", inputTokens: 1, outputTokens: 1, costUsd: "0.0001", ...extra,
      } as any,
    })).id;
  const lista = (cli: any, o: { role?: string; orgId?: string; userId?: string } = {}) =>
    req("GET", `/api/ai/suggestions?clientId=${cli.id}`, { orgId: o.orgId ?? orgA, role: o.role, userId: o.userId ?? dono.id, clientId: o.role === "GESTOR" ? a.id : undefined });
  const estado = async (id: string) => p.aiSuggestion.findUniqueOrThrow({ where: { id } });
  const versaoDe = async (id: string) => { const r = await estado(id); return versaoHash(r.status, r.output, r.editedOutput); };

  try {
    const s1 = await nova(a);
    // 1) Chave desligada: tudo 404, inclusive para quem teria papel
    delete process.env.AI_SUGGESTIONS_REVIEW_ENABLED;
    assert.equal((await lista(a)).status, 404);
    assert.equal((await req("POST", `/api/ai/suggestions/${s1}/approve`, { orgId: orgA, userId: dono.id })).status, 404);
    assert.equal((await estado(s1)).status, "PENDING");
    process.env.AI_SUGGESTIONS_REVIEW_ENABLED = "1";

    // 2) Lista só pendentes do cliente; sem campos de custo nem de pessoa
    const s2 = await nova(a);
    const s3 = await nova(a, { status: "REJECTED" });
    const sOutroCliente = await nova(a2);
    const sOutraOrg = await nova(b);
    const l = await lista(a);
    assert.equal(l.status, 200);
    assert.deepEqual(l.json.sugestoes.map((x: any) => x.id).sort(), [s1, s2].sort());
    assert.equal(l.json.sugestoes[0].costUsd, undefined);
    assert.equal(l.json.sugestoes[0].leadId, undefined);
    assert.equal((await lista(a, { orgId: orgB })).status, 404); // cliente de outra organização
    assert.equal((await req("GET", "/api/ai/suggestions", { orgId: orgA, userId: dono.id })).status, 400);

    // 3) Papéis: COLLABORATOR e CLIENT recusados; GESTOR do cliente a lê, mas não vê o outro cliente
    for (const role of ["CLIENT", "COLLABORATOR"]) {
      assert.equal((await req("GET", `/api/ai/suggestions?clientId=${a.id}`, { role, orgId: orgA, clientId: a.id })).status, 403);
      assert.equal((await req("POST", `/api/ai/suggestions/${s1}/approve`, { role, orgId: orgA, clientId: a.id })).status, 403);
    }
    assert.equal((await lista(a, { role: "GESTOR", userId: gestor.id })).status, 200);
    assert.ok([403, 404].includes((await lista(a2, { role: "GESTOR", userId: gestor.id })).status)); // a trava de módulo recusa antes do handler
    assert.ok([403, 404].includes((await req("POST", `/api/ai/suggestions/${sOutroCliente}/approve`, { role: "GESTOR", orgId: orgA, userId: gestor.id, clientId: a.id })).status));
    assert.equal((await estado(sOutroCliente)).status, "PENDING");
    // 4) Outra organização não decide nem edita
    for (const [m, path, body] of [["POST", `/approve`, {}], ["POST", `/reject`, {}], ["PATCH", ``, { texto: "x" }]] as const) {
      const r = await req(m, `/api/ai/suggestions/${sOutraOrg}${path}`, { orgId: orgA, userId: dono.id, body: { ...body, versao: await versaoDe(sOutraOrg) } });
      assert.equal(r.status, 404, `${m}${path}`);
    }
    assert.equal((await estado(sOutraOrg)).status, "PENDING");

    // 5) Editar: texto vazio e longo recusados; edição guarda em editedOutput e segue pendente
    const v0 = await versaoDe(s1);
    assert.equal((await req("PATCH", `/api/ai/suggestions/${s1}`, { orgId: orgA, userId: dono.id, body: { texto: "   ", versao: v0 } })).status, 400);
    assert.equal((await req("PATCH", `/api/ai/suggestions/${s1}`, { orgId: orgA, userId: dono.id, body: { texto: "x".repeat(4001), versao: v0 } })).status, 400);
    assert.equal((await req("PATCH", `/api/ai/suggestions/${s1}`, { orgId: orgA, userId: dono.id, body: { texto: "ok" } })).json.code, "MISSING_VERSION");
    const ed = await req("PATCH", `/api/ai/suggestions/${s1}`, { orgId: orgA, userId: dono.id, body: { texto: "  Oi! Temos horário amanhã.  ", versao: v0 } });
    assert.equal(ed.status, 200, JSON.stringify(ed.json));
    assert.equal(ed.json.versao, await versaoDe(s1));
    assert.notEqual(ed.json.versao, v0);
    // Quem abriu antes da edição (versão velha) não sobrescreve nem aprova: 409 CHANGED com o texto atual
    const velhaEd = await req("PATCH", `/api/ai/suggestions/${s1}`, { orgId: orgA, userId: dono.id, body: { texto: "Outra", versao: v0 } });
    assert.equal(velhaEd.status, 409);
    assert.equal(velhaEd.json.code, "CHANGED");
    const velhaAp = await req("POST", `/api/ai/suggestions/${s1}/approve`, { orgId: orgA, userId: dono.id, body: { versao: v0 } });
    assert.equal(velhaAp.status, 409);
    assert.equal(velhaAp.json.code, "CHANGED");
    assert.equal(velhaAp.json.atual.textoEditado, "Oi! Temos horário amanhã.");
    assert.equal(velhaAp.json.atual.versao, ed.json.versao);
    assert.match(velhaAp.json.error, /texto .*mudou/);
    assert.equal((await estado(s1)).status, "PENDING");
    assert.equal((await req("POST", `/api/ai/suggestions/${s1}/approve`, { orgId: orgA, userId: dono.id })).json.code, "MISSING_VERSION");
    let r1 = await estado(s1);
    assert.equal(r1.status, "PENDING");
    assert.equal(r1.editedOutput, "Oi! Temos horário amanhã.");
    assert.equal(r1.output, "Oi! Posso ajudar."); // o texto da IA nunca é sobrescrito
    assert.equal(r1.reviewedById, null);

    // 6) Aprovar com edição: EDITED, quem e quando; depois disso, tudo é recusado com 409
    const agora = Date.now();
    const ap = await req("POST", `/api/ai/suggestions/${s1}/approve`, { orgId: orgA, userId: dono.id, body: { versao: ed.json.versao } });
    assert.equal(ap.status, 200, JSON.stringify(ap.json));
    assert.equal(ap.json.status, "EDITED");
    r1 = await estado(s1);
    assert.equal(r1.status, "EDITED");
    assert.equal(r1.reviewedById, dono.id);
    assert.ok(r1.reviewedAt && Math.abs(r1.reviewedAt.getTime() - agora) < 60_000);
    for (const [m, path, body] of [["PATCH", ``, { texto: "outro" }], ["POST", `/approve`, {}], ["POST", `/reject`, {}]] as const) {
      const r = await req(m, `/api/ai/suggestions/${s1}${path}`, { orgId: orgA, userId: dono.id, body: { ...body, versao: ed.json.versao } });
      assert.equal(r.status, 409, `${m}${path}`);
      assert.equal(r.json.code, "NOT_PENDING");
      assert.match(r.json.error, /aprovada com edição por Usuário .* em /); // diz o que e quem decidiu
    }
    assert.equal((await estado(s1)).editedOutput, "Oi! Temos horário amanhã.");

    // 7) Aprovar sem edição: APPROVED. Editar com o mesmo texto da IA também conta como sem edição
    const ap2 = await req("POST", `/api/ai/suggestions/${s2}/approve`, { role: "GESTOR", orgId: orgA, userId: gestor.id, clientId: a.id, body: { versao: await versaoDe(s2) } });
    assert.equal(ap2.json.status, "APPROVED");
    const s4 = await nova(a);
    const ed4 = await req("PATCH", `/api/ai/suggestions/${s4}`, { orgId: orgA, userId: dono.id, body: { texto: "Oi! Posso ajudar.", versao: await versaoDe(s4) } });
    assert.equal((await req("POST", `/api/ai/suggestions/${s4}/approve`, { orgId: orgA, userId: dono.id, body: { versao: ed4.json.versao } })).json.status, "APPROVED");

    // 8) Rejeitar: REJECTED com quem e quando; já decidida (s3) dá 409; inexistente dá 404
    const s5 = await nova(a);
    const rj = await req("POST", `/api/ai/suggestions/${s5}/reject`, { orgId: orgA, userId: dono.id });
    assert.equal(rj.status, 200);
    const r5 = await estado(s5);
    assert.equal(r5.status, "REJECTED");
    assert.equal(r5.reviewedById, dono.id);
    assert.ok(r5.reviewedAt);
    const jaRej = await req("POST", `/api/ai/suggestions/${s3}/approve`, { orgId: orgA, userId: dono.id, body: { versao: await versaoDe(s3) } });
    assert.equal(jaRej.status, 409);
    assert.match(jaRej.json.error, /rejeitada/);
    assert.equal((await req("POST", `/api/ai/suggestions/nao-existe/reject`, { orgId: orgA, userId: dono.id })).status, 404);

    // 9) Duas decisões ao mesmo tempo: só uma vale
    const s6 = await nova(a);
    const v6 = await versaoDe(s6);
    const [x, y] = await Promise.all([
      req("POST", `/api/ai/suggestions/${s6}/approve`, { orgId: orgA, userId: dono.id, body: { versao: v6 } }),
      req("POST", `/api/ai/suggestions/${s6}/reject`, { orgId: orgA, userId: dono.id }),
    ]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);

    // 9b) Versão é conteúdo, não relógio: duas edições disparadas juntas com a mesma versão base, uma vence e a outra é 409
    const s7 = await nova(a);
    const v7 = await versaoDe(s7);
    const [e1, e2] = await Promise.all([
      req("PATCH", `/api/ai/suggestions/${s7}`, { orgId: orgA, userId: dono.id, body: { texto: "Versão do João", versao: v7 } }),
      req("PATCH", `/api/ai/suggestions/${s7}`, { orgId: orgA, userId: dono.id, body: { texto: "Versão da Maria", versao: v7 } }),
    ]);
    assert.deepEqual([e1.status, e2.status].sort(), [200, 409]);
    const venc = e1.status === 200 ? e1 : e2;
    const perd = e1.status === 200 ? e2 : e1;
    assert.equal(perd.json.code, "CHANGED");
    assert.equal(perd.json.atual.textoEditado, venc.json.textoEditado);
    assert.equal(venc.json.versao, await versaoDe(s7)); // a versão devolvida é a do texto gravado
    // Quem perdeu ainda segura a versão base: aprovar com ela é recusado e o que fica é o texto do vencedor
    assert.equal((await req("POST", `/api/ai/suggestions/${s7}/approve`, { orgId: orgA, userId: dono.id, body: { versao: v7 } })).json.code, "CHANGED");
    assert.equal((await estado(s7)).editedOutput, venc.json.textoEditado);
    // Aprovar com a versão devolvida pela edição do vencedor aprova exatamente esse texto
    const aprv = await req("POST", `/api/ai/suggestions/${s7}/approve`, { orgId: orgA, userId: dono.id, body: { versao: venc.json.versao } });
    assert.equal(aprv.status, 200);
    assert.equal((await estado(s7)).editedOutput, venc.json.textoEditado);
    // Edição e aprovação ao mesmo tempo sobre a versão vista: só uma vale e o que foi aprovado é o texto visto
    const s8 = await nova(a);
    const v8 = await versaoDe(s8);
    const [ed8, ap8] = await Promise.all([
      req("PATCH", `/api/ai/suggestions/${s8}`, { orgId: orgA, userId: dono.id, body: { texto: "Texto novo", versao: v8 } }),
      req("POST", `/api/ai/suggestions/${s8}/approve`, { orgId: orgA, userId: dono.id, body: { versao: v8 } }),
    ]);
    const r8 = await estado(s8);
    if (ap8.status === 200) { assert.equal(ed8.status, 409); assert.equal(r8.editedOutput, null); assert.equal(r8.status, "APPROVED"); }
    else { assert.equal(ed8.status, 200); assert.equal(ap8.json.code, "CHANGED"); assert.equal(r8.status, "PENDING"); }
    assert.match(String(v8), /^[0-9a-f]{64}$/);
    assert.equal((await req("PATCH", `/api/ai/suggestions/${s8}`, { orgId: orgA, userId: dono.id, body: { texto: "x", versao: "2026-12-17T10:00:00.000Z" } })).json.code, "MISSING_VERSION");

    await p.aiSuggestion.updateMany({ where: { id: s8, status: "PENDING" }, data: { status: "REJECTED" } }); // sobra pendente se a edição venceu

    // 10) Aprovar não envia nada: nenhuma mensagem na fila de saída do cliente
    const fila = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM whatsapp_outbox WHERE client_id = ${a.id}`;
    assert.equal(Number(fila[0].n), 0);
    assert.equal((await lista(a)).json.sugestoes.length, 0);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
