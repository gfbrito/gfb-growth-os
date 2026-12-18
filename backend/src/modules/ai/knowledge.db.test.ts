/**
 * 6.6/1 com banco: leitura da base para o montador (só ativos da organização e do cliente, ordem do SQL igual à do
 * código, conteúdo lido até o teto + margem), a qualificação (6.5) com a base: pedido com a base mascarada e
 * input_summary com ids e versões dos itens usados, nunca o conteúdo; chave desligada: nada da base sai. Cobertura da
 * exclusão do cliente (6.10): o offboarding não apaga a base (ERASE_EXEMPT, dado do cliente) e o DELETE físico do
 * cliente segue barrado pela FK RESTRICT.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/ai/knowledge.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { AiRequest } from "./client.js";
import { compareKnowledge, KNOWLEDGE_KINDS } from "./knowledge.js";
import type { QualifyConfig } from "./qualify.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const KEY = randomBytes(32);

type P = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ai_qualification_jobs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM privacy_requests WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM knowledge_items WHERE client_id LIKE ${like}`;
  await f.limpar();
  await p.$disconnect();
});

let seq = 0;
async function item(p: P, cli: { id: string; organizationId: string }, o: { kind?: string; title?: string; content?: string; isActive?: boolean; version?: number; createdAt?: Date; id?: string } = {}) {
  return p.knowledgeItem.create({
    data: {
      id: o.id ?? `${f!.prefixo}-k-${++seq}`, organizationId: cli.organizationId, clientId: cli.id, kind: o.kind ?? "OUTROS",
      title: o.title ?? `Item ${seq}`, content: o.content ?? "Fato.", isActive: o.isActive ?? true, version: o.version ?? 1,
      ...(o.createdAt ? { createdAt: o.createdAt } : {}),
    },
  });
}

test("leitura do montador: só ativos do cliente e da organização, ordem do SQL = compareKnowledge, conteúdo inteiro", { skip }, async () => {
  const p = await db();
  const { carregarBaseParaContexto } = await import("./knowledge.store.js");
  const cliA: any = await f!.cliente();
  const cliA2: any = await f!.cliente({ id: cliA.organizationId });
  const cliB: any = await f!.cliente();
  const t = new Date("2026-12-01T10:00:00Z");
  // Mesma data e mesmo tipo: desempata pelo id em ordem de bytes ("B" antes de "a"; em en_US seria o contrário).
  const p1 = `${f!.prefixo}-ord`;
  const criados = [
    await item(p, cliA, { id: `${p1}-a`, kind: "PRECOS", createdAt: t }),
    await item(p, cliA, { id: `${p1}-B`, kind: "PRECOS", createdAt: t }),
    await item(p, cliA, { kind: "OUTROS", createdAt: new Date(t.getTime() - 1000) }),
    await item(p, cliA, { kind: "NUNCA_PROMETER", createdAt: new Date(t.getTime() + 5000) }),
    await item(p, cliA, { kind: "TOM", createdAt: t, content: "x".repeat(5000) }),
    await item(p, cliA, { kind: "HORARIOS", createdAt: t }),
    await item(p, cliA, { kind: "SERVICOS", createdAt: new Date(t.getTime() + 1) }),
  ];
  const inativo = await item(p, cliA, { kind: "NUNCA_PROMETER", isActive: false });
  const doA2 = await item(p, cliA2, { kind: "NUNCA_PROMETER" });
  const doB = await item(p, cliB, { kind: "NUNCA_PROMETER" });
  const lidos = await carregarBaseParaContexto(p, { organizationId: cliA.organizationId, clientId: cliA.id });
  const esperado = [...criados].sort(compareKnowledge).map((i) => i.id);
  assert.deepEqual(lidos.map((i) => i.id), esperado);
  assert.deepEqual(lidos.map((i) => i.kind), ["NUNCA_PROMETER", "TOM", "SERVICOS", "PRECOS", "PRECOS", "HORARIOS", "OUTROS"]);
  assert.ok(lidos.findIndex((i) => i.id === `${p1}-B`) < lidos.findIndex((i) => i.id === `${p1}-a`));
  for (const fora of [inativo.id, doA2.id, doB.id]) assert.ok(!lidos.some((i) => i.id === fora), `leu ${fora}`);
  // R1 da revisão: o conteúdo vem inteiro (a máscara vê tudo antes de qualquer corte).
  assert.equal(lidos.find((i) => i.kind === "TOM")!.content.length, 5000);
  // Organização errada para o cliente: nada.
  assert.deepEqual(await carregarBaseParaContexto(p, { organizationId: cliB.organizationId, clientId: cliA.id }), []);
  // O CASE do SQL cobre os tipos na ordem de KNOWLEDGE_KINDS (a mesma lista do CHECK).
  const chk = await p.$queryRaw<Array<{ def: string }>>`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'knowledge_items_kind_chk'`;
  for (const k of KNOWLEDGE_KINDS) assert.ok(chk[0].def.includes(`'${k}'`), `CHECK sem ${k}`);
  await assert.rejects(p.$executeRaw`UPDATE knowledge_items SET kind = 'PROMO' WHERE id = ${doB.id}`, /knowledge_items_kind_chk/);
});

const CONFIG: QualifyConfig = { model: undefined, maxPorLeadDia: 5, maxLeadsLote: 50, maxChamadasLote: 60, janelaHoras: 24 };
const SAIDA = JSON.stringify({ nota: 4, motivo: "Procura consulta, que a empresa oferece", proxima_acao: "Chamar hoje" });

async function qualificar(p: P, base: { ligada: boolean; maxChars?: number }) {
  const org = await f!.organizacao();
  const cli: any = await f!.cliente(org);
  const lead = await f!.lead(cli, { name: "Gertrudes Basefinal", origin: "ADS", originType: "CLICK_TO_WHATSAPP", adTitle: "Consulta", stage: "LEAD", temperature: "WARM" });
  const its = [
    await item(p, cli, { kind: "PRECOS", title: "Preço da consulta", content: "Consulta R$ 200. WhatsApp da recepção 11 98765-4321." }),
    await item(p, cli, { kind: "NUNCA_PROMETER", title: "Nunca", content: "Não prometer cura nem resultado." }),
    await item(p, cli, { kind: "SERVICOS", title: "Serviços", content: "Consulta, retorno e exame." }),
    await item(p, cli, { kind: "HORARIOS", title: "Horários", content: "Seg a sex das 9h às 18h. ".repeat(80) }),
    await item(p, cli, { kind: "OUTROS", title: "Fica de fora", content: "Item que o teto corta." }),
  ];
  await item(p, cli, { kind: "NUNCA_PROMETER", title: "Inativo", content: "Texto desativado que não pode sair.", isActive: false });
  await p.knowledgeItem.update({ where: { id: its[0].id }, data: { content: "Consulta R$ 250. WhatsApp da recepção 11 98765-4321.", version: { increment: 1 } } });
  await p.$executeRaw`DELETE FROM ai_qualification_jobs WHERE client_id LIKE ${`${f!.prefixo}%`} AND state IN ('na_fila', 'processando')`;
  const { enfileirarQualificacao, rodarCicloQualificacao } = await import("./qualify.fila.js");
  const e = await enfileirarQualificacao(p, { organizationId: org.id, clientId: cli.id, leadIds: [lead.id] }, { config: CONFIG, enabled: () => true });
  assert.ok(e.ok && e.enfileirados === 1);
  const pedidos: AiRequest[] = [];
  const c = await rodarCicloQualificacao({
    db: p as never, key: KEY, allowed: async () => true, config: CONFIG, prazoAluguelMs: 600_000,
    enabled: () => true, contextEnabled: () => true, knowledgeEnabled: () => base.ligada, knowledgeMaxChars: base.maxChars ?? 900,
    run: async (req) => { pedidos.push(req); return { text: SAIDA, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: "m", costUsd: new Prisma.Decimal("0.00001") }; },
  });
  assert.equal(c.feito, 1, JSON.stringify(c));
  const sug = await p.aiSuggestion.findFirstOrThrow({ where: { clientId: cli.id, leadId: lead.id } });
  return { cli, its, pedidos, sug };
}

test("qualificação com a base: pedido com a base mascarada; input_summary com ids e versões, nunca o conteúdo", { skip }, async () => {
  const p = await db();
  const { SYSTEM_QUALIFICACAO_COM_BASE } = await import("./qualify.js");
  const { cli, its, pedidos, sug } = await qualificar(p, { ligada: true });
  assert.equal(pedidos.length, 1);
  const msg = pedidos[0].messages[0].content as string;
  assert.equal(pedidos[0].system, SYSTEM_QUALIFICACAO_COM_BASE);
  assert.ok(msg.includes("base_do_cliente") && msg.includes("Não prometer cura") && msg.includes("R$ 250"), msg);
  assert.ok(msg.indexOf("[B1] o que nunca prometer") < msg.indexOf("[B2] serviços") && msg.indexOf("[B2] serviços") < msg.indexOf("[B3] preços")
    && msg.indexOf("[B3] preços") < msg.indexOf("[B4] horários"), msg);
  for (const nunca of ["98765", "4321", "Texto desativado", "Item que o teto corta", "Basefinal", "R$ 200"]) assert.ok(!msg.includes(nunca), `pedido com ${nunca}`);
  assert.ok(msg.includes("[telefone]") && msg.includes("[1 itens da base omitidos pelo teto]"));
  assert.equal(pedidos[0].contextAudit!.baseItens, 4);
  const r = JSON.parse(sug.inputSummary);
  // Ordem do texto: nunca prometer, serviços, preços (v2, editado) e horários (cortado pelo teto de 900); "Fica de fora" ficou fora.
  const [preco, nunca, servicos, horarios] = its;
  assert.deepEqual(r.base.itens, [{ id: nunca.id, versao: 1 }, { id: servicos.id, versao: 1 }, { id: preco.id, versao: 2 }, { id: horarios.id, versao: 1 }]);
  assert.equal(r.base.cortado, horarios.id);
  assert.equal(r.base.omitidos, 1);
  assert.deepEqual(r.base.mascarados, { telefone: 1, email: 0, cpf: 0, sobrenome: 0 });
  assert.ok(r.campos.includes("base"));
  for (const nada of ["Consulta", "R$", "prometer", "Serviços", "Preço", "Nunca", "recepção", "98765"]) assert.ok(!sug.inputSummary.includes(nada), `input_summary com ${nada}`);
  // Os ids do resumo batem com o banco: id + versão identificam o texto que a IA viu (sem histórico, só a versão atual fica).
  for (const u of r.base.itens) {
    const k = await p.knowledgeItem.findFirstOrThrow({ where: { id: u.id, clientId: cli.id } });
    assert.equal(k.version, u.versao);
    assert.equal(k.isActive, true);
  }
});

test("qualificação com a chave da base desligada: nada da base sai e o resumo fica como antes", { skip }, async () => {
  const p = await db();
  const { SYSTEM_QUALIFICACAO } = await import("./qualify.js");
  const { pedidos, sug } = await qualificar(p, { ligada: false });
  const msg = pedidos[0].messages[0].content as string;
  assert.equal(pedidos[0].system, SYSTEM_QUALIFICACAO);
  assert.ok(!msg.includes("base_do_cliente") && !msg.includes("prometer") && !msg.includes("R$"), msg);
  assert.equal(pedidos[0].contextAudit!.baseItens, undefined);
  const r = JSON.parse(sug.inputSummary);
  assert.ok(!("base" in r) && !r.campos.includes("base"));
});

test("exclusão do cliente (6.10): o offboarding mantém a base (ERASE_EXEMPT) e o DELETE físico do cliente segue barrado", { skip }, async () => {
  const p = await db();
  const { eraseClientData } = await import("../crm/privacy.service.js");
  const cli: any = await f!.cliente();
  await f!.lead(cli, { name: "Alguém Apagavel" });
  const k = await item(p, cli, { kind: "HORARIOS", content: "Seg a sex." });
  await p.client.update({ where: { id: cli.id }, data: { status: "CANCELADO" } });
  const c = await eraseClientData(cli.id);
  assert.equal(c.leads, 1);
  assert.equal(await p.knowledgeItem.count({ where: { id: k.id } }), 1, "a base do cliente não é dado de titular");
  await assert.rejects(p.$executeRaw`DELETE FROM clients WHERE id = ${cli.id}`, /knowledge_items_client_id_organization_id_fkey|violates foreign key/);
  // Cancelado: a leitura do montador ainda acha os itens, mas a qualificação não chama a IA para cliente cancelado (6.5/1).
  const { criarItem, apagarItem } = await import("./knowledge.store.js");
  const novo = await criarItem(p, { organizationId: cli.organizationId, clientId: cli.id, userId: "ninguem" }, { title: "t", content: "c" });
  assert.ok(!novo.ok && novo.code === "CANCELADO");
  assert.deepEqual(await apagarItem(p, { organizationId: cli.organizationId, clientId: cli.id, id: k.id, version: 1 }), { ok: true });
});

test("R1: e-mail na borda do corte e compressão pela máscara: leitura -> montador -> pedido e resumo, corte real registrado, prévia igual", { skip }, async () => {
  const p = await db();
  const { carregarBaseParaContexto, listarBase } = await import("./knowledge.store.js");
  const { buildAiContext, montarBase, toAiRequest } = await import("./context.js");
  const { resumoEntrada } = await import("./qualify.js");
  const cli: any = await f!.cliente();
  // Caso da revisão: 20 e-mails longos e a restrição no fim. Inteiro, cabe em 500 depois da máscara.
  const email = `contato+${"a".repeat(48)}@${"b".repeat(50)}.com`;
  const conteudo = `${email}; `.repeat(20) + "Não prometer cura.";
  const k = await item(p, cli, { kind: "NUNCA_PROMETER", title: "Contatos", content: conteudo });
  const lidos = await carregarBaseParaContexto(p, { organizationId: cli.organizationId, clientId: cli.id });
  const lead = { id: "lead-r1", name: "Ana Teste", origin: "ADS" };
  const ctx = buildAiContext({ clientId: cli.id, lead, knowledge: { items: lidos, maxChars: 500 } }, { key: KEY, enabled: () => true });
  const req = toAiRequest(ctx, { organizationId: cli.organizationId, clientId: cli.id, system: "x", maxTokens: 10 });
  const msg = req.messages[0].content as string;
  assert.ok(!msg.includes("contato+") && !msg.includes("aaaa") && !msg.includes("bbbb"), `pedaço de e-mail no pedido: ${msg}`);
  assert.ok(msg.includes("Não prometer cura."), "a restrição do fim do item se perdeu");
  assert.equal(ctx.knowledge!.mascarados.email, 20);
  assert.deepEqual([ctx.knowledge!.cortado, ctx.knowledge!.omitidos], [null, 0]);
  // Item que continua grande depois da máscara: entra cortado, sem pedaço de e-mail, e o corte fica no resumo.
  const longo = await item(p, cli, { kind: "OUTROS", title: "Longo", content: `${"Atendimento humano. ".repeat(40)}${email} fim` });
  const lidos2 = await carregarBaseParaContexto(p, { organizationId: cli.organizationId, clientId: cli.id });
  const ctx2 = buildAiContext({ clientId: cli.id, lead, knowledge: { items: lidos2, maxChars: 600 } }, { key: KEY, enabled: () => true });
  assert.ok(!ctx2.text.includes("contato+") && !/a{10}/.test(ctx2.text));
  assert.equal(ctx2.knowledge!.cortado, longo.id);
  const resumo = JSON.parse(resumoEntrada(ctx2, { loteId: "l", jobId: "1" }));
  assert.deepEqual([resumo.base.cortado, resumo.base.omitidos, resumo.base.itens.map((i: any) => i.id)], [longo.id, 0, [k.id, longo.id]]);
  // A prévia da lista (conteúdo do Prisma) é igual ao uso real (conteúdo da leitura do montador).
  const ativos = (await listarBase(p, { organizationId: cli.organizationId, clientId: cli.id })).filter((i) => i.isActive);
  for (const teto of [500, 600, 900, 4000]) {
    assert.deepEqual(montarBase(ativos, teto).usage, montarBase(lidos2, teto).usage, `prévia diferente com teto ${teto}`);
  }
});
