/**
 * Nenhuma rota GET devolve token, chave ou segredo semeado (L1070, V3.8-c).
 * Pilha real: percorre as rotas do buildApp e chama cada GET como ADMIN e como OWNER,
 * com :clientId/:id trocados pelo cliente semeado. Sem ALLOW_DB_TESTS=1 pula.
 * Rota que o teste não sabe montar entra em PULADAS com motivo.
 * Limite: só entra o que tem .route na pilha. Middleware que responde GET sem rota
 * (hoje só o express.static do frontend/dist, sem segredo) não é chamado.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "./dbGuard.js";
import { guardarSistema, type LinhaSistema } from "./sistemaGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";

// Sem gateway por ambiente e sem ingestão pública
delete process.env.EVOLUTION_API_URL;
delete process.env.EVOLUTION_API_KEY;
delete process.env.PUBLIC_INGEST_ENABLED;

const P = `semtok${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

/** Segredos semeados: nenhum pode aparecer em resposta nenhuma. */
const SEG = {
  metaToken: `EAAB${P}metatoken`,
  salesWebhookSecret: `${P}-venda-url`,
  kiwifyWebhookToken: `${P}-kiwify`,
  hotmartHottok: `${P}-hottok`,
  eduzzWebhookKey: `${P}-eduzz`,
  capiToken: `EAAC${P}capitoken`,
  gatewayToken: `${P}-gateway-token`,
  smtpPass: `${P}-smtp-pass`,
  vapidPrivate: `${P}-vapid-privada`,
};
const TOKEN_META = /EAA[A-Za-z0-9]{10,}/;

const S = {
  org: `${P}-org`,
  cli: `${P}-cli`,
  admin: `${P}-admin`,
  owner: `${P}-owner`,
  pixel: `${P}-pixel`,
  pixelKey: `${P}-pk`,
};

/** Valor de cada parâmetro de rota que o teste sabe montar. */
const PARAMS: Record<string, string> = {
  clientId: S.cli,
  orgId: S.org,
  id: S.cli,
  mes: "2026-12",
  pixel_key: S.pixelKey,
  instanceKey: "chip-semtoken", // 1.24: GET qr-risk (chip inexistente; o que importa é a resposta sem token)
};

/** Rotas GET que o teste não chama, com o motivo. Rota nova sem parâmetro conhecido falha até entrar aqui. */
const PULADAS: Record<string, string> = {
  "/api/public/reports/:token": "precisa do token cru de um link de relatório (só o hash fica no banco)",
  "/api/public/reports/:token/thumb/:key": "precisa do token cru de um link de relatório",
  "/api/reports/:clientId/thumb/:key": "chave de miniatura vem do relatório gerado na Meta",
  "/api/ai/qualification/batches/:loteId": "precisa de lote de qualificação semeado (uuid); coberto em aiQualification.routes.db.test.ts",
  "/api/launches/:id/groups/:groupId/participants": "precisa de grupo de lançamento semeado",
  "/api/launches/:id/webhooks/:webhookId/deliveries": "precisa de webhook de lançamento semeado",
  "/api/admin/lead-notify/clients/:id/forms/:formId/questions": "formulário vem da Meta (rede)",
  "/api/traffic/:clientId/criativos/:key": "chave de criativo vem da Meta",
  "/api/traffic/:clientId/midia/:key/thumb": "chave de mídia vem da Meta",
  "/api/traffic/:clientId/midia/:key/video": "chave de mídia vem da Meta",
  "/l/:slug": "página pública de lançamento, precisa de lançamento semeado",
  "/r/:token/:ref": "IG.7b/2: redirecionamento do link rastreado; precisa do token de um link gravado na publicação e responde só 302/404 em texto",
};

/** Fallback do SPA (só existe com frontend/dist): serve index.html; chamado por um caminho qualquer. */
const SPA_FALLBACK = "*";
const URL_SPA = "/qualquer-coisa";

/** Hosts que o app tenta alcançar durante a varredura (o fetch recusa antes de sair). Host novo falha. */
const REDE_ESPERADA: Record<string, string> = {};

/**
 * Segredo que a rota mostra de propósito (rota -> segredo -> motivo). Só para usuário de acesso total.
 * Qualquer outro achado nessa rota continua falhando.
 */
const DE_PROPOSITO: Record<string, Record<string, string>> = {
  "/api/crm/webhooks": {
    salesWebhookSecret: "a URL do webhook de venda leva o segredo; o painel mostra para colar na Kiwify/Hotmart/Eduzz (leitura auditada em webhook.secret.read)",
  },
};

type Rota = { caminho: string; metodos: string[] };
type Achado = { rota: string; url: string; quem: string; onde: string; oque: string };

/** Prefixo de montagem de um app.use("/x", router) no Express 4 (só caminho literal). */
function prefixoDe(layer: { regexp?: RegExp }): string | null {
  const re = layer.regexp;
  if (!re || (re as { fast_slash?: boolean }).fast_slash) return "";
  const m = /^\^(.*?)\\\/\?\(\?=\\\/\|\$\)$/.exec(re.source);
  if (!m) return null;
  return m[1].replace(/\\\//g, "/");
}

/** Lista as rotas da pilha do Express, entrando nos routers aninhados. */
function listarRotas(app: express.Express): { rotas: Rota[]; ilegiveis: string[] } {
  const rotas: Rota[] = [];
  const ilegiveis: string[] = [];
  const andar = (stack: any[], prefixo: string) => {
    for (const layer of stack) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        const metodos = Object.keys(layer.route.methods ?? {}).filter((k) => layer.route.methods[k]);
        for (const p of paths) {
          if (typeof p === "string") rotas.push({ caminho: prefixo + p, metodos });
          else ilegiveis.push(`${prefixo}${String(p)}`);
        }
      } else if (layer.handle?.stack) {
        const pre = prefixoDe(layer);
        if (pre === null) ilegiveis.push(`router em ${String(layer.regexp)}`);
        else andar(layer.handle.stack, prefixo + pre);
      }
    }
  };
  andar((app as any)._router.stack, "");
  return { rotas, ilegiveis };
}

/** Troca os parâmetros conhecidos; opcional sem valor some. null = não dá para montar. */
function montarCaminho(caminho: string): string | null {
  let falta = false;
  const url = caminho.replace(/\/:([A-Za-z_]+)(\?)?/g, (_m, nome: string, opcional?: string) => {
    if (PARAMS[nome] !== undefined) return `/${encodeURIComponent(PARAMS[nome])}`;
    if (opcional) return "";
    falta = true;
    return "";
  });
  if (falta || url.includes("*") || url.includes("(")) return null;
  return url || "/";
}

/** GET pelo http do Node (o fetch global está trocado). */
function chamar(base: string, url: string, headers: Record<string, string>): Promise<{ status: number; headers: http.IncomingHttpHeaders; corpo: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + url, { method: "GET", headers }, (res) => {
      const partes: Buffer[] = [];
      res.on("data", (c: Buffer) => partes.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, corpo: Buffer.concat(partes).toString("utf8") }));
      res.on("error", reject);
    });
    req.setTimeout(20_000, () => req.destroy(new Error(`tempo esgotado em ${url}`)));
    req.on("error", reject);
    req.end();
  });
}

/** Procura marca semeada ou token no formato da Meta no corpo e nos cabeçalhos. */
function procurarVazamento(resp: { headers: http.IncomingHttpHeaders; corpo: string }, marcas: Record<string, string>): { onde: string; oque: string } | null {
  const partes: Array<[string, string]> = [["corpo", resp.corpo]];
  for (const [k, v] of Object.entries(resp.headers)) partes.push([`cabeçalho ${k}`, Array.isArray(v) ? v.join(", ") : String(v ?? "")]);
  for (const [onde, texto] of partes) {
    const nome = Object.keys(marcas).find((k) => texto.includes(marcas[k]));
    if (nome) return { onde, oque: `segredo semeado ${nome}` };
    // ETag é hash do corpo (já conferido) e pode ter "EAA" por acaso
    if (onde !== "cabeçalho etag" && TOKEN_META.test(texto)) return { onde, oque: "texto no formato de token da Meta (EAA...)" };
  }
  return null;
}

/** Chama cada GET montável como cada usuário, sem e com ?clientId. */
async function varrer(base: string, rotas: Rota[], tokens: Record<string, string>): Promise<{ achados: Achado[]; puladas: string[]; chamadas: number; usados: Set<string>; status: Record<number, number> }> {
  const achados: Achado[] = [];
  const usados = new Set<string>();
  const status: Record<number, number> = {};
  const puladas: string[] = [];
  let chamadas = 0;
  const vistos = new Set<string>();
  for (const r of rotas) {
    if (!r.metodos.includes("get") || vistos.has(r.caminho)) continue;
    vistos.add(r.caminho);
    const url = r.caminho === SPA_FALLBACK ? URL_SPA : montarCaminho(r.caminho);
    if (url === null) {
      puladas.push(r.caminho);
      continue;
    }
    const sep = url.includes("?") ? "&" : "?";
    for (const [quem, token] of Object.entries(tokens)) {
      for (const [u, extra] of [[url, {}], [`${url}${sep}clientId=${encodeURIComponent(S.cli)}`, { "X-Client-Id": S.cli }]] as const) {
        const resp = await chamar(base, u, { Authorization: `Bearer ${token}`, ...extra });
        chamadas++;
        status[resp.status] = (status[resp.status] ?? 0) + 1;
        const permitidos = DE_PROPOSITO[r.caminho] ?? {};
        const marcas = Object.fromEntries(Object.entries(SEG).filter(([k]) => !(k in permitidos)));
        const v = procurarVazamento(resp, marcas);
        if (v) achados.push({ rota: r.caminho, url: u, quem, ...v });
        for (const k of Object.keys(permitidos)) if (resp.corpo.includes(SEG[k as keyof typeof SEG])) usados.add(`${r.caminho} ${k}`);
      }
    }
  }
  return { achados, puladas, chamadas, usados, status };
}

describe("nenhuma resposta GET leva token ou segredo", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  let prisma: typeof import("../services/prisma.js").prisma;
  let server: http.Server;
  let base = "";
  const tokens: Record<string, string> = {};
  const foraDaRede: string[] = [];
  const fetchOriginal = globalThis.fetch;
  /** push.vapid de _system que já existia antes do teste (a rota de push cria se faltar). */
  let vapidAntes: LinhaSistema[] = [];

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    // Toda saída por fetch é recusada; a mensagem não traz a URL (ela pode ter o token)
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input instanceof Request ? input.url : input);
      try {
        foraDaRede.push(new URL(url).host);
      } catch {
        foraDaRede.push("?");
      }
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    ({ prisma } = await import("../services/prisma.js"));
    const { buildApp } = await import("../app.js");
    const { env } = await import("../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;

    vapidAntes = (await guardarSistema(prisma)).filter((l) => l.key === "push.vapid");
    const agora = new Date();
    await prisma.organization.create({ data: { id: S.org, name: `${P} org`, slug: S.org } });
    await prisma.client.create({
      data: {
        id: S.cli, organizationId: S.org, name: `${P} cliente`, slug: S.cli, createdAt: agora, updatedAt: agora,
        metaToken: SEG.metaToken, metaTokenValid: true,
        salesWebhookSecret: SEG.salesWebhookSecret, kiwifyWebhookToken: SEG.kiwifyWebhookToken,
        hotmartHottok: SEG.hotmartHottok, eduzzWebhookKey: SEG.eduzzWebhookKey,
        pixelKey: S.pixelKey, pixelId: "123456789012345",
      },
    });
    await prisma.clientPixel.create({ data: { id: S.pixel, clientId: S.cli, pixelId: "123456789012345", pixelKey: S.pixelKey, capiToken: SEG.capiToken } });
    await prisma.appSetting.createMany({
      data: [
        { organizationId: S.org, key: "whatsapp.gateway", value: { provider: "evogo", url: "http://127.0.0.1:9", instanceKey: `${P}-chip`, token: SEG.gatewayToken } },
        { organizationId: S.org, key: "leadNotify.smtp", value: { host: "127.0.0.1", port: 9, user: `${P}-smtp`, pass: SEG.smtpPass, from: `${P}@teste.invalid` } },
        { organizationId: S.org, key: "push.vapid", value: { publicKey: `${P}-vapid-publica`, privateKey: SEG.vapidPrivate } },
      ],
    });
    for (const [id, role] of [[S.admin, "ADMIN"], [S.owner, "OWNER"]] as const) {
      await prisma.user.create({ data: { id, email: `${id}@teste.invalid`, name: id, passwordHash: "x" } });
      await prisma.organizationMember.create({ data: { organizationId: S.org, userId: id, role } });
      tokens[role] = jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
    }

    server = http.createServer(buildApp());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    }
    globalThis.fetch = fetchOriginal;
    if (!prisma) return;
    await prisma.appSetting.deleteMany({ where: { organizationId: S.org } });
    // A rota de push gera _system/push.vapid. Se já existia, volta igual (valor e updated_at); senão, apaga o que o teste criou.
    await prisma.$executeRawUnsafe(`DELETE FROM app_settings WHERE organization_id = '_system' AND key = 'push.vapid'`);
    for (const r of vapidAntes) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES ('_system', $1, $2::jsonb, $3)`,
        r.key, JSON.stringify(r.value), r.updated_at,
      );
    }
    await prisma.user.deleteMany({ where: { id: { in: [S.admin, S.owner] } } });
    await prisma.client.deleteMany({ where: { id: S.cli } });
    await prisma.organization.deleteMany({ where: { id: S.org } });
    await prisma.$disconnect();
  });

  test("o segredo semeado está no banco e o ADMIN entra", async () => {
    const c = await prisma.client.findUnique({ where: { id: S.cli }, select: { metaToken: true, salesWebhookSecret: true } });
    assert.equal(c?.metaToken, SEG.metaToken);
    assert.equal(c?.salesWebhookSecret, SEG.salesWebhookSecret);
    const r = await chamar(base, `/api/clients/${S.cli}`, { Authorization: `Bearer ${tokens.ADMIN}` });
    assert.equal(r.status, 200, r.corpo.slice(0, 200));
    assert.match(r.corpo, /"hasMetaToken":true/);
  });

  test("nenhum GET devolve marca semeada nem token EAA", async () => {
    const { buildApp } = await import("../app.js");
    const { rotas, ilegiveis } = listarRotas(buildApp());
    assert.deepEqual(ilegiveis, [], "rota ou router que o teste não sabe ler");
    assert.ok(rotas.filter((r) => r.metodos.includes("get")).length > 50, "pilha de rotas veio quase vazia");

    const { achados, puladas, chamadas, usados, status } = await varrer(base, rotas, tokens);
    console.log(`varredura: ${chamadas} chamadas, status ${JSON.stringify(status)}`);
    if (foraDaRede.length) console.log(`fetch recusado ${foraDaRede.length}x: ${[...new Set(foraDaRede)].join(", ")}`);
    assert.deepEqual(achados, [], "resposta com segredo");
    // Exceção que não aparece mais sai da lista
    const esperadas = Object.entries(DE_PROPOSITO).flatMap(([r, m]) => Object.keys(m).map((k) => `${r} ${k}`));
    assert.deepEqual([...usados].sort(), esperadas.sort(), "atualizar DE_PROPOSITO");
    // PULADAS tem que bater com o que não deu para montar: rota nova pede motivo, rota que sumiu sai da lista
    assert.deepEqual(puladas.slice().sort(), Object.keys(PULADAS).sort(), "atualizar PULADAS (com motivo)");
    assert.ok(chamadas > 100, `só ${chamadas} chamadas`);
  });

  test("a varredura acusa rota que devolve o metaToken", async () => {
    // Rota de mentira na mesma varredura: tem que ser pega
    const app = express();
    app.get("/api/mentira/:clientId", async (req, res) => {
      const c = await prisma.client.findUnique({ where: { id: String(req.params.clientId) } });
      res.json({ client: c });
    });
    app.get("/api/mentira-cabecalho/:id", async (_req, res) => {
      res.setHeader("X-Debug", "EAAGabcdefghijkl");
      res.json({ ok: true });
    });
    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const b = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      const { achados } = await varrer(b, listarRotas(app).rotas, { ADMIN: tokens.ADMIN });
      const rotasAchadas = new Set(achados.map((a) => a.rota));
      assert.ok(rotasAchadas.has("/api/mentira/:clientId"), JSON.stringify(achados));
      assert.ok(rotasAchadas.has("/api/mentira-cabecalho/:id"), JSON.stringify(achados));
      // O relatório não repete o segredo
      assert.ok(!JSON.stringify(achados).includes(SEG.metaToken));
    } finally {
      await new Promise<void>((r) => {
        srv.close(() => r());
        srv.closeAllConnections();
      });
    }
  });

  test("o app só tenta alcançar os hosts esperados", () => {
    // Roda depois da varredura; tentativa já foi recusada, aqui só host conhecido passa
    const hosts = [...new Set(foraDaRede)].sort();
    assert.deepEqual(hosts, Object.keys(REDE_ESPERADA).sort(), "host novo: atualizar REDE_ESPERADA (com motivo)");
  });

  test("o fallback do SPA é chamado quando existe", async () => {
    const { buildApp } = await import("../app.js");
    const temSpa = listarRotas(buildApp()).rotas.some((r) => r.caminho === SPA_FALLBACK);
    const r = await chamar(base, URL_SPA, { Authorization: `Bearer ${tokens.ADMIN}` });
    if (temSpa) assert.match(r.headers["content-type"] ?? "", /text\/html/);
    assert.equal(procurarVazamento(r, SEG), null);
  });
});
