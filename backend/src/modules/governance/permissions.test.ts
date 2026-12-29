/**
 * GT.1 (GOV-08): a matriz papel × ação está completa e bate com o comportamento de hoje. Sem banco.
 *   cd backend && node --import tsx --test src/modules/governance/permissions.test.ts
 *
 * Tudo é executado na pilha real (permissions.harness.ts: buildApp, banco falso, todas as chaves ligadas). Todos os
 * papéis (irrestritos inclusive) usam lista de permissões medida:
 *   - cada rota de cada concessão passa; "carteira" é recusada no outro cliente; "global"/"organizacao" passam no
 *     outro cliente (e, para restritos, para quem só tem vínculo com outro cliente); campos/valores negados recusam;
 *   - falha fechada: toda rota registrada que um papel alcança (pedido sintético nas formas "recurso" e "cliente",
 *     e nas variantes de caixa e de consulta repetida) tem concessão para ele; e, para toda rota sem concessão, o SELETOR também dá "nenhum". Rota em que nenhum papel
 *     passa fica em INCONCLUSIVOS (lista exata, com motivo), nunca conta como recusa provada;
 *   - identidade da rota: o seletor resolve id concreto e consulta para a mesma rota do inventário (igual à pilha real);
 *   - "proprio": a prova usa o dado de OUTRO usuário (banco falso que avalia o where) e exige que ele fique de fora.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import type { Request } from "express";
import ts from "typescript";
import { UserRole } from "@prisma/client";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
// pedaços de envio de mídia gravados pelo handler (PUT .../chunks/:index) vão para uma pasta temporária
process.env.STORAGE_LOCAL_PATH = mkdtempSync(join(tmpdir(), "gt1-matriz-"));
/** Todas as chaves *_ENABLED do backend ligadas: a matriz mede o comportamento com as funcionalidades no ar. */
const CHAVES = [
  "AI_BUDGET_ENABLED", "AI_CLIENT_ENABLED", "AI_COMMENT_REPLY_ENABLED", "AI_CONTEXT_ENABLED",
  "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_KNOWLEDGE_ENABLED", "AI_LEAD_QUALIFY_ENABLED", "AI_LEAD_QUALIFY_UI_ENABLED", "AI_SEND_RESOLVE_ENABLED",
  "AI_SUGGESTIONS_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED", "AI_WHATSAPP_SUGGEST_ENABLED",
  "AUTOMATIONS_SENDS_UI_ENABLED", "AUTOMATIONS_SIMULATOR_ENABLED", "AUTOMATIONS_UI_ENABLED",
  "AUTOMATIONS_WHATSAPP_ENABLED", "AUTOMATION_CONDITIONS_V2_ENABLED", "AUTOMATION_DAILY_CAPS_ENABLED",
  "AUTOMATION_STOPS_ENABLED", "AUTOMATION_WHATSAPP_HISTORY_ENABLED", "AUTOMATION_WHATSAPP_TEMPLATES_ENABLED",
  "CHAT_CURSOR_ENABLED", "CONVERSATION_ASSIGN_ENABLED", "CONVERSATION_SEND_LOCK_ENABLED",
  "CONVERSATION_SITUATION_ENABLED", "COST_RATES_CHECK_ENABLED", "DIRECT_SEND_BRAKE_ENABLED",
  "GUARDA_AUTOMATICA_ENABLED", "HUB_BASELINE_ENABLED", "HUB_REGISTRY_ENABLED", "IG_CONNECTION_DIAGNOSTIC_ENABLED", "IG_CONNECTION_PAUSE_ENABLED",
  "IG_DEAUTHORIZE_ENABLED", "IG_DM_INBOX_ENABLED", "IG_DM_POLL_ENABLED", "IG_DM_SEND_ENABLED", "IG_FLOW_STEPS_V1B_ENABLED", "IG_FLOW_STEPS_V1_ENABLED", "IG_ICE_BREAKERS_ENABLED",
  "IG_MESSAGING_TRIGGERS_ENABLED", "IG_PUBLIC_REPLY_ENABLED", "IG_SEND_LIMITS_ENABLED",
  "INBOUND_MEDIA_QUEUE_ENABLED", "INBOX_PRESENCE_ENABLED", "INBOX_SSE_ENABLED", "INBOX_WINDOW_TEMPLATE_ENABLED",
  "LEAD_NOTIFY_EXPIRED_ALERT_ENABLED", "LEAD_NOTIFY_HOURS_ENABLED", "LEAD_NOTIFY_MASTER_ENABLED",
  "LEAD_NOTIFY_OUTBOX_ENABLED", "OPS_ALERT_LEVELS_ENABLED", "PROVIDER_ERROR_CLASSES_ENABLED",
  "PUBLIC_INGEST_ENABLED", "PUSH_MENSAGEM_RECEBIDA_ENABLED", "REPORT_IG_BLOCK_ENABLED", "SEND_SWITCHES_ENABLED",
  "USAGE_COUNT_ENABLED", "WHATSAPP_CHAT_IDENTITY_ENABLED", "WHATSAPP_CHIP_CAP_RULES_ENABLED",
  "WHATSAPP_CLOUD_WEBHOOK_ENABLED", "WHATSAPP_CONNECTION_START_ENABLED", "WHATSAPP_EVOGO_QUARANTINE_ENABLED",
  "WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED", "WHATSAPP_EVOGO_WEBHOOK_ENABLED", "WHATSAPP_EVOLUTION_WEBHOOK_ENABLED",
  "WHATSAPP_FILTER_GROUPS_ENABLED", "WHATSAPP_GATEWAY_BY_CHIP_ENABLED", "WHATSAPP_INBOUND_CYCLE_ENABLED",
  "WHATSAPP_INBOUND_RETENTION_ENABLED", "WHATSAPP_MARKETING_PROOF_ENABLED", "WHATSAPP_MASTER_CAP_ENABLED",
  "WHATSAPP_MASTER_QUALITY_ENABLED", "WHATSAPP_MASTER_REPLIES_ENABLED", "WHATSAPP_OFFICIAL_WINDOW_ENABLED",
  "WHATSAPP_OPTOUT_DIRECT_ENABLED", "WHATSAPP_OUTBOX_PARALLEL_ENABLED", "WHATSAPP_OUTBOX_PRIORITY_ENABLED",
  "WHATSAPP_PRICING_METER_ENABLED", "WHATSAPP_QR_RISK_GATE_ENABLED", "WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED",
  "WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_SUPPRESSION_REVOKE_ENABLED", "WHATSAPP_TEMPLATES_ENABLED",
  "WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED", "WHATSAPP_WEBHOOK_LIMITS_ENABLED",
];
for (const k of CHAVES) process.env[k] = "1";

const H = await import("./permissions.harness.js");
const M = await import("./permissions.js");
const { ACOES, PAPEIS, RESTRITOS, ESCOPOS, MATRIZ, PERFIL, DIVERGENCIAS, AREAS_DA_AGENCIA, SEM_RECURSO, INVENTARIO, INCONCLUSIVOS, CAIXA_EXATA } = M;
const { regra, escopoDoPedido, casaRota, rotaDoPedido, acaoDaRota } = M;
type Papel = (typeof PAPEIS)[number];
type Acao = (typeof ACOES)[number];
type Pedido = import("./permissions.js").Pedido;
type Concessao = import("./permissions.js").Concessao;
const { isUnrestrictedRole } = await import("../../middlewares/access.js");
const { toGrowthRole, isPublicRoute } = await import("../../middlewares/auth.js");
const { orgScope } = await import("../../middlewares/orgScope.js");
const { createClientResourceGuard } = await import("../../middlewares/clientResourceGuard.js");
const { podeEditar } = await import("../traffic/traffic.routes.js");
const { pedir, usuario, txt, sintetico, rotaExiste, rotaRegistrada, ROTAS, dono, FORMAS } = H;

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ehRestrito = (p: string) => (RESTRITOS as readonly string[]).includes(p);
const esperado = (escopo: string) => (escopo === "nenhum" ? "recusa" : "passa");
const P = (method: Pedido["method"], path: string, body?: Record<string, unknown>): Pedido => ({ method, path, ...(body ? { body } : {}) });
const semCliente = (p: Pedido): Pedido => ({ method: p.method, path: p.path.split("?")[0]! });
/** Sem consulta e sem `clientId` no corpo (o resto do corpo fica: rotas que validam o corpo). */
const semClienteNoCorpo = (p: Pedido): Pedido => {
  const { clientId: _c, ...body } = p.body ?? {};
  return { ...p, path: p.path.split("?")[0]!, ...(p.body ? { body } : {}) };
};
/** O pedido como chega de verdade: marcadores trocados por ids reais do cliente `lado`. */
const concreto = (p: Pedido, lado: "A" | "B" | "X" | "Z" = "A"): Pedido => ({
  ...(p.alvo ? { alvo: p.alvo } : {}),
  ...(p.recurso ? { recurso: p.recurso } : {}),
  method: p.method,
  path: H.preencher(p.path, lado),
  ...(p.body ? { body: JSON.parse(H.preencher(JSON.stringify(p.body), lado)) as Record<string, unknown> } : {}),
});
/** O mesmo pedido com consulta extra (o escopo não pode depender dela). */
const comConsulta = (p: Pedido): Pedido => ({ ...p, path: `${p.path}${p.path.includes("?") ? "&" : "?"}pagina=2&ordem=nome` });
/** Variante de caixa: o último segmento fixo (com letra) em MAIÚSCULAS; undefined se não houver. */
function emCaixaAlta(p: Pedido): Pedido | undefined {
  const [cam, q] = [p.path.split("?")[0]!, p.path.split("?").slice(1).join("?")];
  const segs = cam.split("/");
  for (let i = segs.length - 1; i > 1; i--) {
    if (/^[a-z][a-z0-9.-]*$/.test(segs[i]!) && !/^\{/.test(segs[i]!)) {
      segs[i] = segs[i]!.toUpperCase();
      return { ...p, path: segs.join("/") + (q ? `?${q}` : "") };
    }
  }
  return undefined;
}
/** Variante de consulta repetida: cada chave mais uma vez, com o mesmo valor (o express entrega array). */
function consultaRepetida(p: Pedido): Pedido | undefined {
  const [cam, q] = [p.path.split("?")[0]!, p.path.split("?").slice(1).join("?")];
  return q ? { ...p, path: `${cam}?${q}&${q}` } : undefined;
}
/** Recusa de uma negação: o mesmo pedido sem o valor negado passa; com ele, 4xx de validação/papel. */
const negou = (s: { resultado: string; status: number }) => s.resultado === "recusa" || s.status === 400 || s.status === 403;
/** Pedido sintético de uma rota do inventário (ALL vira POST). */
const sinteticoDe = (chave: string, forma: (typeof FORMAS)[number]): Pedido =>
  sintetico(chave.startsWith("ALL ") ? `POST ${chave.slice(4)}` : chave, forma);

before(H.iniciar);
after(H.parar);

/** Atributos de recurso que satisfazem a condição (o recurso-base do banco falso: visível ao cliente, da sessão, status vivo). */
const satisfaz = (c: Concessao): Pedido["recurso"] | undefined =>
  c.condicao ? { visibilidade: c.condicao.visibilidade, dono: c.condicao.dono, status: c.condicao.status?.[0] } : undefined;
/** Escopo de alcance da concessão (o `base` de uma condicional). */
const alcance = (c: Concessao) => c.base ?? c.escopo;
/** Concessões achatadas: (papel, ação, concessão, rota, pedido). O pedido leva os atributos de recurso da condição. */
function concedidas() {
  const out: Array<{ papel: Papel; acao: Acao; c: Concessao; rota: string; pedido: Pedido }> = [];
  for (const acao of ACOES) for (const papel of PAPEIS) {
    for (const c of regra(acao, papel).concessoes) for (const rota of c.rotas) {
      const recurso = satisfaz(c);
      out.push({ papel, acao, c, rota, pedido: { ...(c.prova ?? sintetico(rota, c.forma ?? "recurso")), ...(recurso ? { recurso } : {}) } });
    }
  }
  return out;
}
/** Atributos que satisfazem a concessão do papel para a rota, se houver (para chamar o seletor com o recurso-base). */
function recursoBase(papel: Papel, rota: string): Pedido["recurso"] | undefined {
  for (const acao of ACOES) for (const c of regra(acao, papel).concessoes) if (c.rotas.includes(rota)) return satisfaz(c);
  return undefined;
}

// ---------------------------------------------------------------------------
// Estrutura
// ---------------------------------------------------------------------------

test("PAPEIS é exatamente o enum UserRole (papel novo pede decisão na matriz)", () => {
  assert.deepEqual([...PAPEIS].sort(), Object.values(UserRole).sort());
});

test("toda célula existe, com regra-base 'nenhum' e só concessões; escopo coerente com o papel; ação = acaoDaRota", () => {
  assert.deepEqual(Object.keys(MATRIZ).sort(), [...ACOES].sort());
  for (const acao of ACOES) {
    assert.deepEqual(Object.keys(MATRIZ[acao]).sort(), [...PAPEIS].sort(), `ação ${acao}: papéis`);
    for (const papel of PAPEIS) {
      const r = regra(acao, papel);
      assert.equal(r.escopo, "nenhum", `${acao}/${papel}: regra-base ${r.escopo}`);
      assert.ok(r.fontes.length > 0, `${acao}/${papel}: sem fonte`);
      for (const c of r.concessoes) {
        const validos = ehRestrito(papel) ? ["carteira", "organizacao", "proprio"] : papel === "SUPER_ADMIN" ? ["global", "organizacao", "proprio"] : ["organizacao", "proprio"];
        assert.ok(validos.includes(alcance(c)), `${acao}/${papel}/${c.familia}: escopo ${c.escopo}/${String(c.base)}`);
        // condicional: com base e condição; base e condição só em condicional
        const cond = c.escopo === "condicional";
        assert.equal(cond, c.base !== undefined, `${acao}/${papel}/${c.familia}: base sem condicional (ou o contrário)`);
        assert.equal(cond, c.condicao !== undefined && Object.keys(c.condicao).length > 0, `${acao}/${papel}/${c.familia}: condição sem condicional (ou o contrário)`);
        assert.ok(c.rotas.length > 0, `${acao}/${papel}/${c.familia}: sem rotas`);
        for (const rota of c.rotas) assert.equal(acaoDaRota(rota), acao, `${papel} ${rota}: concedida em ${acao}, a rota é ${acaoDaRota(rota)}`);
      }
    }
  }
  assert.ok((ESCOPOS as readonly string[]).includes("nenhum"));
});

test("'proprio' vem da rota: a mesma rota é 'proprio' para todo papel que a tem", () => {
  const porRota = new Map<string, Set<string>>();
  for (const x of concedidas()) {
    if (!porRota.has(x.rota)) porRota.set(x.rota, new Set());
    porRota.get(x.rota)!.add(alcance(x.c) === "proprio" ? "proprio" : "outro");
  }
  // única exceção medida: mensagens push, que o handler filtra por criador só para papel restrito (GESTOR)
  const misturadas = [...porRota].filter(([, e]) => e.size > 1).map(([r]) => r).sort();
  assert.deepEqual(misturadas, ["GET /api/push/campaigns", "POST /api/push/campaigns/:id/cancel"]);
});

test("toda rota de concessão está registrada no express, aparece uma vez por papel e não é SEM_RECURSO", () => {
  const erros: string[] = [];
  const vistas = new Map<string, string>();
  for (const { papel, acao, rota } of concedidas()) {
    if (!rotaRegistrada(rota)) erros.push(`${papel}/${acao}: ${rota} não está registrada`);
    if (Object.hasOwn(SEM_RECURSO, rota)) erros.push(`${papel}/${acao}: ${rota} está em SEM_RECURSO`);
    const k = `${papel} ${rota}`;
    if (vistas.has(k)) erros.push(`${papel}: ${rota} em ${vistas.get(k)} e em ${acao}`);
    vistas.set(k, acao);
  }
  for (const k of Object.keys(SEM_RECURSO)) if (!rotaRegistrada(k)) erros.push(`SEM_RECURSO: ${k} não está registrada`);
  assert.deepEqual(erros, []);
});

test("INVENTARIO e CAIXA_EXATA são exatamente a pilha real; INCONCLUSIVOS e SEM_RECURSO não têm concessão", () => {
  const pilha = ROTAS.map((r) => `${r.method} ${r.path}`);
  assert.deepEqual([...INVENTARIO].sort(), [...new Set(pilha)].sort());
  assert.deepEqual([...CAIXA_EXATA].sort(), ROTAS.filter((r) => r.caixa === "exata").map((r) => `${r.method} ${r.path}`).sort());
  assert.equal(new Set(INVENTARIO).size, INVENTARIO.length, "rota repetida no inventário");
  const concedidasT = new Set(concedidas().map((x) => x.rota));
  for (const k of Object.keys(SEM_RECURSO)) {
    assert.ok(INVENTARIO.includes(k), `${k}: fora do inventário`);
    assert.ok(!concedidasT.has(k), `${k}: tem concessão`);
  }
  // inconclusiva para um papel = sem concessão para ele
  const porPapel = new Set(concedidas().map((x) => `${x.papel} ${x.rota}`));
  for (const [k, { papeis, motivo }] of Object.entries(INCONCLUSIVOS)) {
    assert.ok(INVENTARIO.includes(k), `${k}: fora do inventário`);
    assert.ok(motivo.length > 10 && papeis.length > 0, `${k}: sem motivo/papéis`);
    for (const papel of papeis) assert.ok(!porPapel.has(`${papel} ${k}`), `${k}: inconclusiva para ${papel}, mas tem concessão`);
  }
  for (const k of Object.keys(INCONCLUSIVOS)) assert.ok(!Object.hasOwn(SEM_RECURSO, k), `${k}: inconclusivo e SEM_RECURSO`);
});

test("R3-1/R3-2 identidade: toda rota do inventário, com id concreto e com consulta, resolve para ela mesma", () => {
  const erros: string[] = [];
  for (const chave of INVENTARIO) {
    for (const forma of FORMAS) for (const lado of ["A", "B"] as const) {
      const p = concreto(sinteticoDe(chave, forma), lado);
      const pedidos = [{ ...p, method: (chave.startsWith("ALL ") ? "POST" : p.method) as Pedido["method"] }];
      pedidos.push(comConsulta(pedidos[0]!), semCliente(pedidos[0]!));
      for (const q of pedidos) {
        const r = rotaDoPedido(q);
        if (r !== chave) erros.push(`${txt(q)}: resolveu ${r ?? "nada"}, esperado ${chave}`);
      }
    }
  }
  // caixa: rota de router sem caseSensitive casa em maiúsculas; rota de caixa exata, não
  const exatas = new Set(CAIXA_EXATA);
  for (const chave of INVENTARIO) {
    const alta = emCaixaAlta(concreto(sinteticoDe(chave, "recurso")));
    if (!alta || chave.startsWith("ALL ")) continue;
    const r = rotaDoPedido(alta);
    if (exatas.has(chave) ? r === chave : r !== chave) erros.push(`${txt(alta)}: resolveu ${r ?? "nada"} (${chave}, caixa ${exatas.has(chave) ? "exata" : "livre"})`);
  }
  assert.deepEqual(erros, []);
  assert.equal(rotaDoPedido(P("GET", "/API/auth/me")), undefined, "prefixo /API não chega aos routers");
  assert.equal(rotaDoPedido(P("GET", "/api/rota-que-nao-existe-gt1")), undefined);
  for (const papel of PAPEIS) assert.equal(escopoDoPedido("ler", papel, P("GET", "/api/rota-que-nao-existe-gt1")), "nenhum", papel);
});

/** Nomes declarados (função, variável, classe, import) no arquivo, lidos pela AST: comentário não conta. */
function declarados(codigo: string): Set<string> {
  const sf = ts.createSourceFile("x.ts", codigo, ts.ScriptTarget.Latest, true);
  const nomes = new Set<string>();
  const visitar = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) nomes.add(n.name.text);
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) nomes.add(n.name.text);
    else if (ts.isImportSpecifier(n)) nomes.add(n.name.text);
    ts.forEachChild(n, visitar);
  };
  visitar(sf);
  return nomes;
}

test("a leitura de fontes ignora comentário (contraexemplo F7)", () => {
  const nomes = declarados("// function fantasma() {}\n/* const outro = 1 */\nexport function real() {}\nimport { importado } from './x.js';");
  assert.ok(nomes.has("real") && nomes.has("importado"));
  assert.ok(!nomes.has("fantasma") && !nomes.has("outro"));
});

test("toda fonte é um símbolo declarado ou importado no arquivo (AST, não texto)", () => {
  const fontes = new Set<string>();
  for (const acao of ACOES) for (const papel of PAPEIS) {
    const r = regra(acao, papel);
    r.fontes.forEach((f) => fontes.add(f));
    r.concessoes.forEach((c) => fontes.add(c.fonte));
  }
  DIVERGENCIAS.forEach((d) => fontes.add(d.fonte));
  const cache = new Map<string, Set<string>>();
  const erros: string[] = [];
  for (const f of fontes) {
    const [arq, simbolo] = f.split("#");
    const abs = resolve(SRC, arq ?? "");
    if (!arq || !simbolo || !/^[A-Za-z_$][\w$]*$/.test(simbolo)) { erros.push(`${f}: formato "arquivo#símbolo"`); continue; }
    if (!existsSync(abs)) { erros.push(`${f}: arquivo não existe`); continue; }
    if (!cache.has(abs)) cache.set(abs, declarados(readFileSync(abs, "utf8")));
    if (!cache.get(abs)!.has(simbolo)) erros.push(`${f}: símbolo não declarado nem importado no arquivo`);
  }
  assert.deepEqual(erros, []);
});

// ---------------------------------------------------------------------------
// Comportamento: lista de permissões de todos os papéis
// ---------------------------------------------------------------------------

test("concessões: toda rota passa; carteira recusa o cliente B; global/organização alcançam o B; negações recusam", async () => {
  const erros: string[] = [];
  for (const { papel, acao, c, rota, pedido } of concedidas()) {
    const a = await pedir(usuario(papel), pedido, "A");
    if (a.resultado !== "passa") erros.push(`${papel}/${acao} ${rota}: concedida, mas deu ${a.status}${a.code ? " " + a.code : ""}`);
    if (alcance(c) === "carteira") {
      const b = await pedir(usuario(papel), pedido, "B");
      if (b.resultado !== "recusa") erros.push(`${papel}/${acao} ${rota}: carteira, mas passou no cliente B (${b.status})`);
    } else if (ehRestrito(papel)) {
      const outro = await pedir(usuario(papel, "cli-B"), c.prova ?? semClienteNoCorpo(pedido), "A");
      if (outro.resultado !== "passa") erros.push(`${papel}/${acao} ${rota}: ${alcance(c)}, mas recusou quem só tem vínculo com outro cliente (${outro.status})`);
    } else {
      const b = await pedir(usuario(papel), pedido, "B");
      if (b.resultado !== "passa") erros.push(`${papel}/${acao} ${rota}: ${alcance(c)}, mas recusou o cliente B (${b.status})`);
    }
    // organização: só "global" alcança o cliente/recurso de OUTRA organização (2xx em X, recusa em Z, que não existe)
    const x = await pedir(usuario(papel), pedido, "X");
    const z = await pedir(usuario(papel), pedido, "Z");
    const cruzou = x.status >= 200 && x.status < 300 && [400, 403, 404].includes(z.status);
    if (alcance(c) === "global" && !cruzou) erros.push(`${papel}/${acao} ${rota}: global sem prova de outra organização (X ${x.status}, Z ${z.status})`);
    if (alcance(c) !== "global" && cruzou) erros.push(`${papel}/${acao} ${rota}: ${alcance(c)}, mas alcançou outra organização (X ${x.status}, Z ${z.status})`);
    for (const campo of c.camposNegados ?? []) {
      const comCampo = { ...pedido, body: { ...(pedido.body ?? {}), [campo]: "NEGOCIO_LOCAL" } };
      if (!negou(await pedir(usuario(papel), comCampo, "A"))) erros.push(`${papel}/${acao} ${rota}: campo negado ${campo} passou`);
      if (escopoDoPedido(acao, papel, concreto(comCampo)) !== "nenhum") erros.push(`${papel}/${acao} ${rota}: matriz não nega o campo ${campo}`);
    }
    for (const [campo, valores] of Object.entries(c.valoresNegados ?? {})) for (const v of valores) {
      const comValor = { ...pedido, body: { ...(pedido.body ?? {}), [campo]: v } };
      const s = await pedir(usuario(papel), comValor, "A");
      if (!negou(s)) erros.push(`${papel}/${acao} ${rota}: ${campo}=${String(v)} passou (${s.status})`);
      if (escopoDoPedido(acao, papel, concreto(comValor)) !== "nenhum") erros.push(`${papel}/${acao} ${rota}: matriz não nega ${campo}=${String(v)}`);
    }
  }
  assert.deepEqual(erros, []);
});

test("falha fechada: toda rota que um papel alcança (2xx, formas recurso e cliente) tem concessão; inconclusivas são explícitas", async () => {
  const erros: string[] = [];
  const medidas = new Map<string, Set<string>>(); // rota -> papéis sem concessão e sem decisão (inconclusivo)
  const semPassar = new Map<string, number>(); // rota sem concessão de ninguém: quantos papéis não passaram
  const concedidasT = new Set(concedidas().map((x) => x.rota));
  // limitador de taxa: a medição depende da ordem dos pedidos; sem concessão para ninguém e fora da medição
  const limitadas = new Set(Object.keys(INCONCLUSIVOS).filter((k) => INCONCLUSIVOS[k]!.motivo.startsWith("limitador de taxa")));
  for (const k of limitadas) assert.ok(!concedidasT.has(k), `${k}: limitada e com concessão`);
  for (const papel of PAPEIS) {
    const cobertas = new Set(concedidas().filter((x) => x.papel === papel).map((x) => x.rota));
    for (const r of ROTAS) {
      const k = `${r.method} ${r.path}`;
      if (r.method === "ALL" || cobertas.has(k) || Object.hasOwn(SEM_RECURSO, k) || limitadas.has(k)) continue;
      if (isPublicRoute(r.method, H.preencher(sintetico(k).path, "A").split("?")[0]!)) continue;
      const saidas = [];
      for (const forma of FORMAS) saidas.push({ forma, s: await pedir(usuario(papel), sintetico(k, forma), "A") });
      const passou = saidas.find((x) => x.s.resultado === "passa");
      // passa no A e o escopo não se decide (B sem decisão): fica inconclusiva para o papel, sem concessão
      const indeterminada = INCONCLUSIVOS[k]?.papeis.includes(papel) && INCONCLUSIVOS[k]!.motivo.includes("escopo indeterminado");
      if (passou && !indeterminada) erros.push(`${papel}: ${k} (forma ${passou.forma}) passa (${passou.s.status}) e não tem concessão`);
      if (passou && indeterminada) medidas.set(k, (medidas.get(k) ?? new Set()).add(papel));
      if (!passou && saidas.some((x) => x.s.resultado === "inconclusivo")) medidas.set(k, (medidas.get(k) ?? new Set()).add(papel));
      if (!passou && !concedidasT.has(k)) semPassar.set(k, (semPassar.get(k) ?? 0) + 1);
    }
  }
  // rota em que nenhum papel passa: inconclusiva por inteiro (a recusa de todos não prova nada)
  for (const [k, n] of semPassar) if (n === PAPEIS.length && !medidas.has(k)) medidas.set(k, new Set(PAPEIS));
  assert.deepEqual(erros, []);
  assert.deepEqual([...medidas.keys()].sort(), Object.keys(INCONCLUSIVOS).filter((k) => !limitadas.has(k)).sort(), "INCONCLUSIVOS difere da medição");
  for (const [k, ps] of medidas) assert.deepEqual([...ps].sort(), [...INCONCLUSIVOS[k]!.papeis].sort(), `${k}: papéis inconclusivos`);
});

test("R4-4/R4-5 falha fechada nas variantes: caixa diferente e consulta repetida que passam no HTTP têm concessão", async () => {
  const erros: string[] = [];
  let variantes = 0;
  for (const papel of PAPEIS) {
    for (const r of ROTAS) {
      const k = `${r.method} ${r.path}`;
      // inconclusivas ficam de fora (sem decisão de acesso na forma canônica: 400 de validação não é decisão)
      if (r.method === "ALL" || Object.hasOwn(SEM_RECURSO, k) || INCONCLUSIVOS[k]?.papeis.includes(papel)) continue;
      if (isPublicRoute(r.method, H.preencher(sintetico(k).path, "A").split("?")[0]!)) continue;
      for (const forma of FORMAS) {
        const base = sintetico(k, forma);
        for (const v of [emCaixaAlta(base), consultaRepetida(base)]) {
          if (!v) continue;
          variantes++;
          const s = await pedir(usuario(papel), v, "A");
          // alvo de usuário de cliente: rotas de usuário exigem o papel do alvo (ver R5-2)
          // recurso: o recurso-base do banco falso (o mesmo que passou), para concessões condicionais
          const recurso = recursoBase(papel, k);
          const e = escopoDoPedido(acaoDaRota(k), papel, { ...concreto(v), alvo: { papel: "CLIENT" }, ...(recurso ? { recurso } : {}) });
          if (s.resultado === "passa" && e === "nenhum") erros.push(`${papel}: ${txt(v)} passa (${s.status}${s.code ? " " + s.code : ""}) e o seletor dá nenhum`);
        }
      }
    }
  }
  assert.ok(variantes > 1000, `poucas variantes (${variantes})`);
  assert.deepEqual(erros, []);
});

test("R3-1/R4-1/R4-3: para toda rota sem concessão do papel (irrestritos inclusive), o SELETOR dá 'nenhum' em toda ação", () => {
  const erros: string[] = [];
  for (const papel of PAPEIS) {
    const cobertas = new Set(concedidas().filter((x) => x.papel === papel).map((x) => x.rota));
    for (const chave of INVENTARIO) {
      if (cobertas.has(chave)) continue;
      for (const forma of FORMAS) {
        const p = concreto(sinteticoDe(chave, forma));
        for (const q of [p, comConsulta(p), semCliente(p)]) for (const acao of ACOES) {
          const e = escopoDoPedido(acao, papel, q);
          if (e !== "nenhum") erros.push(`${acao}/${papel} ${txt(q)} (${chave}): seletor deu ${e}, a rota não tem concessão`);
        }
      }
    }
  }
  assert.deepEqual(erros, []);
});

test("R3-1 contraexemplo: rota fixa negada não herda a concessão da rota com parâmetro", async () => {
  const pedido = P("PATCH", "/api/tasks/config", { timeTrackingEnabled: true });
  for (const papel of RESTRITOS) {
    assert.equal(escopoDoPedido("editar", papel, pedido), "nenhum", papel);
    assert.equal((await pedir(usuario(papel), pedido)).resultado, "recusa", papel);
  }
  assert.equal(rotaDoPedido(pedido), "PATCH /api/tasks/config");
  // a rota com parâmetro continua concedida ao GESTOR
  assert.equal(escopoDoPedido("editar", "GESTOR", P("PATCH", "/api/tasks/rA-1", { title: "Outra" })), "carteira");
  // GET /api/clients/routines é fixa e vem depois de /api/clients/:id na pilha (o handler de :id passa adiante)
  assert.equal(rotaDoPedido(P("GET", "/api/clients/routines")), "GET /api/clients/routines");
  for (const papel of RESTRITOS) assert.equal(escopoDoPedido("ler", papel, P("GET", "/api/clients/routines")), "nenhum", papel);
});

test("áreas da agência: nenhum restrito tem concessão nem passa; o OWNER passa", async () => {
  for (const a of AREAS_DA_AGENCIA) {
    for (const papel of RESTRITOS) {
      for (const acao of ACOES) assert.equal(escopoDoPedido(acao, papel, a.prova), "nenhum", `${acao}/${papel} ${a.onde}`);
      assert.equal((await pedir(usuario(papel), a.prova)).resultado, "recusa", `${papel} ${a.onde}`);
    }
    assert.equal((await pedir(usuario("OWNER"), a.prova)).resultado, "passa", `OWNER ${a.onde}`);
  }
});

test("toda prova escrita à mão casa com uma rota registrada (existência não depende do banco)", () => {
  const provas: Pedido[] = [...AREAS_DA_AGENCIA.map((a) => a.prova)];
  for (const { c } of concedidas()) if (c.prova) provas.push(c.prova);
  assert.deepEqual(provas.filter((p) => !rotaExiste(p)).map(txt), []);
});

// ---------------------------------------------------------------------------
// Contraexemplos das revisões (cada um falhava na versão anterior da matriz ou do apoio)
// ---------------------------------------------------------------------------

type Contra = { id: string; acao: Acao; papel: Papel; pedido: Pedido; escopo: string };
const conferir = async (lista: Contra[]) => {
  const erros: string[] = [];
  for (const c of lista) {
    const naMatriz = escopoDoPedido(c.acao, c.papel, c.pedido);
    if (naMatriz !== c.escopo) erros.push(`${c.id}: matriz dá ${naMatriz}, esperado ${c.escopo}`);
    const s = await pedir(usuario(c.papel), c.pedido);
    if (s.resultado !== esperado(c.escopo)) erros.push(`${c.id}: o código deu ${s.status} (${s.resultado}), esperado ${esperado(c.escopo)}`);
  }
  return erros;
};

const REV1: Contra[] = [
  { id: "F3 modelo criar", acao: "criar", papel: "GESTOR", pedido: P("POST", "/api/reports/templates", H.CORPO_DA_ROTA["POST /api/reports/templates"]!.body), escopo: "organizacao" },
  { id: "F3 modelo editar", acao: "editar", papel: "GESTOR", pedido: P("PUT", "/api/reports/templates/{r}", { nome: "Outro" }), escopo: "organizacao" },
  { id: "F3 modelo excluir", acao: "excluir", papel: "GESTOR", pedido: P("DELETE", "/api/reports/templates/{r}"), escopo: "organizacao" },
  { id: "F3 modelos COLLAB", acao: "ler", papel: "COLLABORATOR", pedido: P("GET", "/api/reports/templates"), escopo: "organizacao" },
  { id: "F3 modelos CLIENT", acao: "ler", papel: "CLIENT", pedido: P("GET", "/api/reports/templates"), escopo: "organizacao" },
  { id: "F3 config tarefas", acao: "ler", papel: "GESTOR", pedido: P("GET", "/api/tasks/config"), escopo: "organizacao" },
  { id: "F3 responsáveis", acao: "ler", papel: "GESTOR", pedido: P("GET", "/api/users?assignable=true"), escopo: "organizacao" },
  { id: "F4 regra conversão", acao: "criar", papel: "COLLABORATOR", pedido: P("POST", "/api/crm/conversions/rules", { clientId: "{c}" }), escopo: "nenhum" },
  { id: "F4 fluxo COLLAB", acao: "criar", papel: "COLLABORATOR", pedido: P("POST", "/api/automations/flows", { clientId: "{c}" }), escopo: "nenhum" },
  { id: "F4 fluxo CLIENT editar", acao: "editar", papel: "CLIENT", pedido: P("PUT", "/api/automations/flows/{r}", {}), escopo: "nenhum" },
  { id: "F4 conhecimento CLIENT excluir", acao: "excluir", papel: "CLIENT", pedido: P("DELETE", "/api/ai/knowledge/{r}?clientId={c}&version=1"), escopo: "nenhum" },
  { id: "F4 push CLIENT", acao: "criar", papel: "CLIENT", pedido: P("POST", "/api/push/rules", { clientId: "{c}" }), escopo: "nenhum" },
  { id: "F4 disparo CLIENT", acao: "criar", papel: "CLIENT", pedido: P("POST", "/api/crm/{c}/broadcasts", {}), escopo: "nenhum" },
  { id: "F4 chip COLLAB", acao: "criar", papel: "COLLABORATOR", pedido: P("POST", "/api/whatsapp/instances", { name: "chip" }), escopo: "nenhum" },
  { id: "F4 webhook COLLAB", acao: "criar", papel: "COLLABORATOR", pedido: P("POST", "/api/launches/{r}/webhooks", { name: "w", targetUrl: "https://exemplo.com" }), escopo: "nenhum" },
  { id: "F4 freio GESTOR", acao: "editar", papel: "GESTOR", pedido: P("PUT", "/api/whatsapp/clients/{c}/pause", { paused: true }), escopo: "nenhum" },
  { id: "F4 desligar fluxo GESTOR", acao: "criar", papel: "GESTOR", pedido: P("POST", "/api/automations/flows/{r}/deactivate", {}), escopo: "nenhum" },
  { id: "F4 offboard GESTOR", acao: "criar", papel: "GESTOR", pedido: P("POST", "/api/crm/offboard", { clientId: "{c}", confirm: "x" }), escopo: "nenhum" },
  { id: "F4 rotina GESTOR", acao: "excluir", papel: "GESTOR", pedido: P("DELETE", "/api/task-routines/{r}"), escopo: "nenhum" },
  { id: "F4 link CLIENT", acao: "excluir", papel: "CLIENT", pedido: P("DELETE", "/api/reports/{c}/links/{r}"), escopo: "nenhum" },
  { id: "F4 relatório COLLAB", acao: "editar", papel: "COLLABORATOR", pedido: P("PUT", "/api/reports/{c}/notes/2026-11", { texto: "nota" }), escopo: "nenhum" },
  { id: "F4 avisos ADMIN", acao: "ler", papel: "ADMIN", pedido: P("GET", "/api/admin/lead-notify/settings"), escopo: "nenhum" },
  { id: "F4 gateway ADMIN", acao: "editar", papel: "ADMIN", pedido: P("PUT", "/api/admin/whatsapp/gateway", {}), escopo: "nenhum" },
  { id: "F4 mestre OWNER", acao: "editar", papel: "OWNER", pedido: P("PUT", "/api/admin/whatsapp/master/{r}/send", { desligado: true, motivo: "teste" }), escopo: "nenhum" },
  { id: "F4 tipo de negócio ADMIN", acao: "editar", papel: "ADMIN", pedido: P("PATCH", "/api/crm/conversions/settings", { clientId: "{c}", businessType: "NEGOCIO_LOCAL" }), escopo: "nenhum" },
  { id: "F5 histórico COLLAB", acao: "auditar", papel: "COLLABORATOR", pedido: P("GET", "/api/tasks/{r}/history"), escopo: "nenhum" },
];

test("contraexemplos da 1ª revisão (F3 a F5): o comportamento e a matriz concordam", async () => {
  assert.deepEqual(await conferir(REV1), []);
});

const REV2: Contra[] = [];
for (const papel of ["CLIENT", "COLLABORATOR"] as const) {
  REV2.push(
    // R1: leitura recusada pelo handler
    { id: `R1 conhecimento ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/ai/knowledge?clientId={c}"), escopo: "nenhum" },
    { id: `R1 sugestões ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/ai/suggestions?clientId={c}"), escopo: "nenhum" },
    { id: `R1 contatos da automação ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/automations/contacts?clientId={c}"), escopo: "nenhum" },
    { id: `R1 regras push ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/push/rules"), escopo: "nenhum" },
    { id: `R1 campanhas push ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/push/campaigns"), escopo: "nenhum" },
    // R2: criar recusado
    { id: `R2 link público ${papel}`, acao: "criar", papel, pedido: P("POST", "/api/reports/{c}/links", { mes: "2026-11" }), escopo: "nenhum" },
    { id: `R2 campanha push ${papel}`, acao: "criar", papel, pedido: P("POST", "/api/push/campaigns", {}), escopo: "nenhum" },
  );
}
REV2.push(
  { id: "R2 editar regra de conversão COLLAB", acao: "editar", papel: "COLLABORATOR", pedido: P("PATCH", "/api/crm/conversions/rules/{r}", { name: "Outra regra" }), escopo: "nenhum" },
  { id: "R2 config de tarefas CLIENT", acao: "editar", papel: "CLIENT", pedido: P("PATCH", "/api/tasks/config", { timeTrackingEnabled: true }), escopo: "nenhum" },
  { id: "R2 automação legada COLLAB", acao: "editar", papel: "COLLABORATOR", pedido: P("PATCH", "/api/crm/automations/{r}", {}), escopo: "nenhum" },
  // R3: aparelhos de push e campanhas do gestor são do próprio usuário
  { id: "R3 campanhas push GESTOR", acao: "ler", papel: "GESTOR", pedido: P("GET", "/api/push/campaigns"), escopo: "proprio" },
);
for (const papel of PAPEIS) {
  REV2.push(
    { id: `R3 aparelhos ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/push/subscriptions"), escopo: "proprio" },
    { id: `R3 excluir aparelho ${papel}`, acao: "excluir", papel, pedido: P("DELETE", "/api/push/subscriptions/{r}"), escopo: "proprio" },
  );
}

test("contraexemplos da 2ª revisão (R1 a R3): o comportamento e a matriz concordam", async () => {
  assert.deepEqual(await conferir(REV2), []);
});

// ---------------------------------------------------------------------------
// 3ª revisão (R3-2 a R3-4)
// ---------------------------------------------------------------------------

test("R3-2: concessões valem para o pedido concreto (id real, cliente A ou B, com consulta)", () => {
  const erros: string[] = [];
  const conferirP = (id: string, acao: Acao, papel: Papel, prova: Pedido, escopo: string) => {
    for (const lado of ["A", "B"] as const) {
      const c = concreto(prova, lado);
      for (const q of [c, comConsulta(c)]) {
        const e = escopoDoPedido(acao, papel, q);
        if (e !== escopo) erros.push(`${id}: ${txt(q)} deu ${e}, esperado ${escopo}`);
      }
    }
  };
  for (const x of concedidas()) conferirP(`${x.acao}/${x.papel} ${x.rota}`, x.acao, x.papel, x.pedido, x.c.escopo);
  assert.deepEqual(erros, []);
});

test("R3-2 contraexemplos: aparelhos de push com id concreto e consulta são 'proprio' nos seis papéis", async () => {
  const lista: Contra[] = [];
  for (const papel of PAPEIS) {
    lista.push(
      { id: `excluir aparelho concreto ${papel}`, acao: "excluir", papel, pedido: P("DELETE", "/api/push/subscriptions/ps-u-OUTRO"), escopo: "proprio" },
      { id: `excluir aparelho rA-1 ${papel}`, acao: "excluir", papel, pedido: P("DELETE", "/api/push/subscriptions/rA-1"), escopo: "proprio" },
      { id: `ler aparelhos com consulta ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/push/subscriptions?clientId=cli-A"), escopo: "proprio" },
      { id: `ler preferências com consulta ${papel}`, acao: "ler", papel, pedido: P("GET", "/api/push/preferences?x=1"), escopo: "proprio" },
    );
  }
  assert.deepEqual(await conferir(lista), []);
  // condição de corpo: a negação do ADMIN vale só com os campos/valores negados
  assert.equal(escopoDoPedido("editar", "ADMIN", P("PATCH", "/api/crm/conversions/settings?clientId=cli-A", { clientId: "cli-A", simulationMode: true })), "nenhum");
  assert.equal(escopoDoPedido("editar", "ADMIN", P("PATCH", "/api/crm/conversions/settings", { clientId: "cli-A", conversionTrackingEnabled: true })), "organizacao");
  assert.equal(escopoDoPedido("atribuir", "ADMIN", P("POST", "/api/admin/users", { role: "OWNER" })), "nenhum");
  assert.equal(escopoDoPedido("atribuir", "ADMIN", P("POST", "/api/admin/users", { role: "GESTOR" })), "organizacao");
  assert.equal(escopoDoPedido("exportar", "ADMIN", P("GET", "/api/clients/cli-B/export/fluxos.csv")), "nenhum");
});

test("R3-3: detalhes do cliente do vínculo são concedidos (carteira); o :id que é cliente entra na varredura", async () => {
  for (const papel of RESTRITOS) {
    const meu = await pedir(usuario(papel), P("GET", "/api/clients/cli-A"));
    assert.equal(meu.status, 200, `${papel} no cliente do vínculo`);
    assert.equal(escopoDoPedido("ler", papel, P("GET", "/api/clients/cli-A")), "carteira", papel);
    assert.equal((await pedir(usuario(papel), P("GET", "/api/clients/cli-B"))).resultado, "recusa", `${papel} no outro cliente`);
    // a forma "recurso" (rA-1 não é cliente) é recusada: por isso a varredura também usa a forma "cliente"
    assert.equal((await pedir(usuario(papel), sintetico("GET /api/clients/:id", "recurso"))).resultado, "recusa");
    assert.equal((await pedir(usuario(papel), sintetico("GET /api/clients/:id", "cliente"))).resultado, "passa");
  }
});

/** Prova de dono: pedido do papel sobre o dado dele e sobre o de OUTRO usuário (u-OUTRO). */
type ProvaDono = { rota: string; papeis: readonly Papel[]; conferir: (papel: Papel) => Promise<string[]> };
/** Ids da lista (só os dados por usuário "ps-"/"pc-": as mensagens r<L>-* são o recurso do pedido sintético). */
const ids = (corpo: unknown, chave: string) => ((corpo as Record<string, Array<{ id: string }>>)?.[chave] ?? []).map((x) => x.id).filter((i) => /^p[sc]-/.test(i)).sort();
const PROVAS_DE_DONO: ProvaDono[] = [
  {
    rota: "GET /api/auth/me",
    papeis: PAPEIS,
    conferir: async (papel) => {
      // pedir o perfil de outro usuário pela consulta não muda nada: o perfil vem do token
      const s = await pedir(usuario(papel), P("GET", "/api/auth/me?userId=u-OUTRO&id=u-OUTRO"));
      const id = (s.corpo as { user?: { id?: string } })?.user?.id;
      return s.status === 200 && id === `u-${papel}` ? [] : [`${papel}: /me deu ${s.status} com ${String(id)}`];
    },
  },
  {
    rota: "GET /api/push/subscriptions",
    papeis: PAPEIS,
    conferir: async (papel) => {
      const s = await pedir(usuario(papel), P("GET", "/api/push/subscriptions?clientId={c}"));
      const vistos = ids(s.corpo, "devices");
      return s.status === 200 && JSON.stringify(vistos) === JSON.stringify([`ps-u-${papel}`]) ? [] : [`${papel}: listou ${s.status} ${JSON.stringify(vistos)}`];
    },
  },
  {
    rota: "DELETE /api/push/subscriptions/:id",
    papeis: PAPEIS,
    conferir: async (papel) => {
      const outro = await pedir(usuario(papel), P("DELETE", "/api/push/subscriptions/ps-u-OUTRO"));
      const meu = await pedir(usuario(papel), P("DELETE", `/api/push/subscriptions/ps-u-${papel}`));
      const r = (x: typeof outro) => (x.corpo as { removed?: number })?.removed;
      return r(outro) === 0 && r(meu) === 1 ? [] : [`${papel}: removeu ${r(outro)} do outro (${outro.status}) e ${r(meu)} do próprio (${meu.status})`];
    },
  },
  {
    rota: "DELETE /api/push/subscriptions",
    papeis: PAPEIS,
    conferir: async (papel) => {
      const outro = await pedir(usuario(papel), P("DELETE", "/api/push/subscriptions", { endpoint: "https://push.exemplo/u-OUTRO" }));
      const meu = await pedir(usuario(papel), P("DELETE", "/api/push/subscriptions", { endpoint: `https://push.exemplo/u-${papel}` }));
      const r = (x: typeof outro) => (x.corpo as { removed?: number })?.removed;
      return r(outro) === 0 && r(meu) === 1 ? [] : [`${papel}: removeu ${r(outro)} do outro (${outro.status}) e ${r(meu)} do próprio (${meu.status})`];
    },
  },
  {
    rota: "GET /api/push/campaigns",
    papeis: ["GESTOR"],
    conferir: async (papel) => {
      const s = await pedir(usuario(papel), P("GET", "/api/push/campaigns"));
      const vistos = ids(s.corpo, "campaigns");
      return s.status === 200 && JSON.stringify(vistos) === JSON.stringify([`pc-u-${papel}`]) ? [] : [`${papel}: listou ${s.status} ${JSON.stringify(vistos)}`];
    },
  },
  {
    rota: "POST /api/push/campaigns/:id/cancel",
    papeis: ["GESTOR"],
    conferir: async (papel) => {
      const outro = await pedir(usuario(papel), P("POST", "/api/push/campaigns/pc-u-OUTRO/cancel", {}));
      const meu = await pedir(usuario(papel), P("POST", `/api/push/campaigns/pc-u-${papel}/cancel`, {}));
      return outro.status === 404 && meu.status === 200 ? [] : [`${papel}: cancelar a do outro deu ${outro.status}, a própria ${meu.status}`];
    },
  },
];
/** "proprio" sem id de entrada: a rota só recebe o usuário do token, não há dado de outro usuário para pedir. */
const PROPRIO_SO_TOKEN: Record<string, string> = {
  "POST /api/auth/change-password": "troca a senha do usuário do token (confere a senha atual)",
  "GET /api/push/preferences": "lê por userId do token (chave única)",
  "PUT /api/push/preferences": "grava por userId do token (chave única)",
  "POST /api/push/subscriptions": "grava o aparelho com o userId do token",
  "GET /api/terms/status": "situação dos termos do usuário do token",
  "POST /api/terms/accept": "aceite do usuário do token",
  "POST /api/usage/tab-open": "registra uso do usuário do token",
  "GET /api/hub/episodes/weekly": "lê a semana pela organização e pelo usuário do token",
  "POST /api/hub/episodes/weekly": "grava a semana com a organização e o usuário do token",
};

test("R3-4: 'proprio' é provado com o dado de OUTRO usuário (o filtro de dono não pode sair)", async () => {
  const erros: string[] = [];
  for (const prova of PROVAS_DE_DONO) for (const papel of prova.papeis) erros.push(...(await prova.conferir(papel)));
  assert.deepEqual(erros, []);
});

test("R3-4: toda rota 'proprio' (de qualquer papel) tem prova de dono ou é só do token, sem parâmetro de id", () => {
  const proprias = new Set<string>();
  for (const x of concedidas()) if (alcance(x.c) === "proprio") proprias.add(x.rota);
  const comProva = new Set(PROVAS_DE_DONO.map((p) => p.rota));
  const erros: string[] = [];
  for (const r of proprias) {
    if (comProva.has(r)) continue;
    if (!Object.hasOwn(PROPRIO_SO_TOKEN, r)) erros.push(`${r}: proprio sem prova de dono`);
    else if (r.includes(":")) erros.push(`${r}: tem parâmetro, precisa de prova com o dado de outro usuário`);
  }
  for (const r of [...comProva, ...Object.keys(PROPRIO_SO_TOKEN)]) if (!proprias.has(r)) erros.push(`${r}: listada, mas não é proprio na matriz`);
  assert.deepEqual(erros, []);
});

// ---------------------------------------------------------------------------
// 4ª revisão (R4-1 a R4-5)
// ---------------------------------------------------------------------------

test("R4-1: rotas só do OWNER não são concedidas ao ADMIN (seletor e HTTP)", async () => {
  const lista: Contra[] = [
    { id: "chips do gateway", acao: "ler", papel: "ADMIN", pedido: P("GET", "/api/admin/whatsapp/gateway/chips"), escopo: "nenhum" },
    { id: "token do chip", acao: "editar", papel: "ADMIN", pedido: P("PUT", "/api/admin/whatsapp/gateway/chips/rA-1/token", {}), escopo: "nenhum" },
    { id: "entrada", acao: "ler", papel: "ADMIN", pedido: P("GET", "/api/admin/whatsapp/entrada"), escopo: "nenhum" },
    { id: "clientes dos avisos", acao: "ler", papel: "ADMIN", pedido: P("GET", "/api/admin/lead-notify/clients"), escopo: "nenhum" },
    { id: "smtp", acao: "editar", papel: "ADMIN", pedido: P("PUT", "/api/admin/lead-notify/settings/smtp", {}), escopo: "nenhum" },
    { id: "teste whatsapp", acao: "criar", papel: "ADMIN", pedido: P("POST", "/api/admin/lead-notify/settings/whatsapp/test", {}), escopo: "nenhum" },
    { id: "qr-risk", acao: "criar", papel: "ADMIN", pedido: P("POST", "/api/whatsapp/instances/rA-1/qr-risk", {}), escopo: "nenhum" },
    { id: "chips do gateway OWNER", acao: "ler", papel: "OWNER", pedido: P("GET", "/api/admin/whatsapp/gateway/chips"), escopo: "organizacao" },
  ];
  assert.deepEqual(await conferir(lista), []);
});

test("R4-2: perfil e troca de senha são 'proprio' em todo papel, mesmo pedindo outro usuário", async () => {
  for (const papel of PAPEIS) {
    assert.equal(escopoDoPedido("ler", papel, P("GET", "/api/auth/me?userId=u-OUTRO")), "proprio", papel);
    assert.equal(escopoDoPedido("editar", papel, P("POST", "/api/auth/change-password", { userId: "u-OUTRO", currentPassword: "a", newPassword: "123456789012" })), "proprio", papel);
  }
});

test("R4-3: aceitar termos é só do CLIENT (sem bypass de irrestrito)", async () => {
  const aceite = P("POST", "/api/terms/accept", H.CORPO_DA_ROTA["POST /api/terms/accept"]!.body);
  for (const papel of PAPEIS) {
    const s = await pedir(usuario(papel), aceite);
    const e = escopoDoPedido("criar", papel, aceite);
    if (papel === "CLIENT") {
      assert.equal(e, "proprio");
      assert.equal(s.resultado, "passa");
    } else {
      assert.equal(e, "nenhum", papel);
      assert.equal(s.resultado, "recusa", `${papel}: ${s.status} ${s.code}`);
    }
  }
});

test("R4-4: consulta exigida precisa de valor único e simples, como o portão", async () => {
  const ok = P("GET", "/api/users?assignable=true");
  assert.equal(escopoDoPedido("ler", "GESTOR", ok), "organizacao");
  assert.equal((await pedir(usuario("GESTOR"), ok)).resultado, "passa");
  for (const q of ["assignable=true&assignable=false", "assignable=true&assignable=true", "assignable[]=true", "assignable[a]=true", "assignable=TRUE"]) {
    const p = P("GET", `/api/users?${q}`);
    assert.equal(escopoDoPedido("ler", "GESTOR", p), "nenhum", q);
    assert.equal((await pedir(usuario("GESTOR"), p)).resultado, "recusa", q);
  }
});

test("R4-5: caixa segue o router (auth sem caseSensitive; push e clientes com); prefixo /API é recusado", async () => {
  for (const papel of PAPEIS) {
    for (const path of ["/api/auth/ME", "/api/AUTH/me"]) {
      const s = await pedir(usuario(papel), P("GET", path));
      assert.equal(s.status, 200, `${papel} ${path}`);
      assert.equal(escopoDoPedido("ler", papel, P("GET", path)), "proprio", `${papel} ${path}`);
    }
    for (const path of ["/API/auth/me", "/api/push/SUBSCRIPTIONS", "/api/CLIENTS"]) {
      assert.equal(escopoDoPedido("ler", papel, P("GET", path)), "nenhum", `${papel} ${path}`);
      assert.equal((await pedir(usuario(papel), P("GET", path))).resultado, "recusa", `${papel} ${path}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 5ª revisão (R5-1, R5-2)
// ---------------------------------------------------------------------------

test("R5-1: SUPER_ADMIN só é 'global' onde alcança outra organização; o resto é a organização da sessão", async () => {
  const sa = usuario("SUPER_ADMIN");
  const lista: Array<[Acao, Pedido]> = [
    ["excluir", P("DELETE", "/api/reports/templates/rA-1")],
    ["ler", P("GET", "/api/reports/templates")],
    ["excluir", P("POST", "/api/push/campaigns/pc-u-EXTERNO/cancel", {})],
    ["ler", P("GET", "/api/push/campaigns")],
    ["ler", P("GET", "/api/tasks/config")],
    ["ler", P("GET", "/api/users?assignable=true")],
  ];
  for (const [acao, p] of lista) assert.equal(escopoDoPedido(acao, "SUPER_ADMIN", p), "organizacao", txt(p));
  // HTTP: o modelo e a mensagem de OUTRA organização não são achados; a listagem só traz a da sessão
  assert.equal((await pedir(sa, P("DELETE", "/api/reports/templates/rX-1"))).status, 404);
  assert.equal((await pedir(sa, P("POST", "/api/push/campaigns/pc-u-EXTERNO/cancel", {}))).status, 404);
  const camp = await pedir(sa, P("GET", "/api/push/campaigns"));
  assert.equal(camp.status, 200);
  assert.ok(!ids(camp.corpo, "campaigns").includes("pc-u-EXTERNO"), "listou mensagem de outra organização");
  // onde há prova de outra organização (ex.: detalhes do cliente), "global"
  assert.equal(escopoDoPedido("ler", "SUPER_ADMIN", P("GET", "/api/clients/cli-X")), "global");
  assert.equal((await pedir(sa, P("GET", "/api/clients/cli-X"))).status, 200);
  assert.equal((await pedir(usuario("OWNER"), P("GET", "/api/clients/cli-X"))).resultado, "recusa");
});

test("R5-2: editar usuário depende do papel ATUAL do alvo (e do próprio usuário); sem o alvo, 'não'", async () => {
  const erros: string[] = [];
  for (const papel of ["SUPER_ADMIN", "OWNER", "ADMIN"] as const) {
    for (const alvoPapel of PAPEIS) {
      const proprio = alvoPapel === papel;
      const pedido: Pedido = { method: "PATCH", path: `/api/admin/users/u-${alvoPapel}`, body: { name: "Outro Nome" }, alvo: { papel: alvoPapel, proprio } };
      const s = await pedir(usuario(papel), pedido);
      const e = escopoDoPedido("atribuir", papel, pedido);
      const httpRecusa = [400, 403].includes(s.status);
      if (httpRecusa !== (e === "nenhum")) erros.push(`${papel} edita ${alvoPapel}: HTTP ${s.status}, seletor ${e}`);
      // link de acesso: só para usuário de cliente, nunca para si
      const link: Pedido = { method: "POST", path: `/api/admin/users/u-${alvoPapel}/access-link`, body: { kind: "reset" }, alvo: { papel: alvoPapel, proprio } };
      const sl = await pedir(usuario(papel), link);
      const el = escopoDoPedido("criar", papel, link);
      if ([400, 403].includes(sl.status) !== (el === "nenhum")) erros.push(`${papel} link para ${alvoPapel}: HTTP ${sl.status}, seletor ${el}`);
    }
    // o próprio: nome sim; papel e desativar não
    const eu = (body: Record<string, unknown>): Pedido => ({ method: "PATCH", path: `/api/admin/users/u-${papel}`, body, alvo: { papel, proprio: true } });
    for (const body of [{ role: "GESTOR" }, { isActive: false }]) {
      const s = await pedir(usuario(papel), eu(body));
      if (s.status !== 400 || escopoDoPedido("atribuir", papel, eu(body)) !== "nenhum") erros.push(`${papel} em si mesmo ${JSON.stringify(body)}: HTTP ${s.status}`);
    }
    assert.equal(escopoDoPedido("atribuir", papel, P("PATCH", "/api/admin/users/u-GESTOR", { name: "X" })), "nenhum", `${papel}: sem alvo informado`);
  }
  assert.deepEqual(erros, []);
  // os casos da revisão
  for (const [ator, alvo] of [["OWNER", "SUPER_ADMIN"], ["ADMIN", "OWNER"], ["ADMIN", "SUPER_ADMIN"]] as const) {
    const p: Pedido = { method: "PATCH", path: `/api/admin/users/u-${alvo}`, body: { name: "Outro Nome" }, alvo: { papel: alvo } };
    assert.equal(escopoDoPedido("atribuir", ator, p), "nenhum");
    assert.equal((await pedir(usuario(ator), p)).status, 403);
  }
});

// ---------------------------------------------------------------------------
// 6ª revisão (R6-1, R6-2): condições do RECURSO que o handler confere
// ---------------------------------------------------------------------------

test("R6 classificação: só 2xx passa; 400/415/422/409/429/5xx são inconclusivos, nunca passagem", async () => {
  for (const st of [400, 409, 410, 415, 422, 429, 500, 502]) assert.equal(H.classificar(st), "inconclusivo", String(st));
  for (const st of [200, 201, 204]) assert.equal(H.classificar(st), "passa", String(st));
  for (const st of [401, 403, 404]) assert.equal(H.classificar(st), "recusa", String(st));
  // o pedaço de envio em JSON dá 415 antes de carregar o envio: inconclusivo (antes contava como passagem)
  const json = await pedir(usuario("OWNER"), P("PUT", "/api/media/uploads/rA-alheio/chunks/0", { x: 1 }));
  assert.equal(json.status, 415);
  assert.equal(json.resultado, "inconclusivo");
  // com octet-stream (corpo sintético da rota), a barreira de dono decide
  const bin = await pedir(usuario("OWNER"), { ...sintetico("PUT /api/media/uploads/:id/chunks/:index"), path: "/api/media/uploads/rA-alheio/chunks/0" });
  assert.equal(bin.status, 404);
});

/** A variante do recurso que cada chave de condição exige recusar. */
const VARIANTE_DA_CONDICAO = { visibilidade: "interna", dono: "alheio", status: "status" } as const;
/** Atributos de recurso que violam só a chave `k` da condição (o resto satisfeito). */
function viola(c: Concessao, k: keyof typeof VARIANTE_DA_CONDICAO): Pedido["recurso"] {
  const ok = satisfaz(c)!;
  return k === "visibilidade" ? { ...ok, visibilidade: "INTERNAL" } : k === "dono" ? { ...ok, dono: "outro" } : { ...ok, status: "OUTRO_STATUS" };
}

test("R6 classe: toda concessão com recurso no caminho, medida nas variantes (interna, alheio, status); recusa da variante ⇔ condição declarada", async () => {
  const erros: string[] = [];
  let medidas = 0;
  for (const { papel, acao, c, rota, pedido } of concedidas()) {
    if (c.prova || c.forma === "cliente" || !pedido.path.includes("{r}")) continue;
    medidas++;
    const declaradas = new Set(Object.keys(c.condicao ?? {}));
    for (const [k, v] of Object.entries(VARIANTE_DA_CONDICAO)) {
      const pv = { ...pedido, path: pedido.path.replaceAll("{r}", H.idDaVariante("A", v)) };
      const s = await pedir(usuario(papel), pv, "A");
      const recusou = s.resultado === "recusa";
      if (recusou && !declaradas.has(k)) erros.push(`${papel}/${acao} ${rota}: o handler recusa a variante "${v}" (${s.status}) e a concessão não declara a condição ${k}`);
      if (!recusou && declaradas.has(k)) erros.push(`${papel}/${acao} ${rota}: condição ${k} declarada, mas a variante "${v}" deu ${s.status} (${s.resultado})`);
    }
    if (c.escopo !== "condicional") continue;
    // seletor: só com o atributo do recurso e satisfeito; sem o dado, "nenhum"
    const q = concreto(pedido);
    if (escopoDoPedido(acao, papel, q) !== "condicional") erros.push(`${papel}/${acao} ${rota}: seletor não dá condicional com o recurso-base`);
    const { recurso: _r, ...semRecurso } = q;
    if (escopoDoPedido(acao, papel, semRecurso) !== "nenhum") erros.push(`${papel}/${acao} ${rota}: seletor sem o recurso não dá nenhum`);
    if (escopoDoPedido(acao, papel, { ...q, recurso: {} }) !== "nenhum") erros.push(`${papel}/${acao} ${rota}: seletor com recurso vazio não dá nenhum`);
    for (const k of declaradas) {
      if (escopoDoPedido(acao, papel, { ...q, recurso: viola(c, k as keyof typeof VARIANTE_DA_CONDICAO) }) !== "nenhum") erros.push(`${papel}/${acao} ${rota}: seletor aceita recurso que viola ${k}`);
    }
  }
  assert.ok(medidas > 100, `poucas concessões com recurso no caminho (${medidas})`);
  assert.deepEqual(erros, []);
});

test("R6-1 contraexemplo: CLIENT não recebe tarefa INTERNAL do próprio cliente (seletor e HTTP)", async () => {
  const casos: Array<[Acao, Pedido]> = [
    ["ler", P("GET", "/api/tasks/{r}")],
    ["ler", P("GET", "/api/tasks/{r}/comments")],
    ["criar", P("POST", "/api/tasks/{r}/comments", { body: "Comentário válido" })],
    ["auditar", P("GET", "/api/tasks/{r}/history")],
  ];
  for (const [acao, p] of casos) {
    const interna = { ...p, path: p.path.replace("{r}", "rA-interna") };
    const visivel = { ...p, path: p.path.replace("{r}", "rA-1") };
    assert.equal((await pedir(usuario("CLIENT"), interna)).status, 404, `HTTP ${txt(interna)}`);
    assert.equal((await pedir(usuario("CLIENT"), visivel)).resultado, "passa", `HTTP ${txt(visivel)}`);
    assert.equal(escopoDoPedido(acao, "CLIENT", interna), "nenhum", `sem recurso: ${txt(interna)}`);
    assert.equal(escopoDoPedido(acao, "CLIENT", { ...interna, recurso: { visibilidade: "INTERNAL" } }), "nenhum", `INTERNAL: ${txt(interna)}`);
    assert.equal(escopoDoPedido(acao, "CLIENT", { ...visivel, recurso: { visibilidade: "CLIENT" } }), "condicional", `CLIENT: ${txt(visivel)}`);
    // o GESTOR vê a interna (carteira, sem condição)
    assert.equal((await pedir(usuario("GESTOR"), interna)).resultado, "passa", `GESTOR ${txt(interna)}`);
  }
});

test("R6-2 contraexemplo: pedaço de envio de outro dono é recusado nos seis papéis (seletor e HTTP)", async () => {
  const base = sintetico("PUT /api/media/uploads/:id/chunks/:index");
  const alheio = { ...base, path: "/api/media/uploads/rA-alheio/chunks/0" };
  const meu = { ...base, path: "/api/media/uploads/rA-1/chunks/0" };
  for (const papel of PAPEIS) {
    const s = await pedir(usuario(papel), alheio);
    assert.equal(s.status, 404, `${papel}: ${s.status} ${s.code}`);
    assert.equal((await pedir(usuario(papel), meu)).status, 200, `${papel}: o próprio envio`);
    assert.equal(escopoDoPedido("editar", papel, concreto(alheio)), "nenhum", `${papel}: sem recurso`);
    assert.equal(escopoDoPedido("editar", papel, { ...concreto(alheio), recurso: { dono: "outro" } }), "nenhum", `${papel}: de outro dono`);
    assert.equal(escopoDoPedido("editar", papel, { ...concreto(meu), recurso: { dono: "sessao" } }), "condicional", `${papel}: da sessão`);
  }
});

test("N1: id literal da URL não acha recurso no banco falso; prova sem rota é pega pela existência", async () => {
  // o guarda casa /api/crm/leads/:id com "import-csv": no banco real não acha e o portão decide; antes o falso dava 500 e "passava"
  const s = await pedir(usuario("GESTOR"), P("POST", "/api/crm/leads/import-csv", { clientId: "{c}" }), "B");
  assert.equal(s.resultado, "recusa", `deu ${s.status}`);
  assert.equal(rotaExiste(P("GET", "/api/ai/qualification/batches/{r}/rota-inexistente-gt1?clientId={c}")), false);
  assert.equal(rotaExiste(P("GET", "/api/ai/qualification/batches/{r}?clientId={c}")), true);
  assert.equal(dono("rA-1"), "cli-A");
});

test("F5: auditar cobre as trilhas reais (conversões, histórico de tarefa, entregas de webhook, pedidos LGPD)", () => {
  const rotas = regra("auditar", "OWNER").concessoes.flatMap((c) => c.rotas);
  for (const r of ["GET /api/crm/conversions/audit-logs", "GET /api/tasks/:id/history", "GET /api/launches/:id/webhooks/:webhookId/deliveries", "GET /api/crm/privacy-requests"]) {
    assert.ok(rotas.includes(r), `auditar/OWNER sem ${r}`);
  }
  assert.equal(escopoDoPedido("auditar", "GESTOR", P("GET", "/api/tasks/rA-1/history")), "carteira");
  // CLIENT: só com a visibilidade da tarefa informada (R6-1)
  assert.equal(escopoDoPedido("auditar", "CLIENT", P("GET", "/api/tasks/rA-1/history")), "nenhum");
  assert.equal(escopoDoPedido("auditar", "CLIENT", { ...P("GET", "/api/tasks/rA-1/history"), recurso: { visibilidade: "CLIENT" } }), "condicional");
  for (const papel of RESTRITOS) assert.equal(escopoDoPedido("auditar", papel, P("GET", "/api/crm/privacy-requests?clientId=cli-A")), "nenhum");
});

test("F6/D7: quem barra o GESTOR na carteira consolidada é o enforceAccess (ACESSO_NEGADO)", async () => {
  const s = await pedir(usuario("GESTOR"), P("GET", "/api/agency/portfolio"));
  assert.equal(s.status, 403);
  assert.equal(s.code, "ACESSO_NEGADO");
  assert.match(DIVERGENCIAS.find((d) => d.id === "D7")!.descricao, /enforceAccess global já nega/);
});

// ---------------------------------------------------------------------------
// Conferências com funções puras
// ---------------------------------------------------------------------------

test("ler o painel: SUPER_ADMIN global (alcança outra organização), OWNER/ADMIN organização, restritos carteira", () => {
  const painel = P("GET", "/api/dashboard/client/cli-A");
  const esperadoDe: Record<Papel, string> = { SUPER_ADMIN: "global", OWNER: "organizacao", ADMIN: "organizacao", GESTOR: "carteira", COLLABORATOR: "carteira", CLIENT: "carteira" };
  for (const papel of PAPEIS) {
    assert.equal(escopoDoPedido("ler", papel, painel), esperadoDe[papel], papel);
    assert.equal(isUnrestrictedRole(papel as UserRole), !ehRestrito(papel), papel);
  }
  assert.equal(orgScope({ user: { role: "SUPER_ADMIN", organizationId: "o1", access: null } } as unknown as Request).organizationId, undefined);
  assert.equal(orgScope({ user: { role: "OWNER", organizationId: "o1", access: null } } as unknown as Request).organizationId, "o1");
});

test("PERFIL = toGrowthRole para todo papel", () => {
  for (const papel of PAPEIS) assert.equal(PERFIL[papel], toGrowthRole(papel as UserRole), papel);
});

test("alterar campanha: quem não é editor (podeEditar) é recusado; o editor não chega à decisão (Meta fora do teste)", async () => {
  const rota = "POST /api/traffic/:clientId/campanhas/status";
  const status = sintetico(rota);
  for (const papel of PAPEIS) {
    const pode = podeEditar({ id: "u", email: "", name: "", role: papel as UserRole, access: null });
    const s = await pedir(usuario(papel), status);
    // o editor passa do papel e para no token da Meta (409): inconclusivo, sem concessão (o seletor dá "nenhum")
    assert.equal(s.resultado, pode ? "inconclusivo" : "recusa", `${papel}: ${s.status} ${s.code}`);
    if (pode) assert.ok(INCONCLUSIVOS[rota]?.papeis.includes(papel), `${papel}: editor fora de INCONCLUSIVOS`);
    assert.equal(escopoDoPedido("alterarCampanha", papel, concreto(status)), "nenhum", papel);
  }
});

test("casaRota: parâmetro opcional, consulta ignorada, método conta", () => {
  assert.ok(casaRota("GET /api/dashboard/client/:clientId?", "GET", "/api/dashboard/client"));
  assert.ok(casaRota("GET /api/dashboard/client/:clientId?", "GET", "/api/dashboard/client/cli-A?x=1"));
  assert.ok(!casaRota("GET /api/crm/leads/:id", "PATCH", "/api/crm/leads/rA-1"));
  assert.ok(!casaRota("GET /api/crm/leads/:id", "GET", "/api/crm/leads/rA-1/timeline"));
});

test("divergências registradas têm id único e texto", () => {
  const ids = DIVERGENCIAS.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const d of DIVERGENCIAS) assert.ok(d.descricao.length > 40, d.id);
});

// ---------------------------------------------------------------------------
// T1 base: 2 gestores × 2 clientes
// ---------------------------------------------------------------------------

test("T1 base: cada gestor só alcança o próprio cliente; o OWNER alcança os dois", async () => {
  const g = (n: "1" | "2") => usuario("GESTOR", `cli-${n}`);
  const cenarios: Pedido[] = [P("GET", "/api/dashboard/client/{c}"), P("PATCH", "/api/crm/leads/{r}", { name: "Outro" }), P("DELETE", "/api/crm/leads/{r}"), P("GET", "/api/tasks/{r}")];
  for (const p of cenarios) {
    for (const [meu, outro] of [["1", "2"], ["2", "1"]] as const) {
      assert.equal((await pedir(g(meu), p, meu)).resultado, "passa", `gestor ${meu} no próprio cliente: ${txt(p)}`);
      assert.equal((await pedir(g(meu), p, outro)).resultado, "recusa", `gestor ${meu} no cliente ${outro}: ${txt(p)}`);
    }
    assert.equal((await pedir(usuario("OWNER"), p, "1")).resultado, "passa");
    assert.equal((await pedir(usuario("OWNER"), p, "2")).resultado, "passa");
  }
  const db: any = new Proxy({}, { get: () => ({ findUnique: async ({ where }: any) => (dono(where.id) ? { clientId: dono(where.id) } : null) }) });
  const run = async (path: string, user: any) => {
    let status = 0;
    let passou = false;
    const res: any = { status: (s: number) => ((status = s), res), json: () => res };
    await createClientResourceGuard(db)({ method: "PATCH", path, user } as unknown as Request, res, () => (passou = true));
    return passou ? 200 : status;
  };
  assert.equal(await run("/api/tasks/r1-t", g("1")), 200);
  assert.equal(await run("/api/tasks/r2-t", g("1")), 404);
});
