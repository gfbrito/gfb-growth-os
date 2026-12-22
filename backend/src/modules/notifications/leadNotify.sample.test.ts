/**
 * FIX-lead-cliente (R1): prévia e envio de teste do aviso nunca usam lead real.
 *   cd backend && node --import tsx --test src/modules/notifications/leadNotify.sample.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { prisma } = await import("../../services/db.js");
const admin = await import("./leadNotify.admin.routes.js");

/** Troca toda leitura de ads_leads (Prisma e SQL) por uma que registra e devolve dado real de outro cliente. */
function spyAdsLeads() {
  const p = prisma as unknown as Record<string, any>;
  const real = {
    clientId: "B", id: "999", formId: "F1", name: "Maria Real", email: "maria@real.com", phone: "+5571988887777", createdTime: new Date(),
    campaignName: "Campanha A", adsetName: null, adName: "Anúncio de A", platform: "fb", isOrganic: false,
    fieldData: [{ name: "cidade", values: ["Salvador"] }, { name: "full_name", values: ["Maria Real"] }],
  };
  const reads: string[] = [];
  const orig = { lead: { ...p.adsLead }, q: p.$queryRaw, qu: p.$queryRawUnsafe, form: p.adsLeadForm.findUnique };
  for (const k of ["findFirst", "findMany", "findUnique", "groupBy", "count", "aggregate"]) p.adsLead[k] = async () => (reads.push(`adsLead.${k}`), k === "findMany" ? [real] : real);
  p.$queryRaw = async () => (reads.push("$queryRaw"), [{ k: "cidade", sample: "Salvador" }]);
  p.$queryRawUnsafe = async () => (reads.push("$queryRawUnsafe"), [{ k: "cidade", sample: "Salvador" }]);
  p.adsLeadForm.findUnique = async () => ({ pageId: "111" });
  return {
    reads,
    restore: () => {
      Object.assign(p.adsLead, orig.lead);
      p.$queryRaw = orig.q;
      p.$queryRawUnsafe = orig.qu;
      p.adsLeadForm.findUnique = orig.form;
    },
  };
}

test("R1/V2-3a: amostra do aviso não lê linha nenhuma de ads_leads; perguntas vêm da definição do formulário", async () => {
  const spy = spyAdsLeads();
  try {
    const graph: string[] = [];
    const { formQuestions } = await import("./leadNotify.js");
    const questions = (c: string, f: string) =>
      formQuestions(c, f, async (cc, pg, ff) => (graph.push(`${cc}:${pg}:${ff}`), { questions: [{ key: "cidade" }, { key: "email" }, { key: "renda" }] }));
    const s = await (admin as any).sampleLead("B", { id: "F1", name: "Form" }, questions);
    const txt = JSON.stringify(s);
    for (const pii of ["Maria Real", "maria@real.com", "88887777", "Salvador", "Anúncio de A"]) assert.ok(!txt.includes(pii), `amostra leva ${pii}`);
    assert.equal(s.real, false);
    assert.deepEqual(s.formQuestions, ["cidade", "renda"], "perguntas do formulário (sem as de contato)");
    assert.deepEqual(graph, ["B:111:F1"]);
    assert.deepEqual(spy.reads, [], "a amostra leu ads_leads");
  } finally {
    spy.restore();
  }
});

test("V2-3a: perguntas da tela de configuração não trazem resposta de lead real (nem leem ads_leads)", async () => {
  const spy = spyAdsLeads();
  try {
    const { formQuestions } = await import("./leadNotify.js");
    const q = await formQuestions("B", "F1", async () => ({ questions: [{ key: "cidade" }, { key: "full_name" }] }));
    assert.deepEqual(q, [{ key: "cidade", sample: null }]);
    assert.deepEqual(spy.reads, []);
    // Graph fora: lista vazia, sem cair em linha real
    assert.deepEqual(await formQuestions("B", "F1", async () => { throw new Error("graph"); }), []);
    assert.deepEqual(spy.reads, []);
  } finally {
    spy.restore();
  }
});
