/**
 * 6.6/1 sem banco: chaves e teto, validação do item, ordem determinística, seção da base no montador da 6.4 (teto,
 * corte previsível, máscara antes do corte), NO_KNOWLEDGE e o input_summary com ids e versões, nunca o conteúdo.
 *   cd backend && node --import tsx --test src/modules/ai/knowledge.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { AiContextError, BASE_HEAD, buildAiContext, montarBase, toAiRequest } from "./context.js";
import {
  CONTENT_MAX, DEFAULT_KNOWLEDGE_MAX_CHARS, KNOWLEDGE_KINDS, MIN_PARCIAL, TITLE_MAX, compareKnowledge, knowledgeContextEnabled,
  knowledgeEnabled, readKnowledgeMaxChars, validarItem, type KnowledgeForContext,
} from "./knowledge.js";
import { resumoEntrada } from "./qualify.js";

const key = randomBytes(32);
const on = { key, enabled: () => true };
const len = (s: string) => Array.from(s).length;
const t0 = new Date("2026-12-01T10:00:00Z");
const item = (id: string, kind: string, title: string, content: string, over: Partial<KnowledgeForContext> = {}): KnowledgeForContext =>
  ({ id, version: 1, kind, title, content, createdAt: t0, ...over });

test("chaves desligadas por padrão; teto com padrão e faixa", () => {
  assert.equal(knowledgeEnabled({}), false);
  assert.equal(knowledgeEnabled({ AI_KNOWLEDGE_ENABLED: "true" }), false);
  assert.equal(knowledgeEnabled({ AI_KNOWLEDGE_ENABLED: "1" }), true);
  assert.equal(knowledgeContextEnabled({}), false);
  assert.equal(knowledgeContextEnabled({ AI_KNOWLEDGE_CONTEXT_ENABLED: "1" }), true);
  assert.equal(readKnowledgeMaxChars({}), DEFAULT_KNOWLEDGE_MAX_CHARS);
  assert.equal(readKnowledgeMaxChars({ AI_KNOWLEDGE_MAX_CHARS: "8000" }), 8000);
  for (const v of ["499", "20001", "abc", "1.5", "-1", " "]) assert.equal(readKnowledgeMaxChars({ AI_KNOWLEDGE_MAX_CHARS: v }), DEFAULT_KNOWLEDGE_MAX_CHARS, v);
});

test("validação: obrigatórios na criação, limites em code points, nada cortado em silêncio", () => {
  assert.deepEqual(validarItem({ title: "  Horário  ", content: "\r\n Seg a sex 9h às 18h\t \r\n" }, false),
    { ok: true, valor: { title: "Horário", content: "Seg a sex 9h às 18h" } });
  for (const [o, code] of [
    [{ content: "x" }, "INVALID_TITLE"], [{ title: "   ", content: "x" }, "INVALID_TITLE"], [{ title: "t" }, "INVALID_CONTENT"],
    [{ title: "t", content: " \n " }, "INVALID_CONTENT"], [{ title: "t", content: "x", kind: "PROMO" }, "INVALID_KIND"],
    [{ title: "t", content: "x", isActive: "sim" }, "INVALID_ACTIVE"], [{ title: 5, content: "x" }, "INVALID_TITLE"],
  ] as const) {
    const r = validarItem(o as never, false);
    assert.ok(!r.ok && r.code === code, `${JSON.stringify(o)} -> ${JSON.stringify(r)}`);
  }
  // 200 emojis cabem (code points, como char_length do banco); 201 não.
  assert.ok(validarItem({ title: "😀".repeat(TITLE_MAX), content: "x" }, false).ok);
  assert.ok(!validarItem({ title: "😀".repeat(TITLE_MAX + 1), content: "x" }, false).ok);
  assert.ok(validarItem({ title: "t", content: "é".repeat(CONTENT_MAX) }, false).ok);
  assert.ok(!validarItem({ title: "t", content: "é".repeat(CONTENT_MAX + 1) }, false).ok);
  // Edição: parcial, pelo menos um campo.
  assert.deepEqual(validarItem({ isActive: false }, true), { ok: true, valor: { isActive: false } });
  assert.deepEqual(validarItem({ kind: "PRECOS" }, true), { ok: true, valor: { kind: "PRECOS" } });
  const vazio = validarItem({}, true);
  assert.ok(!vazio.ok && vazio.code === "EMPTY");
  for (const k of KNOWLEDGE_KINDS) assert.ok(validarItem({ title: "t", content: "x", kind: k }, false).ok);
});

test("ordem: tipo (nunca prometer primeiro), created_at, id em bytes; não depende da ordem de entrada", () => {
  const its = [
    item("b", "OUTROS", "o", "x"), item("a", "PRECOS", "p", "x"), item("Z", "NUNCA_PROMETER", "n2", "x", { createdAt: new Date(t0.getTime() + 1) }),
    item("c", "NUNCA_PROMETER", "n1", "x"), item("a2", "TOM", "t", "x"), item("B", "TOM", "t", "x"),
  ];
  const ordem = [...its].sort(compareKnowledge).map((i) => i.id);
  assert.deepEqual(ordem, ["c", "Z", "B", "a2", "a", "b"]); // "B" < "a2" em bytes
  const textos = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const embaralhado = [...its].sort(() => Math.random() - 0.5);
    textos.add(montarBase(embaralhado, 4000).text);
  }
  assert.equal(textos.size, 1);
  const { text, usage } = montarBase(its, 4000);
  assert.deepEqual(usage.itens.map((i) => i.id), ordem);
  assert.ok(text.startsWith(BASE_HEAD));
  assert.match(text, /\n\[B1\] o que nunca prometer: n1\n {2}x\n\[B2\] o que nunca prometer: n2/);
  assert.match(text, /\[B6\] outros: o/);
});

test("teto: inteiros em ordem; o primeiro que não cabe entra cortado; depois ninguém, nem os menores", () => {
  const its = [
    item("1", "TOM", "Tom", "Falar com calma e sem gíria."),
    item("2", "SERVICOS", "Serviços", "Corte de cabelo masculino. ".repeat(60)),
    item("3", "PRECOS", "Preço", "R$ 50"), // pequeno, mas vem depois do grande: fica fora
  ];
  const max = 900;
  const { text, usage } = montarBase(its, max);
  assert.ok(len(text) <= max, `passou do teto: ${len(text)}`);
  assert.deepEqual(usage.itens, [{ id: "1", versao: 1 }, { id: "2", versao: 1 }]);
  assert.equal(usage.cortado, "2");
  assert.equal(usage.omitidos, 1);
  assert.ok(text.includes("…"));
  assert.ok(!text.includes("R$ 50"));
  assert.ok(text.endsWith("\n[1 itens da base omitidos pelo teto]"));
  // Sobra menor que MIN_PARCIAL: o item grande não entra nem cortado.
  const prefixo = len("\n[B1] o que nunca prometer: N\n  ");
  const nota = len("\n[3 itens da base omitidos pelo teto]");
  const curto = item("0", "NUNCA_PROMETER", "N", "y".repeat(500 - len(BASE_HEAD) - nota - prefixo - (MIN_PARCIAL - 10)));
  const r2 = montarBase([curto, its[1], its[2]], 500);
  assert.deepEqual(r2.usage.itens.map((i) => i.id), ["0"]);
  assert.equal(r2.usage.cortado, null);
  assert.equal(r2.usage.omitidos, 2);
  assert.ok(len(r2.text) <= 500);
  // Mesma entrada, mesma saída.
  assert.equal(montarBase(its, max).text, text);
  // Teto nunca estourado, em tamanhos variados.
  for (let n = 500; n <= 3000; n += 37) {
    const r = montarBase([...its, item("4", "HORARIOS", "H", "😀".repeat(n % 400))], n);
    assert.ok(len(r.text) <= n, `teto ${n}: ${len(r.text)}`);
    assert.ok(r.usage.itens.length >= 1, "o primeiro item sempre entra (inteiro ou cortado)");
  }
  // Sem item: seção vazia.
  assert.deepEqual(montarBase([], 4000), { text: "", usage: { itens: [], omitidos: 0, cortado: null, mascarados: { telefone: 0, email: 0, cpf: 0, sobrenome: 0 } } });
});

test("máscara antes do corte: telefone (inclusive partido em linhas), e-mail, CPF e sobrenome do lead", () => {
  const its = [item("1", "OUTROS", "Contato contato@loja.com.br", "Fale no (11) 98765-4321 ou\n11 9\n8765 4322. CPF 123.456.789-09. Gerente: Souzalima.")];
  const { text, usage } = montarBase(its, 4000, ["Souzalima"]);
  for (const p of ["98765", "4322", "contato@", "loja.com", "123.456", "Souzalima"]) assert.ok(!text.includes(p), `vazou ${p}:\n${text}`);
  assert.ok(text.includes("[telefone]") && text.includes("[email]") && text.includes("[cpf]") && text.includes("[sobrenome]"));
  assert.deepEqual(usage.mascarados, { telefone: 2, email: 1, cpf: 1, sobrenome: 1 });
  // Um telefone longo no ponto exato do corte não sai pela metade: a máscara vem antes.
  const quase = item("2", "OUTROS", "x", `${"a".repeat(380)} 11987654321 fim`);
  for (let max = 500; max < 560; max++) {
    const r = montarBase([quase], max);
    assert.ok(!/\d{4,}/.test(r.text), `dígitos no corte com teto ${max}: ${r.text.slice(-40)}`);
  }
});

const lead = { id: "lead-1", name: "Maria Souzalima", temperature: "HOT", stage: "LEAD", origin: "ADS", adTitle: "Anúncio" };
const base = [item("k2", "PRECOS", "Preço", "Consulta R$ 200", { version: 3 }), item("k1", "NUNCA_PROMETER", "Nunca", "Não prometer cura")];

test("montador: sem base o texto não muda; com base fica entre campos e conversa, sem tirar espaço da conversa", () => {
  const msgs = Array.from({ length: 30 }, (_, i) => ({ from: (i % 2 ? "empresa" : "lead") as "lead" | "empresa", text: `mensagem número ${i} ${"z".repeat(40)}` }));
  const sem = buildAiContext({ clientId: "c1", lead, messages: msgs, maxChars: 1200 }, on);
  assert.equal(sem.knowledge, null);
  assert.ok(!sem.sentFields.includes("base"));
  const com = buildAiContext({ clientId: "c1", lead, messages: msgs, maxChars: 1200, knowledge: { items: base, maxChars: 1000 } }, on);
  assert.deepEqual(com.sentFields.slice(-2), ["base", "mensagens"]);
  assert.deepEqual(com.knowledge!.itens, [{ id: "k1", versao: 1 }, { id: "k2", versao: 3 }]);
  // Mesmos campos e mesma conversa; a base entra no meio.
  const [campos, conversa] = sem.text.split("\nconversa:");
  assert.ok(com.text.startsWith(`${campos}${BASE_HEAD}`));
  assert.ok(com.text.endsWith(`\nconversa:${conversa}`));
  assert.equal(com.omittedMessages, sem.omittedMessages);
  assert.ok(com.text.indexOf("[B1] o que nunca prometer: Nunca") < com.text.indexOf("[B2] preços: Preço"));
  // Sem conversa: "base" é o último campo.
  const soBase = buildAiContext({ clientId: "c1", lead, knowledge: { items: base, maxChars: 1000 } }, on);
  assert.equal(soBase.sentFields.at(-1), "base");
  // Base ligada e vazia: uso registrado, nada no texto.
  const vazia = buildAiContext({ clientId: "c1", lead, knowledge: { items: [], maxChars: 1000 } }, on);
  assert.deepEqual(vazia.knowledge, { itens: [], omitidos: 0, cortado: null, mascarados: { telefone: 0, email: 0, cpf: 0, sobrenome: 0 } });
  assert.ok(!vazia.text.includes("base_do_cliente") && !vazia.sentFields.includes("base"));
});

test("montador: base obrigatória sem item recusa (NO_KNOWLEDGE); teto inválido recusa (INPUT)", () => {
  assert.throws(() => buildAiContext({ clientId: "c1", lead, knowledge: { items: [], maxChars: 1000, required: true } }, on),
    (e: unknown) => e instanceof AiContextError && e.code === "NO_KNOWLEDGE");
  assert.ok(buildAiContext({ clientId: "c1", lead, knowledge: { items: base, maxChars: 1000, required: true } }, on).knowledge!.itens.length === 2);
  for (const maxChars of [499, 20_001, 1.5, Number.NaN]) {
    assert.throws(() => buildAiContext({ clientId: "c1", lead, knowledge: { items: base, maxChars } }, on), /INPUT/);
  }
  assert.throws(() => buildAiContext({ clientId: "c1", lead, knowledge: { items: "x" as never, maxChars: 1000 } }, on), /INPUT/);
});

test("pedido e auditoria: a base vai mascarada na mensagem; a auditoria leva só a contagem; o input_summary só ids e versões", () => {
  const comDado = [...base, item("k3", "OUTROS", "Contato", "WhatsApp da loja 11 98765-4321", { version: 7 })];
  const ctx = buildAiContext({ clientId: "c1", lead, knowledge: { items: comDado, maxChars: 1000 } }, on);
  const req = toAiRequest(ctx, { organizationId: "o1", clientId: "c1", system: "Instrução", maxTokens: 100 });
  const msg = req.messages[0].content as string;
  assert.ok(msg.includes("Não prometer cura") && msg.includes("[telefone]") && !msg.includes("98765"));
  assert.equal(req.contextAudit!.baseItens, 3);
  assert.ok(req.contextAudit!.campos.includes("base"));
  const resumo = resumoEntrada(ctx, { loteId: "l1", jobId: "9" });
  const r = JSON.parse(resumo);
  assert.deepEqual(r.base, { itens: [{ id: "k1", versao: 1 }, { id: "k2", versao: 3 }, { id: "k3", versao: 7 }], cortado: null, omitidos: 0, mascarados: { telefone: 1, email: 0, cpf: 0, sobrenome: 0 } });
  for (const p of ["Preço", "Consulta", "R$ 200", "Nunca", "prometer", "WhatsApp", "Contato", "telefone]"]) assert.ok(!resumo.includes(p), `input_summary com conteúdo: ${p}`);
  // Sem base no contexto: o resumo fica como antes (sem a chave `base`).
  const sem = JSON.parse(resumoEntrada(buildAiContext({ clientId: "c1", lead }, on), { loteId: "l1", jobId: "9" }));
  assert.ok(!("base" in sem));
});
