/**
 * 1C.3 com banco, pelo app inteiro (buildApp, login por cookie): chave, papéis, isolamento por organização e por usuário,
 * código vencido, reusado, de outro cliente, dois consumos juntos (só um passa), conferência da Meta pelo adaptador falso,
 * número de outro cliente, auditoria, e que o banco e o log só veem o hash (nunca o código nem o token).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/whatsappConnection.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SENHA = "Senha-de-teste-123";
const CHAVE = "WHATSAPP_CONNECTION_START_ENABLED";
const guardado = process.env[CHAVE];
const TOKEN = "EAAG-token-secreto-do-teste-1c3";

type P = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (guardado === undefined) delete process.env[CHAVE];
  else process.env[CHAVE] = guardado;
  if (!f) return;
  const p = await db();
  // FKs RESTRICT para clients e organizations: códigos e contas saem antes da limpeza da fábrica.
  // governance_events é só de inserção: as linhas do teste ficam no banco descartável.
  await p.$executeRaw`DELETE FROM whatsapp_connection_codes WHERE organization_id LIKE ${`${f.prefixo}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${f.prefixo}%`}`;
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
const chamar = async (url: string, cookie: string | null, path: string, body: unknown) => {
  const r = await fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any, cache: r.headers.get("cache-control") };
};

/** Captura tudo o que vai ao log (logger e os filhos por requisição) para procurar o código e o token. */
async function capturarLog(): Promise<{ textos: string[]; parar: () => void }> {
  const { logger } = await import("../utils/logger.js");
  const textos: string[] = [];
  const niveis = ["info", "warn", "error", "debug", "fatal", "trace"] as const;
  const embrulhar = (l: any) => {
    for (const n of niveis) {
      const orig = l[n];
      l[n] = function (this: unknown, ...args: unknown[]) {
        textos.push(JSON.stringify(args, (_k, v) => (v instanceof Error ? `${v.message} ${v.stack}` : v)));
        return orig.apply(l, args);
      };
    }
    return l;
  };
  const origChild = logger.child;
  const origs = Object.fromEntries(niveis.map((n) => [n, (logger as any)[n]]));
  embrulhar(logger);
  (logger as any).child = function (...args: unknown[]) { return embrulhar((origChild as any).apply(logger, args)); };
  return { textos, parar: () => { Object.assign(logger, origs); (logger as any).child = origChild; } };
}

const WABA = "1000001";
const NUM = "2000001";
const NUM_OUTRO = "2000002";
const NUM_DO_B = "2000003";

test("1C.3 código de uso único: chave, papéis, isolamento, vencido, reusado, outro cliente, corrida, Meta, hash e log", { skip }, async () => {
  const p = await db();
  const { portaFalsa, usarPortaMeta } = await import("../modules/whatsapp/conexaoMeta.porta.js");
  const ESC = (ids: string[]) => ["whatsapp_business_management", "whatsapp_business_messaging"].map((scope) => ({ scope, targetIds: ids }));
  const falsa = portaFalsa({
    appId: "app-agencia",
    trocas: {
      "meta-ok": { accessToken: TOKEN, debug: { appId: "app-agencia", isValid: true, granularScopes: ESC([WABA]) } },
      "meta-sem-waba": { accessToken: TOKEN, debug: { appId: "app-agencia", isValid: true, granularScopes: ESC(["999"]) } },
      "meta-outro-app": { accessToken: TOKEN, debug: { appId: "app-de-outro", isValid: true, granularScopes: ESC([WABA]) } },
      "meta-invalido": { accessToken: TOKEN, debug: { appId: "app-agencia", isValid: false, granularScopes: ESC([WABA]) } },
    },
    numeros: { [WABA]: [NUM, NUM_OUTRO, NUM_DO_B] },
  });

  const cliA: any = await f!.cliente();
  const cliA2: any = await f!.cliente({ id: cliA.organizationId });
  const cliCancelado: any = await f!.cliente({ id: cliA.organizationId }, { status: "CANCELADO" });
  const cliB: any = await f!.cliente();
  const dono = await pessoa("OWNER", { organizationId: cliA.organizationId });
  const admin = await pessoa("ADMIN", { organizationId: cliA.organizationId });
  const gestor = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["whatsapp"] });
  const colab = await pessoa("COLLABORATOR", { clientIds: [cliA.id], modules: ["whatsapp"] });
  const clienteUser = await pessoa("CLIENT", { clientIds: [cliA.id], modules: ["whatsapp"] });
  const donoB = await pessoa("OWNER", { organizationId: cliB.organizationId });

  // Número já ativo no cliente B (outra organização): não pode ir para o A.
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${`${f!.prefixo}-ca-b`}, 'whatsapp', ${NUM_DO_B}, ${cliB.id}, ${cliB.organizationId}, 'CLIENT', 'whatsapp', 'embedded_signup')`;

  const log = await capturarLog();
  const codigos: string[] = [];
  try {
    await comServidor(async (url) => {
      const cD = await logar(url, dono.email as string);
      const cA = await logar(url, admin.email as string);
      const cG = await logar(url, gestor.email as string);
      const cC = await logar(url, colab.email as string);
      const cK = await logar(url, clienteUser.email as string);
      const cB = await logar(url, donoB.email as string);
      const start = (c: string | null, clientId: unknown) => chamar(url, c, "/api/whatsapp/connection/start", { clientId });
      const complete = (c: string | null, body: Record<string, unknown>) =>
        chamar(url, c, "/api/whatsapp/connection/complete", { codigoMeta: "meta-ok", wabaId: WABA, phoneNumberId: NUM, ...body });
      const novo = async (c: string, clientId: string) => {
        const r = await start(c, clientId);
        assert.equal(r.status, 201, JSON.stringify(r.json));
        codigos.push(r.json.codigo);
        return r.json.codigo as string;
      };
      const linha = async (codigo: string) => (await p.$queryRaw<Array<any>>`
        SELECT id, organization_id, client_id, code_hash, created_by_user_id, used_at, used_by_user_id, created_at, expires_at
          FROM whatsapp_connection_codes WHERE code_hash = ${createHash("sha256").update(codigo).digest("hex")}`)[0];

      // Chave desligada: 404 antes de tudo, mesmo logado; nada é gravado.
      delete process.env[CHAVE];
      assert.deepEqual([(await start(cD, cliA.id)).status, (await start(cD, cliA.id)).json.code], [404, "NOT_FOUND"]);
      assert.equal((await complete(cD, { codigo: "x" })).status, 404);
      assert.equal((await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int n FROM whatsapp_connection_codes WHERE organization_id = ${cliA.organizationId}`)[0].n, 0);
      process.env[CHAVE] = "1";

      // Login e papéis: sem sessão 401; GESTOR, COLLABORATOR e CLIENT 403 (mesmo com o cliente e o módulo whatsapp).
      assert.equal((await start(null, cliA.id)).status, 401);
      assert.equal((await complete(null, { codigo: "x" })).status, 401);
      for (const c of [cG, cC, cK]) {
        assert.equal((await start(c, cliA.id)).status, 403);
        assert.equal((await complete(c, { codigo: "x".repeat(43) })).status, 403);
      }

      // Corpo e cliente: sem cliente 400, de outra organização 404, cancelado 409.
      assert.deepEqual([(await start(cD, "")).status, (await start(cD, undefined)).json.code], [400, "MISSING_CLIENT"]);
      assert.equal((await start(cD, cliB.id)).status, 404);
      assert.equal((await start(cB, cliA.id)).status, 404);
      assert.deepEqual([(await start(cD, cliCancelado.id)).status], [409]);

      // Geração: 201, no-store, 10 min pela hora do banco, só o hash no banco.
      const r1 = await start(cD, cliA.id);
      assert.equal(r1.status, 201);
      assert.match(r1.cache ?? "", /no-store/);
      const c1: string = r1.json.codigo;
      codigos.push(c1);
      assert.match(c1, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(r1.json.validadeMin, 10);
      const l1 = await linha(c1);
      assert.ok(l1, "linha achada pelo SHA-256 do código");
      assert.deepEqual([l1.organization_id, l1.client_id, l1.created_by_user_id, l1.used_at], [cliA.organizationId, cliA.id, dono.id, null]);
      assert.equal(l1.expires_at.getTime() - l1.created_at.getTime(), 10 * 60_000);
      assert.equal(new Date(r1.json.expiraEm).getTime(), l1.expires_at.getTime());

      // Isolamento: dono de outra organização e outro usuário da mesma organização não consomem (404) nem gastam o código.
      assert.deepEqual([(await complete(cB, { codigo: c1 })).status, (await complete(cB, { codigo: c1 })).json.code], [404, "CODIGO_INVALIDO"]);
      assert.deepEqual([(await complete(cA, { codigo: c1 })).status], [404]);
      assert.equal((await linha(c1)).used_at, null, "tentativa alheia não queima o código");

      // Código de outro cliente: a tela diz cliente A2, o código é do A: 409, sem gastar.
      const outro = await complete(cD, { codigo: c1, clientId: cliA2.id });
      assert.deepEqual([outro.status, outro.json.code], [409, "CODIGO_OUTRO_CLIENTE"]);
      assert.equal((await linha(c1)).used_at, null);

      // Porta padrão (sem 1C.1): o código é gasto e a resposta é 503; repetir dá 409 CODIGO_USADO.
      const sem = await complete(cD, { codigo: c1 });
      assert.deepEqual([sem.status, sem.json.code], [503, "META_NAO_CONFIGURADA"]);
      assert.equal((await linha(c1)).used_by_user_id, dono.id);
      const usado1 = await complete(cD, { codigo: c1 });
      assert.deepEqual([usado1.status, usado1.json.code], [409, "CODIGO_USADO"]);

      const antes = usarPortaMeta(falsa);
      try {
        // Sucesso: o cliente vem do código, não do cookie do cliente ativo nem do corpo.
        const c2 = await novo(cD, cliA.id);
        const ok = await chamar(url, `${cD}; gfb_active_client=${cliA2.id}`, "/api/whatsapp/connection/complete",
          { codigo: c2, codigoMeta: "meta-ok", wabaId: WABA, phoneNumberId: NUM });
        assert.equal(ok.status, 200, JSON.stringify(ok.json));
        assert.deepEqual(ok.json, { ok: true, clientId: cliA.id, wabaId: WABA, phoneNumberId: NUM });
        assert.match(ok.cache ?? "", /no-store/);
        assert.equal(JSON.stringify(ok.json).includes(TOKEN), false, "token fora da resposta");
        const l2 = await linha(c2);
        assert.equal(l2.used_by_user_id, dono.id);
        assert.ok(l2.used_at instanceof Date);
        const reuso = await complete(cD, { codigo: c2 });
        assert.deepEqual([reuso.status, reuso.json.code], [409, "CODIGO_USADO"]);

        // Vencido: 410 e não consome.
        const c3 = await novo(cD, cliA.id);
        await p.$executeRaw`UPDATE whatsapp_connection_codes SET created_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes'
          WHERE code_hash = ${createHash("sha256").update(c3).digest("hex")}`;
        const venc = await complete(cD, { codigo: c3 });
        assert.deepEqual([venc.status, venc.json.code], [410, "CODIGO_VENCIDO"]);
        assert.equal((await linha(c3)).used_at, null);

        // Dois consumos juntos do mesmo código: só um passa.
        const c4 = await novo(cA, cliA2.id);
        const juntos = await Promise.all([complete(cA, { codigo: c4 }), complete(cA, { codigo: c4 })]);
        assert.deepEqual(juntos.map((r) => r.status).sort(), [200, 409]);
        assert.equal(juntos.find((r) => r.status === 200)!.json.clientId, cliA2.id);
        assert.equal(juntos.find((r) => r.status === 409)!.json.code, "CODIGO_USADO");

        // Conferência da Meta (todas gastam o código).
        const casos: Array<[string, Record<string, unknown>, number, string]> = [
          ["sem WABA no granular_scopes", { codigoMeta: "meta-sem-waba" }, 403, "AUTORIZACAO_SEM_WABA"],
          ["token de outro app", { codigoMeta: "meta-outro-app" }, 403, "APP_DIFERENTE"],
          ["token inválido no debug_token", { codigoMeta: "meta-invalido" }, 403, "TOKEN_INVALIDO"],
          ["número fora da WABA", { phoneNumberId: "2999999" }, 403, "NUMERO_FORA_DA_WABA"],
          ["número ativo em outro cliente", { phoneNumberId: NUM_DO_B }, 409, "NUMERO_DE_OUTRO_CLIENTE"],
          ["Meta recusou o código", { codigoMeta: "meta-desconhecido" }, 502, "META_RECUSOU"],
        ];
        for (const [nome, extra, status, code] of casos) {
          const c = await novo(cA, cliA.id);
          const r = await complete(cA, { codigo: c, ...extra });
          assert.deepEqual([r.status, r.json.code], [status, code], nome);
          assert.ok((await linha(c)).used_at instanceof Date, `${nome}: código gasto`);
        }
        const dados = await complete(cA, { codigo: c1, wabaId: "abc" });
        assert.deepEqual([dados.status, dados.json.code], [400, "DADOS_INVALIDOS"]);
      } finally {
        usarPortaMeta(antes);
      }
    });
  } finally {
    log.parar();
  }

  // Auditoria: quem, qual cliente e o desfecho, sem o código nem o token.
  const eventos = await p.$queryRaw<Array<{ client_id: string; actor_user_id: string; kind: string; target: string; etapa: string; motivo_r: string | null; motivo: string; tudo: string }>>`
    SELECT client_id, actor_user_id, kind, target, after->>'etapa' AS etapa, after->>'motivo' AS motivo_r, motivo, row_to_json(g)::text AS tudo
      FROM governance_events g WHERE target IN (${`whatsapp_conexao:${cliA.id}`}, ${`whatsapp_conexao:${cliA2.id}`}) ORDER BY id`;
  const resumo = eventos.map((e) => `${e.target === `whatsapp_conexao:${cliA.id}` ? "A" : "A2"}|${e.actor_user_id === dono.id ? "dono" : e.actor_user_id === admin.id ? "admin" : e.actor_user_id === donoB.id ? "donoB" : "?"}|${e.etapa}|${e.motivo_r ?? ""}`);
  for (const esperado of [
    "A|dono|codigo_gerado|", "A|donoB|conexao_recusada|codigo_outra_organizacao", "A|admin|conexao_recusada|codigo_outro_usuario",
    "A|dono|conexao_recusada|codigo_outro_cliente", "A|dono|conexao_recusada|meta_nao_configurada", "A|dono|conexao_recusada|codigo_usado",
    "A|dono|conexao_conferida|", "A|dono|conexao_recusada|codigo_vencido", "A2|admin|conexao_conferida|", "A2|admin|conexao_recusada|codigo_usado",
    "A|admin|conexao_recusada|escopo_sem_waba", "A|admin|conexao_recusada|app_diferente", "A|admin|conexao_recusada|token_invalido", "A|admin|conexao_recusada|numero_fora_da_waba",
    "A|admin|conexao_recusada|numero_de_outro_cliente", "A|admin|conexao_recusada|meta_recusou_codigo",
  ]) assert.ok(resumo.includes(esperado), `falta na auditoria: ${esperado}\n${resumo.join("\n")}`);
  assert.ok(eventos.every((e) => e.kind === "aprovacao" && e.motivo.length > 0));

  // O texto puro nunca está no banco nem no log; o hash está.
  assert.equal(codigos.length, 10);
  const linhas = await p.$queryRaw<Array<{ t: string }>>`
    SELECT row_to_json(w)::text AS t FROM whatsapp_connection_codes w WHERE organization_id = ${cliA.organizationId}`;
  assert.equal(linhas.length, codigos.length);
  const banco = [...linhas.map((l) => l.t), ...eventos.map((e) => e.tudo)].join("\n");
  const textoLog = log.textos.join("\n");
  assert.ok(textoLog.includes("1C.3 código de conexão gerado") && textoLog.includes("1C.3 conexão conferida"), "o log foi capturado");
  for (const c of codigos) {
    assert.equal(banco.includes(c), false, "código em texto puro no banco");
    assert.equal(textoLog.includes(c), false, "código em texto puro no log");
    assert.ok(banco.includes(createHash("sha256").update(c).digest("hex")), "hash gravado");
  }
  for (const segredo of [TOKEN, "meta-ok"]) {
    assert.equal(banco.includes(segredo), false, `${segredo} no banco`);
    assert.equal(textoLog.includes(segredo), false, `${segredo} no log`);
  }
});

test("1C.3 limite no app real: o usuário que estoura não trava a organização; outro usuário ainda gera", { skip }, async () => {
  process.env[CHAVE] = "1";
  const cli: any = await f!.cliente();
  const x = await pessoa("OWNER", { organizationId: cli.organizationId });
  const y = await pessoa("ADMIN", { organizationId: cli.organizationId });
  await comServidor(async (url) => {
    const cX = await logar(url, x.email as string);
    const cY = await logar(url, y.email as string);
    // 10 pedidos por usuário na janela (LIMITES_PADRAO.startPorUsuario); corpo sem cliente para não gravar nada.
    for (let i = 0; i < 10; i++) assert.equal((await chamar(url, cX, "/api/whatsapp/connection/start", {})).status, 400);
    const estourou = await chamar(url, cX, "/api/whatsapp/connection/start", { clientId: cli.id });
    assert.deepEqual([estourou.status, estourou.json.code], [429, "RATE_LIMIT"]);
    // Mais 25 recusas: com a ordem antiga (IP, organização, usuário) a organização chegaria a 36 e travaria (teto 30).
    for (let i = 0; i < 25; i++) assert.equal((await chamar(url, cX, "/api/whatsapp/connection/start", { clientId: cli.id })).status, 429);
    const outro = await chamar(url, cY, "/api/whatsapp/connection/start", { clientId: cli.id });
    assert.equal(outro.status, 201, "outro usuário da mesma organização ainda gera");
  });
});

test("1C.3 consumo sem organização (SUPER_ADMIN sem vínculo): o filtro de autor continua valendo", { skip }, async () => {
  const p = await db();
  const { criarCodigo, consumirCodigo, hashCodigo } = await import("../modules/whatsapp/connectionStart.js");
  const cli: any = await f!.cliente();
  const autor = `${f!.prefixo}-super-1`;
  const r = await criarCodigo(p, { organizationId: cli.organizationId, clientId: cli.id, userId: autor });
  const hash = hashCodigo(r.codigo);
  const alheio = await consumirCodigo(p, { hash, userId: `${f!.prefixo}-super-2`, organizationId: null, clientIdEsperado: null });
  assert.deepEqual([alheio.ok, !alheio.ok && alheio.recusa], [false, "OUTRO_USUARIO"]);
  const ok = await consumirCodigo(p, { hash, userId: autor, organizationId: null, clientIdEsperado: null });
  assert.deepEqual(ok, { ok: true, id: r.id, organizationId: cli.organizationId, clientId: cli.id });
  const de_novo = await consumirCodigo(p, { hash, userId: autor, organizationId: null, clientIdEsperado: null });
  assert.deepEqual([de_novo.ok, !de_novo.ok && de_novo.recusa], [false, "USADO"]);
});
