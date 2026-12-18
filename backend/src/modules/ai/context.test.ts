/** 6.4 sem banco: lista fechada, máscara de telefone/e-mail/CPF no texto livre, código do lead, corte e auditoria. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  AI_CONTEXT_FIELDS, AiContextError, aiLeadRef, aiLeadRefKey, buildAiContext, firstNameOf, maskFreeText, toAiRequest,
  type AiContextMessage,
} from "./context.js";
import { createAiClient, type AiDb } from "./client.js";
import type { AiConfig } from "../../config/aiSchema.js";

const key = randomBytes(32);
const on = { key, enabled: () => true };
const lead = {
  id: "lead-1", clientId: "c1", name: "Maria Aparecida Souzalima", email: "maria.souza@exemplo.com.br",
  secondaryEmails: ["outra@exemplo.com"], phone: "+5511987654321", cpf: "123.456.789-09", birthDate: "1990-05-04",
  address: { rua: "Rua das Flores 100", cep: "01310-100" }, temperature: "HOT", stage: "LEAD", origin: "ADS",
  originType: "CLICK_TO_WHATSAPP", adTitle: "Curso de inverno", adBody: "Chame no 11 98888-7777", utmSource: "facebook",
  utmCampaign: "inverno", customFields: { anotacao: "VALOR-SECRETO-CUSTOM" }, fbp: "fb.1.123", fbc: "fb.1.456",
  ctwaClid: "CLID-SECRETO", clickTrackingCode: "TRK-SECRETO",
  // Campo que ainda não existe no schema: não pode sair.
  campoNovoQualquer: "VAZOU-CAMPO-NOVO",
};
const PROIBIDOS = ["987654321", "98765-4321", "maria.souza", "exemplo.com", "123.456.789", "Souzalima", "Aparecida", "1990-05-04",
  "Flores", "01310", "VALOR-SECRETO-CUSTOM", "VAZOU-CAMPO-NOVO", "CLID-SECRETO", "TRK-SECRETO", "fb.1.", "lead-1", "98888"];

test("chave desligada recusa; entrada inválida recusa", () => {
  assert.throws(() => buildAiContext({ clientId: "c1", lead }, { key, enabled: () => false }), (e: unknown) => e instanceof AiContextError && e.code === "DISABLED");
  const prev = process.env.AI_CONTEXT_ENABLED;
  delete process.env.AI_CONTEXT_ENABLED;
  try { assert.throws(() => buildAiContext({ clientId: "c1", lead }, { key }), /DISABLED/); }
  finally { if (prev !== undefined) process.env.AI_CONTEXT_ENABLED = prev; }
  assert.throws(() => buildAiContext({ clientId: "", lead }, on), /INPUT/);
  assert.throws(() => buildAiContext({ clientId: "c1", lead, maxChars: 10 }, on), /INPUT/);
  assert.throws(() => buildAiContext({ clientId: "c1", lead, fields: ["phone" as never] }, on), /INPUT/);
});

test("lista fechada: só campos permitidos saem; telefone, e-mail, CPF, endereço, sobrenome e campo novo nunca", () => {
  const ctx = buildAiContext({ clientId: "c1", lead, messages: [{ from: "lead", text: "oi" }] }, on);
  for (const p of PROIBIDOS) assert.ok(!ctx.text.includes(p), `vazou ${p}:\n${ctx.text}`);
  assert.match(ctx.text, /primeiro_nome: Maria\n/);
  assert.match(ctx.text, /titulo_anuncio: Curso de inverno/);
  assert.match(ctx.text, /texto_anuncio: Chame no \[telefone\]/);
  const permitidos = new Set(["lead_ref", "mensagens", ...Object.values(AI_CONTEXT_FIELDS)]);
  for (const f of ctx.sentFields) assert.ok(permitidos.has(f), `campo fora da lista: ${f}`);
  assert.deepEqual(ctx.sentFields, ["lead_ref", "primeiro_nome", "temperatura", "etapa", "origem", "tipo_origem", "titulo_anuncio",
    "texto_anuncio", "utm_source", "utm_campaign", "mensagens"]);
  // Cada linha do cabeçalho é "lead_ref" ou um campo da lista.
  for (const line of ctx.text.split("\nconversa:")[0].split("\n")) assert.ok(permitidos.has(line.split(":")[0]), `linha fora da lista: ${line}`);
  // Subconjunto por chamada (a 6.5 sem nome, por viés).
  const semNome = buildAiContext({ clientId: "c1", lead, fields: ["temperature", "stage"] }, on);
  assert.equal(semNome.text, `lead_ref: ${semNome.leadRef}\ntemperatura: HOT\netapa: LEAD`);
  assert.deepEqual(semNome.sentFields, ["lead_ref", "temperatura", "etapa"]);
});

test("telefones em vários formatos, e-mail e CPF dentro do texto livre são mascarados", () => {
  const telefones = ["+55 11 98765-4321", "+5511987654321", "(11) 98765-4321", "11 98765 4321", "11.98765.4321", "98765-4321",
    "987654321", "9876-5432", "+55 (11) 9 8765-4321", "55 11 98765.4321", "011 98765-4321", "(11)987654321", "11987654321",
    "3333-4444", "+55 11 3333 4444"];
  for (const t of telefones) {
    const out = maskFreeText(`me liga no ${t} amanhã`);
    assert.equal(out, "me liga no [telefone] amanhã", `${t} => ${out}`);
  }
  const emails = ["fulano.tal+x@gmail.com", "FULANO@Empresa.com.br", "joão_silva@uol.com.br", "fulano arroba gmail ponto com", "fulano (at) gmail.com"];
  for (const e of emails) assert.equal(maskFreeText(`meu email: ${e}.`).replace(/\.$/, ""), "meu email: [email]", e);
  for (const c of ["123.456.789-09", "123456789-09", "123 456 789 09"]) assert.equal(maskFreeText(`cpf ${c} ok`), "cpf [cpf] ok", c);
  // Números curtos (preço, quantidade, data, hora) ficam.
  assert.equal(maskFreeText("Custa R$ 1.234,56, chego dia 17/12 às 14h, 3 unidades"), "Custa R$ 1.234,56, chego dia 17/12 às 14h, 3 unidades");

  const msgs: AiContextMessage[] = [
    { from: "lead", text: "Oi, sou a Maria Souzalima, meu zap é +55 (11) 98765-4321 e o fixo 11 3333.4444" },
    { from: "lead", text: "email maria.souza@exemplo.com.br, cpf 123.456.789-09" },
    { from: "empresa", text: "Obrigado, Maria!" },
  ];
  const ctx = buildAiContext({ clientId: "c1", lead, messages: msgs }, on);
  for (const p of PROIBIDOS) assert.ok(!ctx.text.includes(p), `vazou ${p}:\n${ctx.text}`);
  assert.ok(ctx.text.includes("[lead] Oi, sou a Maria [sobrenome], meu zap é [telefone] e o fixo [telefone]"), ctx.text);
  assert.ok(ctx.text.includes("[lead] email [email], cpf [cpf]"));
  assert.ok(ctx.text.includes("[empresa] Obrigado, Maria!"));
  assert.deepEqual(ctx.masked, { telefone: 3, email: 1, cpf: 1, sobrenome: 1 });
});

test("nome que é telefone ou e-mail não sai; primeiro nome só", () => {
  for (const name of ["+55 11 98765-4321", "5511987654321", "maria@x.com", "  ", "123"]) {
    const ctx = buildAiContext({ clientId: "c1", lead: { id: "l", name } }, on);
    assert.ok(!ctx.sentFields.includes("primeiro_nome"), name);
    assert.ok(!/\d{4}|@/.test(ctx.text.replace(ctx.leadRef, "")), ctx.text);
  }
  assert.deepEqual(firstNameOf("  José   da Silva Júnior "), { first: "José", surnames: ["Silva", "Júnior"] });
  assert.equal(buildAiContext({ clientId: "c1", lead: { id: "l", name: "Ana" } }, on).text.split("\n")[1], "primeiro_nome: Ana");
});

test("código do lead estável, por cliente, irreversível sem a chave; sem chave recusa", () => {
  const a = aiLeadRef("c1", "lead-1", key);
  assert.match(a, /^lead_[0-9a-f]{20}$/);
  assert.equal(aiLeadRef("c1", "lead-1", key), a);
  assert.notEqual(aiLeadRef("c2", "lead-1", key), a);
  assert.notEqual(aiLeadRef("c1", "lead-1", randomBytes(32)), a);
  assert.equal(buildAiContext({ clientId: "c1", lead }, on).leadRef, a);
  assert.throws(() => aiLeadRefKey(""), /NO_KEY/);
  const k1 = aiLeadRefKey(Buffer.alloc(32, 7).toString("base64"));
  assert.equal(k1.length, 32);
  assert.ok(!k1.equals(Buffer.alloc(32, 7)), "chave derivada, não a mestra");
});

test("corte previsível: campos ficam, mensagens recentes primeiro, antigas omitidas com aviso", () => {
  const msgs: AiContextMessage[] = Array.from({ length: 50 }, (_, i) => ({ from: i % 2 ? "empresa" : "lead", text: `mensagem ${String(i).padStart(2, "0")} ${"x".repeat(80)}` }));
  const ctx = buildAiContext({ clientId: "c1", lead, messages: msgs, maxChars: 1000 }, on);
  assert.ok(Array.from(ctx.text).length <= 1000, String(ctx.text.length));
  assert.ok(ctx.truncated);
  assert.ok(ctx.text.includes("mensagem 49"));
  assert.ok(!ctx.text.includes("mensagem 00"));
  assert.match(ctx.text, new RegExp(`\\[${ctx.omittedMessages} mensagens anteriores omitidas\\]`));
  const kept = ctx.text.match(/mensagem \d\d/g)!;
  assert.equal(kept.length + ctx.omittedMessages, 50);
  assert.equal(kept[0], `mensagem ${String(ctx.omittedMessages).padStart(2, "0")}`);
  // Mesma entrada, mesma saída.
  assert.equal(buildAiContext({ clientId: "c1", lead, messages: msgs, maxChars: 1000 }, on).text, ctx.text);
  // Uma única mensagem enorme sai cortada no fim com reticências; emoji não é partido.
  const big = buildAiContext({ clientId: "c1", lead: { id: "l" }, messages: [{ from: "lead", text: "😀".repeat(5000) }], maxChars: 600 }, on);
  assert.ok(Array.from(big.text).length <= 600 && big.text.endsWith("…") && big.truncated && big.omittedMessages === 0);
  assert.ok(!big.text.includes("\uFFFD"));
  // Cabe tudo: sem corte.
  const small = buildAiContext({ clientId: "c1", lead, messages: msgs.slice(0, 2) }, on);
  assert.ok(!small.truncated && small.omittedMessages === 0 && !small.text.includes("omitidas"));
  // Campo de texto livre grande é limitado a 300.
  const longAd = buildAiContext({ clientId: "c1", lead: { id: "l", adBody: "a".repeat(5000) } }, on);
  assert.equal(longAd.text.split("\n")[1].length, "texto_anuncio: ".length + 300);
});

test("ponto de integração: cliente registra ai=context só com nomes, e o provedor não recebe a auditoria", async () => {
  const ctx = buildAiContext({ clientId: "c1", lead, messages: [{ from: "lead", text: "meu cel 11 98765-4321" }] }, on);
  const req = toAiRequest(ctx, { organizationId: "o1", clientId: "c1", system: "Sugira a próxima ação.", maxTokens: 100 });
  const logs: Array<{ level: string; fields: Record<string, unknown> }> = [];
  let body = "";
  const db: AiDb = { client: { findFirst: async () => ({ id: "c1" }) }, aiUsage: { upsert: async () => ({}) } };
  const config: AiConfig = { apiKey: "k", model: "m", prices: { m: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }, timeoutMs: 1000, maxRetries: 0, retryBaseMs: 1 } as AiConfig;
  const run = createAiClient({
    db, allowed: async () => true, enabled: () => true, budgetEnabled: () => false, config: () => config,
    fetch: (async (_u: string, init: RequestInit) => { body = String(init.body); return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 }); }) as typeof fetch,
    log: (level, fields) => logs.push({ level, fields }),
  });
  await run(req);
  const audit = logs.find((l) => l.fields.ai === "context")!;
  assert.ok(audit);
  assert.deepEqual(audit.fields.campos, ctx.sentFields);
  const auditTxt = JSON.stringify(audit.fields);
  for (const v of ["Maria", "HOT", "inverno", "98765", "[telefone]"]) assert.ok(!auditTxt.includes(v), `valor no log: ${v}`);
  const sent = JSON.parse(body);
  assert.equal(sent.contextAudit, undefined);
  assert.deepEqual(Object.keys(sent).sort(), ["max_tokens", "messages", "model", "system"]);
  assert.equal(sent.messages[0].content, ctx.text);
  for (const p of PROIBIDOS) assert.ok(!body.includes(p), `vazou ao provedor: ${p}`);
});

test("R1: telefone com NFKC, até 3 separadores, meia-risca, travessão, sublinhado e vírgula", () => {
  const casos = ["11 98765 - 4321", "(11) 98765 – 4321", "(11) 98765 — 4321", "11 98765, 4321", "11 98765_4321", "１１ ９８７６５-４３２１",
    "+５５ (１１) ９８７６５‐４３２１", "11 9 8765 - 4321", "11−98765−4321"];
  for (const t of casos) assert.equal(maskFreeText(`zap ${t} ok`), "zap [telefone] ok", t);
  const ctx = buildAiContext({ clientId: "c1", lead: { id: "l" }, messages: [{ from: "lead", text: "meu cel é １１ ９８７６５ – ４３２１" }] }, on);
  assert.ok(!/\d{4}|[０-９]/.test(ctx.text.replace(ctx.leadRef, "")), ctx.text);
});

test("R2: e-mail com espaços, ponto separado e arroba/at/dot escritos", () => {
  const casos = ["ana @ gmail.com", "ana@gmail. com", "ana(arroba)gmail.com", "ana [at] gmail [dot] com", "ana at gmail dot com",
    "ana . silva @ gmail.com", "ana [arroba] gmail ponto com", "ana ( at ) gmail.com.br", "ana@gmail .com"];
  for (const e of casos) assert.equal(maskFreeText(`email: ${e} ok`), "email: [email] ok", e);
  // "@" de menção sem domínio fica.
  assert.equal(maskFreeText("fala com @loja_oficial"), "fala com @loja_oficial");
});

test("R5: datas comuns ficam; telefone ao lado de data some", () => {
  for (const d of ["12/03/2026", "2026-12-17", "17/12", "17/12/26", "1/3", "31/12/2026"]) assert.equal(maskFreeText(`dia ${d} ok`), `dia ${d} ok`, d);
  assert.equal(maskFreeText("dia 17/12/2026 me liga 11 98765-4321 até 2026-12-20"), "dia 17/12/2026 me liga [telefone] até 2026-12-20");
  // Não é data: vira telefone.
  assert.equal(maskFreeText("21/98765-4321"), "[telefone]");
  // Marcador privado digitado pelo lead não reconstrói nada.
  assert.equal(maskFreeText("a\uE000\uE010\uE001b 17/12"), "ab 17/12");
});

test("R4: pedido com dado de lead só pelo montador; system mascarado; pedido congelado", async () => {
  const db: AiDb = { client: { findFirst: async () => ({ id: "c1" }) }, aiUsage: { upsert: async () => ({}) } };
  const config = { apiKey: "k", model: "m", prices: { m: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }, timeoutMs: 1000, maxRetries: 0, retryBaseMs: 1 } as AiConfig;
  let calls = 0;
  let body = "";
  const run = createAiClient({
    db, allowed: async () => true, enabled: () => true, budgetEnabled: () => false, config: () => config,
    fetch: (async (_u: string, init: RequestInit) => { calls++; body = String(init.body); return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 }); }) as typeof fetch,
  });
  const ctx = buildAiContext({ clientId: "c1", lead, messages: [{ from: "lead", text: "oi" }] }, on);
  const req = toAiRequest(ctx, { organizationId: "o1", clientId: "c1", system: "Lead Maria Souzalima, tel 11 98765-4321, maria@x.com", maxTokens: 10 });
  assert.equal(req.system, "Lead Maria [sobrenome], tel [telefone], [email]");
  assert.equal(req.leadId, "lead-1");
  assert.ok(Object.isFrozen(req) && Object.isFrozen(req.messages) && Object.isFrozen(req.messages[0]));
  assert.throws(() => { (req.messages as Array<{ role: "user"; content: string }>).push({ role: "user", content: "11 98765-4321" }); });
  const recusas = [
    { organizationId: "o1", clientId: "c1", maxTokens: 10, leadId: "lead-1", messages: [{ role: "user" as const, content: "telefone 11987654321" }] },
    { ...req },
    { ...req, messages: [{ role: "user" as const, content: `${ctx.text}\n11 98765-4321` }] },
    { organizationId: "o1", clientId: "c1", maxTokens: 10, messages: [{ role: "user" as const, content: "x" }], contextAudit: req.contextAudit },
  ];
  for (const r of recusas) await assert.rejects(run(r), (e: unknown) => (e as { code?: string }).code === "CLIENT");
  assert.equal(calls, 0);
  await run(req);
  assert.equal(calls, 1);
  assert.ok(!body.includes("leadId") && !body.includes("lead-1"));
  // Sem dado de lead (ex.: base do cliente), segue igual.
  await run({ organizationId: "o1", clientId: "c1", maxTokens: 10, messages: [{ role: "user", content: "resuma a base" }] });
  assert.equal(calls, 2);
  // Contexto que não veio do montador não vira pedido.
  assert.throws(() => toAiRequest({ ...ctx }, { organizationId: "o1", clientId: "c1", system: "s", maxTokens: 10 }), /INPUT/);
});
