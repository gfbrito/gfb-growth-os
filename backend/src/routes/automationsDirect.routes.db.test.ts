/**
 * IG.dm com banco real: caixa de Direct do Instagram.
 * - dedupe webhook × busca pelo mid (um item e uma mensagem só);
 * - resposta a Story com miniatura; eco do próprio envio não duplica;
 * - PARAR pela busca grava a supressão, cancela a execução aberta e a conversa mostra a marca; desfazer (OWNER);
 * - janela de 24 h no servidor (fora dela, 409 sem chamar a Meta);
 * - pausar e retomar (human_takeover_until e o que a pausa segurou);
 * - envio com pedidoId idempotente; nenhuma resposta com token, page id ou IGSID;
 * - papéis (CLIENT fora; COLLABORATOR lê e responde, não desfaz), outra organização e conta fora da lista;
 * - LGPD: a exclusão do titular apaga conversa e mensagens.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/automationsDirect.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import type { UserRole } from "@prisma/client";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
const CHAVES = ["IG_DM_INBOX_ENABLED", "IG_DM_SEND_ENABLED", "IG_DM_ACCOUNTS"] as const;
const originais = CHAVES.map((c) => process.env[c]);
const TOKEN = "EAAtokenSecretoDeTeste123";
let f: ReturnType<typeof novaFabrica> | undefined;
const contasExt: string[] = [];

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  CHAVES.forEach((c, i) => (originais[i] === undefined ? delete process.env[c] : (process.env[c] = originais[i])));
  if (!enabled || !f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ig_dm_messages WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM ig_dm_conversations WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM ig_dm_sync WHERE channel_account_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = NULL, current_version_id = NULL WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${pre}`;
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${pre}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await p.$executeRaw`DELETE FROM governance_events WHERE organization_id LIKE ${pre}`.catch(() => 0);
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contasExt})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE body->'entry'->0->>'id' = ANY(${contasExt})`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${pre}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

const novaExt = () => {
  const id = `178414${Date.now() % 1e9}${randomInt(1000, 9999)}`;
  contasExt.push(id);
  return id;
};
const novaPessoa = () => `55${randomInt(1e9, 9e9)}`;

async function conta(cli: any, ext: string, pageId = `pg${randomInt(1e6, 9e6)}`) {
  const p = await db();
  const id = `${f!.prefixo}-ca-${randomInt(1e6, 9e6)}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, page_id)
    VALUES (${id}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook', ${pageId})`;
  return { id, ext, pageId };
}

type Chamada = { pageId: string; token: string; recipientId: string; texto: string };

async function montarApp(opts: { enviar?: (c: Chamada) => Promise<string>; agora?: () => Date } = {}) {
  const p = await db();
  const { clientResourceGuard } = await import("../middlewares/clientResourceGuard.js");
  const { enforceAccess } = await import("../middlewares/access.js");
  const { createDirectRouter } = await import("./automationsDirect.routes.js");
  const chamadas: Chamada[] = [];
  const agora = opts.agora ?? (() => new Date());
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers["x-role"] || "OWNER") as UserRole;
    const orgId = String(req.headers["x-org"] || "");
    const cliId = String(req.headers["x-client"] || "");
    const scoped = role === "GESTOR" || role === "CLIENT" || role === "COLLABORATOR";
    req.user = {
      id: String(req.headers["x-user"] || `u-${role.toLowerCase()}`), name: role, role,
      growthRole: role === "CLIENT" ? "CLIENT_OWNER" : "AGENCY_OPERATOR",
      organizationId: orgId || null, clientId: cliId || null,
      access: scoped && cliId ? { [cliId]: ["automacoes"] } : scoped ? {} : null,
    } as any;
    next();
  });
  app.use(clientResourceGuard);
  app.use(enforceAccess);
  app.use(createDirectRouter({
    db: p as any,
    envio: () => ({
      getPageToken: async () => TOKEN,
      enviar: async (c) => {
        chamadas.push(c);
        return opts.enviar ? opts.enviar(c) : `mid.saida.${chamadas.length}.${randomInt(1e6, 9e6)}`;
      },
      sendAllowed: async () => ({ ok: true }),
      agora,
    }),
    buscar: async () => undefined,
    now: agora,
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const brutos: string[] = [];
  const req = async (method: string, path: string, o: { role?: string; orgId: string; clientId?: string; body?: object; user?: string }) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json", "x-role": o.role ?? "OWNER", "x-org": o.orgId,
        ...(o.clientId ? { "x-client": o.clientId } : {}), ...(o.user ? { "x-user": o.user } : {}),
      },
      body: method === "GET" ? undefined : JSON.stringify(o.body ?? {}),
    });
    const texto = await r.text();
    brutos.push(texto);
    let json: any = {};
    try { json = JSON.parse(texto); } catch { /* vazio */ }
    return { status: r.status, json };
  };
  return { server, req, chamadas, brutos };
}

/** Webhook: grava pelo caminho do POST (save) e projeta como o gancho depois do commit. */
async function viaWebhook(corpo: unknown) {
  const { gravarCorpoInstagram } = await import("../modules/instagram/instagram.webhook.js");
  const { projetarItens } = await import("../modules/instagram/dmProjecao.js");
  const g = await gravarCorpoInstagram(corpo, "webhook");
  const p = await db();
  return projetarItens(p as any, g.novosIds ?? []);
}

/** Busca: uma conversa com estas mensagens da Graph (sem rede). */
async function viaBusca(c: { id: string; ext: string; pageId: string }, msgs: any[], agora = new Date()) {
  const { buscarConta, depsBuscaPadrao } = await import("../modules/instagram/dmBusca.js");
  const { contasDaCaixa } = await import("../modules/instagram/dmProjecao.js");
  const p = await db();
  const [cd] = await contasDaCaixa(p as any, [c.id]);
  assert.ok(cd, "conta liberada");
  const pedidos: string[] = [];
  const r = await buscarConta(cd, {
    ...depsBuscaPadrao(),
    db: p as any,
    agora: () => agora,
    getPageToken: async () => TOKEN,
    graphGet: (async (path: string, _t: string, params: Record<string, string | number> = {}) => {
      pedidos.push(`${path}?${Object.keys(params).join(",")}`);
      if (path === `${c.pageId}/conversations`) return { data: [{ id: `t_${c.ext}`, updated_time: agora.toISOString() }] };
      if (path === `t_${c.ext}`) return { messages: { data: msgs } };
      if (path === c.ext) return { username: "amandamedeiros.teste" };
      return { name: "Pessoa Teste", username: "pessoa.teste", profile_pic: "https://cdn.exemplo/foto.jpg" };
    }) as any,
  });
  return { r, pedidos };
}

const ev = (ext: string, de: string, mid: string, text: string, ts: number, extra: Record<string, unknown> = {}) => ({
  object: "instagram",
  entry: [{ id: ext, time: ts, messaging: [{ sender: { id: de }, recipient: { id: ext }, timestamp: ts, message: { mid, text, ...extra } }] }],
});

const gmsg = (ext: string, de: string, mid: string, text: string, quando: Date, extra: Record<string, unknown> = {}) => ({
  id: mid, created_time: quando.toISOString(), from: { id: de }, to: { data: [{ id: de === ext ? "0" : ext }] }, message: text, ...extra,
});

test("IG.dm: dedupe webhook × busca, Story, janela, envio idempotente, PARAR, pausa, papéis e nada sensível na resposta", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const outroCli: any = await f.cliente();
  const orgA = a.organizationId as string;
  const c = await conta(a, novaExt());
  const fora = await conta(a, novaExt());
  const pessoa = novaPessoa();
  for (const k of CHAVES) delete process.env[k];
  const { server, req, chamadas, brutos } = await montarApp();
  const q = `?clientId=${a.id}`;
  const get = (path: string, role = "OWNER") => req("GET", `/api/automations/direct${path}${path.includes("?") ? `&clientId=${a.id}` : q}`, { role, orgId: orgA, clientId: a.id });
  const post = (path: string, body: object, role = "OWNER", user?: string) =>
    req("POST", `/api/automations/direct${path}${q}`, { role, orgId: orgA, clientId: a.id, body, user });
  try {
    // Chave desligada: 404 IG_DM_OFF e a projeção não grava.
    assert.deepEqual((await get("/status")).json.code, "IG_DM_OFF");
    const agora = new Date();
    const t1 = new Date(agora.getTime() - 60 * 60_000);
    assert.equal((await viaWebhook(ev(c.ext, pessoa, `mid.a.${pessoa}`, "Oi, qual o horário?", t1.getTime()))).novas, 0);

    process.env.IG_DM_INBOX_ENABLED = "1";
    process.env.IG_DM_ACCOUNTS = c.id; // `fora` não está na lista
    // Conta fora da lista: nada aparece.
    assert.equal((await viaWebhook(ev(fora.ext, pessoa, `mid.fora.${pessoa}`, "Oi", t1.getTime()))).novas, 0);

    // 1) dedupe: o item do webhook (já gravado sem a caixa) entra pela reconciliação; a busca traz o mesmo mid.
    const { reconciliar } = await import("../modules/instagram/dmProjecao.js");
    assert.equal((await reconciliar(p as any, agora)).novas, 1);
    const t2 = new Date(agora.getTime() - 50 * 60_000);
    const { r: b1, pedidos } = await viaBusca(c, [
      gmsg(c.ext, pessoa, `mid.a.${pessoa}`, "Oi, qual o horário?", t1),
      gmsg(c.ext, pessoa, `mid.s.${pessoa}`, "Que lindo!", t2, { story: { reply_to: { id: "17900001", link: "https://lookaside.exemplo/story.jpg" } } }),
    ], agora);
    assert.equal(b1.erro, null);
    assert.deepEqual([b1.novas, b1.repetidas, b1.itensNovos], [1, 1, 1], "o mid do webhook não grava de novo");
    assert.ok(pedidos.some((x) => x.startsWith(`${c.pageId}/conversations?platform`)));
    const [itens] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM inbound_items WHERE external_account_id = ${c.ext} AND dedupe_key = ${`message:mid.a.${pessoa}`}`;
    assert.equal(itens.n, 1);
    // De novo o webhook do Story: repetido.
    assert.equal((await viaWebhook(ev(c.ext, pessoa, `mid.s.${pessoa}`, "Que lindo!", t2.getTime()))).novas, 0);

    // Lista e conversa.
    const st = await get("/status");
    assert.equal(st.status, 200);
    assert.deepEqual(st.json.contas.map((x: any) => [x.id, x.username, x.ultimaBuscaOk]), [[c.id, "amandamedeiros.teste", true]]);
    const lista = await get("/conversations");
    assert.equal(lista.status, 200, JSON.stringify(lista.json));
    assert.equal(lista.json.conversas.length, 1);
    const cv = lista.json.conversas[0];
    assert.equal(cv.contato.username, "pessoa.teste");
    assert.equal(cv.contato.fotoUrl, "https://cdn.exemplo/foto.jpg");
    assert.equal(cv.naoLidas, 2);
    assert.deepEqual(cv.ultimaMensagem.tipo, "resposta_story");
    assert.equal(cv.janela.aberta, true);
    assert.deepEqual(cv.automacoes, { optOut: false, pausadas: false });

    const msgs = await get(`/conversations/${cv.id}/messages`);
    assert.equal(msgs.status, 200);
    assert.deepEqual(msgs.json.mensagens.map((m: any) => [m.tipo, m.direcao, m.origem]), [["texto", "in", "contato"], ["resposta_story", "in", "contato"]]);
    assert.deepEqual(msgs.json.mensagens[1].story, { id: "17900001", miniaturaUrl: "https://lookaside.exemplo/story.jpg" });
    const cursor = msgs.json.cursorDepois;

    // Marcar lida.
    assert.deepEqual((await post(`/conversations/${cv.id}/read`, {})).json, { naoLidas: 0 });

    // 2) envio: desligado, depois idempotente pelo pedidoId.
    let cab = await get(`/conversations/${cv.id}`);
    assert.equal(cab.json.podeEnviar, false);
    assert.equal(cab.json.motivoNaoEnvia, "Envio desligado");
    assert.equal((await post(`/conversations/${cv.id}/messages`, { texto: "Oi!", pedidoId: "pedido-0001" })).json.code, "ENVIO_DESLIGADO");
    process.env.IG_DM_SEND_ENABLED = "1";
    cab = await get(`/conversations/${cv.id}`);
    assert.equal(cab.json.podeEnviar, true);
    assert.equal(cab.json.janela.aberta, true);
    assert.equal((await post(`/conversations/${cv.id}/messages`, { texto: " ", pedidoId: "pedido-0002" })).status, 422);
    const e1 = await post(`/conversations/${cv.id}/messages`, { texto: "Atendemos das 8h às 18h.", pedidoId: "pedido-0003" }, "COLLABORATOR");
    assert.equal(e1.status, 201, JSON.stringify(e1.json));
    assert.deepEqual([e1.json.mensagem.status, e1.json.mensagem.origem, e1.json.mensagem.direcao], ["enviada", "equipe", "out"]);
    const e2 = await post(`/conversations/${cv.id}/messages`, { texto: "Atendemos das 8h às 18h.", pedidoId: "pedido-0003" }, "COLLABORATOR");
    assert.equal(e2.status, 200);
    assert.equal(e2.json.mensagem.id, e1.json.mensagem.id);
    assert.equal(chamadas.length, 1, "o mesmo pedidoId não chama a Meta de novo");
    assert.deepEqual([chamadas[0].pageId, chamadas[0].recipientId, chamadas[0].token], [c.pageId, pessoa, TOKEN]);
    // O eco do envio (webhook) não duplica.
    const [linha] = await p.$queryRaw<Array<{ mid: string }>>`SELECT mid FROM ig_dm_messages WHERE id = ${e1.json.mensagem.id}`;
    await viaWebhook({ object: "instagram", entry: [{ id: c.ext, time: Date.now(), messaging: [{ sender: { id: c.ext }, recipient: { id: pessoa }, timestamp: Date.now(), message: { mid: linha.mid, text: "Atendemos das 8h às 18h.", is_echo: true } }] }] });
    const novas = await get(`/conversations/${cv.id}/messages?depois=${encodeURIComponent(cursor)}`);
    assert.deepEqual(novas.json.mensagens.map((m: any) => m.id), [e1.json.mensagem.id]);

    // 3) PARAR pela busca: supressão, execução cancelada e marca na conversa.
    const [ct] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM channel_contacts WHERE channel_account_id = ${c.id} AND external_id = ${pessoa}`;
    await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, name, status, updated_at) VALUES (${`${f.prefixo}-fl`}, ${a.id}, ${orgA}, 'Fluxo', 'no_ar', now())`;
    await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash)
      VALUES (${`${f.prefixo}-fv`}, ${`${f.prefixo}-fl`}, ${a.id}, ${orgA}, 1, 1, '{"nodes":[]}'::jsonb, 'h')`;
    await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, updated_at)
      VALUES (${`${f.prefixo}-run`}, ${a.id}, ${orgA}, ${`${f.prefixo}-fl`}, ${`${f.prefixo}-fv`}, ${c.id}, ${ct.id}, 'esperando', now())`;
    const t3 = new Date(agora.getTime() - 40 * 60_000);
    const { r: b2 } = await viaBusca(c, [gmsg(c.ext, pessoa, `mid.p.${pessoa}`, "PARAR", t3)], agora);
    assert.equal(b2.novas, 1);
    const [run] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_runs WHERE id = ${`${f.prefixo}-run`}`;
    assert.equal(run.status, "cancelada", "PARAR cancela a execução aberta");
    cab = await get(`/conversations/${cv.id}`);
    assert.equal(cab.json.automacoes.optOut.ativo, true);
    assert.equal(cab.json.automacoes.optOut.origem, "mensagem");
    assert.equal(cab.json.automacoes.optOut.podeDesfazer, true);
    assert.equal((await get("/conversations")).json.conversas[0].automacoes.optOut, true);
    assert.equal((await get(`/conversations/${cv.id}`, "COLLABORATOR")).json.automacoes.optOut.podeDesfazer, false);
    // Desfazer: COLLABORATOR não; OWNER com motivo.
    assert.equal((await post(`/conversations/${cv.id}/optout/revoke`, { motivo: "pedido da pessoa" }, "COLLABORATOR")).status, 403);
    assert.equal((await post(`/conversations/${cv.id}/optout/revoke`, { motivo: "" })).status, 400);
    const dono: any = await f.usuario({ role: "OWNER", clientIds: [a.id], organizationId: orgA });
    const rv = await post(`/conversations/${cv.id}/optout/revoke`, { motivo: "a pessoa pediu para voltar" }, "OWNER", dono.id);
    assert.equal(rv.status, 200, JSON.stringify(rv.json));
    assert.deepEqual(rv.json.automacoes.optOut, { ativo: false });
    assert.equal((await post(`/conversations/${cv.id}/optout/revoke`, { motivo: "de novo" }, "OWNER", dono.id)).json.code, "SEM_OPTOUT");

    // 4) pausar e retomar.
    await p.$executeRaw`UPDATE automation_runs SET status = 'esperando', next_run_at = '2100-01-01T00:00:00Z' WHERE id = ${`${f.prefixo}-run`}`;
    const pz = await post(`/conversations/${cv.id}/automations/pause`, { pausar: true }, "GESTOR");
    assert.equal(pz.status, 200, JSON.stringify(pz.json));
    assert.deepEqual(pz.json.automacoes.pausa, { ativa: true, ate: null, tipo: "ate_retomar", podeAlterar: true });
    const [h] = await p.$queryRaw<Array<{ h: Date }>>`SELECT human_takeover_until AS h FROM channel_contacts WHERE id = ${ct.id}`;
    assert.equal(h.h.toISOString(), "2100-01-01T00:00:00.000Z");
    assert.equal((await get("/conversations")).json.conversas[0].automacoes.pausadas, true);
    const rt = await post(`/conversations/${cv.id}/automations/pause`, { pausar: false });
    assert.equal(rt.json.automacoes.pausa.ativa, false);
    const [run2] = await p.$queryRaw<Array<{ next_run_at: Date }>>`SELECT next_run_at FROM automation_runs WHERE id = ${`${f.prefixo}-run`}`;
    assert.ok(run2.next_run_at.getTime() < Date.now() + 1000, "retomar acorda o que a pausa segurou");
    assert.equal((await post(`/conversations/${cv.id}/automations/pause`, { pausar: "sim" })).status, 400);

    // 5) papéis e escopo.
    assert.equal((await get("/conversations", "CLIENT")).status, 403);
    assert.equal((await get("/conversations", "COLLABORATOR")).status, 200);
    assert.equal((await req("GET", `/api/automations/direct/conversations?clientId=${a.id}`, { role: "OWNER", orgId: outroCli.organizationId })).status, 404);
    assert.equal((await req("GET", `/api/automations/direct/conversations/${cv.id}?clientId=${outroCli.id}`, { role: "OWNER", orgId: outroCli.organizationId })).status, 404);
    assert.equal((await get("/conversations?cursor=lixo")).status, 400);

    // 6) janela fechada: 409 sem chamar a Meta.
    const pessoa2 = novaPessoa();
    const velha = new Date(agora.getTime() - 25 * 3600_000);
    await viaWebhook(ev(c.ext, pessoa2, `mid.v.${pessoa2}`, "Oi", velha.getTime()));
    const conv2 = (await get("/conversations")).json.conversas.find((x: any) => x.janela.aberta === false);
    assert.ok(conv2, "conversa velha na lista");
    cab = await get(`/conversations/${conv2.id}`);
    assert.deepEqual([cab.json.podeEnviar, cab.json.motivoNaoEnvia, cab.json.janela.motivo], [false, "Fora da janela de 24 h do Instagram", "Fora da janela de 24 h do Instagram"]);
    const antes = chamadas.length;
    const fj = await post(`/conversations/${conv2.id}/messages`, { texto: "Oi", pedidoId: "pedido-0004" });
    assert.deepEqual([fj.status, fj.json.code], [409, "JANELA_FECHADA"]);
    assert.equal(chamadas.length, antes);

    // 7) nada sensível em nenhuma resposta.
    for (const b of brutos) {
      for (const proibido of [TOKEN, c.pageId, pessoa, pessoa2, c.ext]) assert.ok(!b.includes(proibido), `resposta com dado proibido: ${b.slice(0, 200)}`);
    }

    // 8) LGPD: a exclusão do titular apaga conversa e mensagens.
    // (na exclusão real o módulo de automações apaga as execuções antes do de canais)
    await p.$executeRaw`DELETE FROM automation_runs WHERE client_id = ${a.id}`;
    const { channelsPrivacy } = await import("../modules/channels/privacy.js");
    const cont = await p.$transaction((tx) => channelsPrivacy.privacy.eraseContact(tx, a.id, { channel: "instagram", key: pessoa }));
    assert.equal(cont.dmConversations, 1);
    assert.ok(cont.dmMessages >= 4);
    const [resto] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM ig_dm_messages m JOIN ig_dm_conversations v ON v.id = m.conversation_id WHERE v.id = ${cv.id}`;
    assert.equal(resto.n, 0);
  } finally {
    server.close();
  }
});

test("IG.dm: erro da Meta vira falhou com texto fixo; resultado ambíguo fica não confirmado e o eco fecha", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const c = await conta(a, novaExt());
  const pessoa = novaPessoa();
  process.env.IG_DM_INBOX_ENABLED = "1";
  process.env.IG_DM_SEND_ENABLED = "1";
  process.env.IG_DM_ACCOUNTS = c.id;
  const { GraphError } = await import("../modules/organic/organic.graph.js");
  let modo: "recusa" | "ambiguo" = "recusa";
  const { server, req } = await montarApp({
    enviar: async () => {
      if (modo === "recusa") throw new GraphError("(#10) mensagem crua com dado 5599", "permission", 10, undefined, { httpStatus: 400 });
      throw new GraphError("Tempo esgotado ao chamar a Meta (30 s)", "transient", undefined, undefined, { timedOut: true });
    },
  });
  try {
    await viaWebhook(ev(c.ext, pessoa, `mid.x.${pessoa}`, "Oi", Date.now() - 60_000));
    const lista = await req("GET", `/api/automations/direct/conversations?clientId=${a.id}`, { orgId: a.organizationId });
    const id = lista.json.conversas[0].id;
    const r1 = await req("POST", `/api/automations/direct/conversations/${id}/messages?clientId=${a.id}`, { orgId: a.organizationId, body: { texto: "Olá", pedidoId: "pedido-1001" } });
    assert.deepEqual([r1.status, r1.json.code, r1.json.mensagem.status, r1.json.mensagem.erro], [502, "META_RECUSOU", "falhou", "Falta permissão da Meta para responder."]);
    assert.ok(!JSON.stringify(r1.json).includes("5599"));
    modo = "ambiguo";
    const r2 = await req("POST", `/api/automations/direct/conversations/${id}/messages?clientId=${a.id}`, { orgId: a.organizationId, body: { texto: "Tudo bem?", pedidoId: "pedido-1002" } });
    assert.deepEqual([r2.status, r2.json.mensagem.status], [202, "nao_confirmada"]);
    // O eco com o mesmo texto fecha a linha local (sem linha nova).
    await viaWebhook({ object: "instagram", entry: [{ id: c.ext, time: Date.now(), messaging: [{ sender: { id: c.ext }, recipient: { id: pessoa }, timestamp: Date.now(), message: { mid: `mid.eco.${pessoa}`, text: "Tudo bem?", is_echo: true } }] }] });
    const msgs = await req("GET", `/api/automations/direct/conversations/${id}/messages?clientId=${a.id}`, { orgId: a.organizationId });
    const saidas = msgs.json.mensagens.filter((m: any) => m.direcao === "out");
    assert.deepEqual(saidas.map((m: any) => [m.texto, m.status]), [["Olá", "falhou"], ["Tudo bem?", "enviada"]]);
  } finally {
    server.close();
  }
});
