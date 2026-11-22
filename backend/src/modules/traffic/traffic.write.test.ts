/**
 * Ligar/desligar campanha/conjunto/anúncio (traffic.write.ts + traffic.write.routes.ts).
 * Meta e banco são dependências falsas: nenhum teste chama a Graph API.
 *   cd backend && node --import tsx --test src/modules/traffic/traffic.write.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

// Rede bloqueada: se algum caminho escapar das dependências falsas e tentar a Meta, o teste falha.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof URL ? input.href : input?.url ?? input);
  if (/graph\.facebook\.com/i.test(url)) throw new Error(`chamada real à Meta bloqueada no teste: ${init?.method ?? "GET"} ${url}`);
  return realFetch(input, init);
}) as typeof fetch;

const express = (await import("express")).default;
const { createTrafficWriteRoutes } = await import("./traffic.write.routes.js");
const { cascata, motivoBloqueio, erroMetaAmigavel } = await import("./traffic.write.js");
const { AdsGraphError } = await import("./traffic.graph.js");
const { tabsForPath } = await import("../../middlewares/access.js");
type StatusDeps = import("./traffic.write.js").StatusDeps;

const CLIENT = "cli1";
const CONTA = "act_111222";

interface Row { id: string; nome: string; status: string | null; effectiveStatus: string | null; nivel: string; conta: string; clientId: string }

function fakeDeps(rows: Row[], opts: { postError?: unknown; fresh?: { status?: string; effective_status?: string } } = {}) {
  const calls = { post: [] as Array<[string, string]>, get: [] as string[], save: [] as unknown[][], audit: [] as Record<string, unknown>[] };
  const deps: StatusDeps = {
    async find(clientId, conta, nivel, id) {
      const r = rows.find((x) => x.clientId === clientId && x.conta === conta && x.nivel === nivel && x.id === id);
      return r ? { id: r.id, nome: r.nome, status: r.status, effectiveStatus: r.effectiveStatus } : null;
    },
    async postStatus(_c, id, status) {
      calls.post.push([id, status]);
      if (opts.postError) throw opts.postError;
      return { success: true };
    },
    async getStatus(_c, id) {
      calls.get.push(id);
      return opts.fresh ?? {};
    },
    async save(...args) { calls.save.push(args); },
    audit(f) { calls.audit.push(f); },
  };
  return { deps, calls };
}

async function withServer(
  deps: StatusDeps,
  user: { id: string; role: string } | null,
  fn: (post: (body: unknown, conta?: string) => Promise<{ status: number; body: any }>) => Promise<void>,
  opts: { maxPorMinuto?: number; tokenOk?: boolean } = {},
) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (user) (req as any).user = { ...user, organizationId: "org1", access: null };
    // o que o middleware de cliente de traffic.routes.ts deixa pronto
    res.locals.traffic = { clientId: CLIENT, contas: [{ id: CONTA, nome: null }], fallback: { metaTokenOk: opts.tokenOk ?? true } };
    next();
  });
  app.use(createTrafficWriteRoutes(deps, { maxPorMinuto: opts.maxPorMinuto }));
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const post = async (body: unknown, conta = CONTA) => {
    const res = await realFetch(`http://127.0.0.1:${port}/api/traffic/${CLIENT}/campanhas/status?conta=${conta}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    await fn(post);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const ADMIN = { id: "u-admin", role: "ADMIN" };
const camp: Row = { id: "123", nome: "Campanha A", status: "ACTIVE", effectiveStatus: "ACTIVE", nivel: "campanha", conta: CONTA, clientId: CLIENT };

test("pausa uma campanha: POST na Meta, lê de volta, grava no banco e audita", async () => {
  const { deps, calls } = fakeDeps([camp], { fresh: { status: "PAUSED", effective_status: "PAUSED" } });
  await withServer(deps, ADMIN, async (post) => {
    const r = await post({ nivel: "campanha", id: "123", status: "PAUSED" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, nivel: "campanha", id: "123", status_config: "PAUSED", status_meta: "PAUSED", status: "pausado", mudou: true });
  });
  assert.deepEqual(calls.post, [["123", "PAUSED"]]);
  assert.deepEqual(calls.get, ["123"]);
  assert.deepEqual(calls.save, [[CLIENT, CONTA, "campanha", "123", "PAUSED", "PAUSED"]]);
  assert.equal(calls.audit.length, 1);
  assert.equal(calls.audit[0].userId, "u-admin");
  assert.equal(calls.audit[0].de, "ACTIVE");
  assert.equal(calls.audit[0].para, "PAUSED");
});

test("ativar um anúncio cuja campanha está pausada devolve CAMPAIGN_PAUSED (aviso na tela)", async () => {
  const ad: Row = { id: "777", nome: "Anúncio", status: "PAUSED", effectiveStatus: "CAMPAIGN_PAUSED", nivel: "anuncio", conta: CONTA, clientId: CLIENT };
  const { deps } = fakeDeps([ad], { fresh: { status: "ACTIVE", effective_status: "CAMPAIGN_PAUSED" } });
  await withServer(deps, { id: "g1", role: "GESTOR" }, async (post) => {
    const r = await post({ nivel: "anuncio", id: "777", status: "ACTIVE" });
    assert.equal(r.status, 200);
    assert.equal(r.body.status_config, "ACTIVE");
    assert.equal(r.body.status_meta, "CAMPAIGN_PAUSED");
  });
});

test("já no status pedido: não chama a Meta", async () => {
  const { deps, calls } = fakeDeps([camp]);
  await withServer(deps, ADMIN, async (post) => {
    const r = await post({ nivel: "campanha", id: "123", status: "ACTIVE" });
    assert.equal(r.status, 200);
    assert.equal(r.body.mudou, false);
  });
  assert.equal(calls.post.length, 0);
});

test("objeto de outro cliente/conta ou de outro nível: 404 e nada vai para a Meta", async () => {
  const outro: Row = { ...camp, id: "999", clientId: "outro-cliente" };
  const outraConta: Row = { ...camp, id: "555", conta: "act_999999" };
  const { deps, calls } = fakeDeps([camp, outro, outraConta]);
  await withServer(deps, ADMIN, async (post) => {
    assert.equal((await post({ nivel: "campanha", id: "999", status: "PAUSED" })).status, 404);
    assert.equal((await post({ nivel: "campanha", id: "555", status: "PAUSED" })).status, 404);
    assert.equal((await post({ nivel: "anuncio", id: "123", status: "PAUSED" })).status, 404);
    // conta que não é do cliente
    const r = await post({ nivel: "campanha", id: "123", status: "PAUSED" }, "act_999999");
    assert.equal(r.status, 404);
    assert.equal(r.body.code, "CONTA_NAO_ENCONTRADA");
  });
  assert.equal(calls.post.length, 0);
});

test("perfil CLIENT (e colaborador) recebe 403 e nada vai para a Meta", async () => {
  const { deps, calls } = fakeDeps([camp]);
  for (const role of ["CLIENT", "COLLABORATOR"]) {
    await withServer(deps, { id: `u-${role}`, role }, async (post) => {
      const r = await post({ nivel: "campanha", id: "123", status: "PAUSED" });
      assert.equal(r.status, 403);
      assert.equal(r.body.code, "ACESSO_NEGADO");
    });
  }
  await withServer(deps, null, async (post) => {
    assert.equal((await post({ nivel: "campanha", id: "123", status: "PAUSED" })).status, 403);
  });
  assert.equal(calls.post.length, 0);
});

test("erro da Meta vira mensagem amigável, sem token, e o banco não muda", async () => {
  const err = new AdsGraphError("(#200) Requires ads_management permission access_token=EAAB1234567890abcdefghijklmnop", { status: 403, code: 200 });
  const { deps, calls } = fakeDeps([camp], { postError: err });
  await withServer(deps, ADMIN, async (post) => {
    const r = await post({ nivel: "campanha", id: "123", status: "PAUSED" });
    assert.equal(r.status, 502);
    assert.equal(r.body.code, "META_SEM_PERMISSAO");
    assert.match(r.body.error, /permissão/);
    assert.doesNotMatch(JSON.stringify(r.body), /EAAB|access_token/);
  });
  assert.equal(calls.save.length, 0);
  assert.equal(calls.audit.length, 0);
});

test("mapeamento de erros da Meta", () => {
  assert.equal(erroMetaAmigavel(new AdsGraphError("User request limit reached", { status: 400, code: 17 })).http, 429);
  assert.equal(erroMetaAmigavel(new AdsGraphError("Invalid OAuth access token", { status: 400, code: 190 })).code, "TOKEN_INVALIDO");
  assert.equal(erroMetaAmigavel(new AdsGraphError("Ad is pending review", { status: 400, code: 100 })).code, "META_EM_ANALISE");
  assert.equal(erroMetaAmigavel(new AdsGraphError("Cannot edit an archived ad", { status: 400, code: 100 })).code, "META_ARQUIVADO");
  assert.equal(erroMetaAmigavel(new AdsGraphError("Tempo esgotado ao chamar a Meta", { status: 599, code: 2 })).code, "META_INDISPONIVEL");
  const other = erroMetaAmigavel(new AdsGraphError("Something odd https://graph.facebook.com/v21.0/123?access_token=EAAxxxxxxxxxxxxxxxxxxxxxxxxx", { status: 400, code: 100 }));
  assert.equal(other.code, "META_FALHOU");
  assert.doesNotMatch(other.error, /EAA|access_token=EAA|graph\.facebook/);
});

test("validação do corpo, item arquivado/em análise e token ausente", async () => {
  const arq: Row = { ...camp, id: "321", status: "ARCHIVED", effectiveStatus: "ARCHIVED" };
  const rev: Row = { id: "654", nome: "Ad", status: "ACTIVE", effectiveStatus: "PENDING_REVIEW", nivel: "anuncio", conta: CONTA, clientId: CLIENT };
  const { deps, calls } = fakeDeps([camp, arq, rev]);
  await withServer(deps, ADMIN, async (post) => {
    assert.equal((await post({ nivel: "campanha", id: "123", status: "DELETED" })).status, 400);
    assert.equal((await post({ nivel: "conta", id: "123", status: "PAUSED" })).status, 400);
    assert.equal((await post({ nivel: "campanha", id: "12a", status: "PAUSED" })).status, 400);
    const a = await post({ nivel: "campanha", id: "321", status: "ACTIVE" });
    assert.equal(a.status, 409);
    assert.equal(a.body.code, "NAO_ALTERAVEL");
    assert.equal((await post({ nivel: "anuncio", id: "654", status: "PAUSED" })).status, 409);
  });
  await withServer(deps, ADMIN, async (post) => {
    const r = await post({ nivel: "campanha", id: "123", status: "PAUSED" });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "TOKEN_INVALIDO");
  }, { tokenOk: false });
  assert.equal(calls.post.length, 0);
});

test("trava por usuário: passou do limite por minuto → 429", async () => {
  const { deps } = fakeDeps([camp]);
  await withServer(deps, ADMIN, async (post) => {
    assert.equal((await post({ nivel: "campanha", id: "123", status: "ACTIVE" })).status, 200);
    assert.equal((await post({ nivel: "campanha", id: "123", status: "ACTIVE" })).status, 200);
    const r = await post({ nivel: "campanha", id: "123", status: "ACTIVE" });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, "LIMITE_MUDANCAS");
  }, { maxPorMinuto: 2 });
});

test("cascata: pausar/ativar campanha e conjunto ajusta o effective_status dos filhos", () => {
  const adsets = [
    { id: "s1", status: "ACTIVE", effectiveStatus: "ACTIVE" },
    { id: "s2", status: "PAUSED", effectiveStatus: "PAUSED" },
  ];
  const ads = [
    { id: "a1", adsetId: "s1", status: "ACTIVE", effectiveStatus: "ACTIVE" },
    { id: "a2", adsetId: "s1", status: "PAUSED", effectiveStatus: "PAUSED" },
    { id: "a3", adsetId: "s2", status: "ACTIVE", effectiveStatus: "ADSET_PAUSED" },
    { id: "a4", adsetId: "s1", status: "ACTIVE", effectiveStatus: "DISAPPROVED" },
  ];
  const p = cascata("campanha", "PAUSED", adsets, ads);
  assert.deepEqual([...p.adsets], [["CAMPAIGN_PAUSED", ["s1"]]]);
  assert.deepEqual([...p.ads], [["CAMPAIGN_PAUSED", ["a1"]]]);

  const pausedAdsets = [{ id: "s1", status: "ACTIVE", effectiveStatus: "CAMPAIGN_PAUSED" }, adsets[1]];
  const pausedAds = [{ ...ads[0], effectiveStatus: "CAMPAIGN_PAUSED" }, ads[1], ads[2], ads[3]];
  const a = cascata("campanha", "ACTIVE", pausedAdsets, pausedAds);
  assert.deepEqual([...a.adsets], [["ACTIVE", ["s1"]]]);
  assert.deepEqual([...a.ads], [["ACTIVE", ["a1"]]]);

  const c = cascata("conjunto", "PAUSED", [], ads.filter((x) => x.adsetId === "s1"));
  assert.deepEqual([...c.ads], [["ADSET_PAUSED", ["a1"]]]);
  assert.equal(cascata("anuncio", "PAUSED", adsets, ads).ads.size, 0);
});

test("motivoBloqueio e aba liberada para a rota nova", () => {
  assert.equal(motivoBloqueio("ACTIVE", "ACTIVE"), null);
  assert.equal(motivoBloqueio("PAUSED", "CAMPAIGN_PAUSED"), null);
  assert.match(motivoBloqueio("ARCHIVED", "ARCHIVED") ?? "", /arquivados/);
  assert.match(motivoBloqueio("ACTIVE", "DISAPPROVED") ?? "", /Reprovado/);
  assert.match(motivoBloqueio("ACTIVE", "IN_PROCESS") ?? "", /análise/);
  assert.deepEqual(tabsForPath("POST", "/api/traffic/c1/campanhas/status")?.tabs, ["campanhas", "criativos"]);
});
