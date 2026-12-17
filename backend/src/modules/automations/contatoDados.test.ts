/**
 *   cd backend && node --import tsx --test src/modules/automations/contatoDados.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { lerLeadCondicao, type SqlContato } from "./contatoDados.js";

type Dados = { conv?: string[]; ads?: Array<{ id: string; stage: string; organic: boolean }>; crm?: Array<{ id: string; origin: string | null }> };
const fake = (d: Dados): SqlContato => ({
  $queryRaw: (async (q: TemplateStringsArray, ...v: unknown[]) => {
    const sql = q.join("?");
    if (sql.includes("FROM chat_conversations")) return [{ ids: d.conv ?? null }];
    const ids = v[1] as string[];
    if (sql.includes("FROM ads_leads")) return (d.ads ?? []).filter((l) => ids.includes(l.id));
    if (sql.includes("FROM leads l")) return (d.crm ?? []).filter((l) => ids.includes(l.id));
    throw new Error("SQL não esperado");
  }) as never,
});
const q = (extra: Partial<Parameters<typeof lerLeadCondicao>[1]> = {}) => ({ clientId: "c", accountId: "a", leadRef: null, contatoLead: null, externalId: "x", ...extra });

test("um lead em ads_leads: etapa e origem derivada", async () => {
  const r = await lerLeadCondicao(fake({ ads: [{ id: "A", stage: "VENDA", organic: true }] }), q({ leadRef: "A" }));
  assert.deepEqual(r, { etapa: "VENDA", origem: "ORGANIC" });
});

test("um lead do CRM: origem do enum e sem etapa; origem fora do enum vira null", async () => {
  assert.deepEqual(await lerLeadCondicao(fake({ crm: [{ id: "L", origin: "IMPORT" }] }), q({ contatoLead: "L" })), { etapa: null, origem: "IMPORT" });
  assert.deepEqual(await lerLeadCondicao(fake({ crm: [{ id: "L", origin: "XPTO" }] }), q({ contatoLead: "L" })), { etapa: null, origem: null });
});

test("ads_leads e leads com ids distintos, mesmo id nas duas tabelas, ou dois na mesma tabela = ambíguo (null)", async () => {
  const ads = [{ id: "A", stage: "QUALIFICADO", organic: false }];
  assert.equal(await lerLeadCondicao(fake({ ads, crm: [{ id: "L", origin: "ADS" }] }), q({ leadRef: "A", contatoLead: "L" })), null);
  assert.equal(await lerLeadCondicao(fake({ ads, crm: [{ id: "L", origin: null }] }), q({ leadRef: "A", contatoLead: "L" })), null);
  assert.equal(await lerLeadCondicao(fake({ ads: [...ads, { id: "B", stage: "NOVO", organic: false }] }), q({ leadRef: "A", contatoLead: "B" })), null);
  assert.equal(await lerLeadCondicao(fake({ ads, crm: [{ id: "A", origin: "ADS" }] }), q({ leadRef: "A" })), null);
});

test("lead da conversa (modelo Lead) divergente do lead da execução = ambíguo", async () => {
  const ads = [{ id: "A", stage: "QUALIFICADO", organic: false }];
  assert.equal(await lerLeadCondicao(fake({ ads, conv: ["L"], crm: [{ id: "L", origin: "MANUAL" }] }), q({ leadRef: "A" })), null);
  assert.deepEqual(await lerLeadCondicao(fake({ conv: ["L"], crm: [{ id: "L", origin: "MANUAL" }] }), q()), { etapa: null, origem: "MANUAL" });
});

test("referência que não existe no cliente: null", async () => {
  assert.equal(await lerLeadCondicao(fake({}), q({ leadRef: "Z" })), null);
});
