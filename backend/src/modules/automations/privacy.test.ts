/**
 * Handler privacy do motor com transação falsa (IG.4a-l): tabela ausente devolve zero sem erro.
 *   cd backend && node --import tsx --test src/modules/automations/privacy.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { automationsPrivacy, contactFilters, type PrivacyTx } from "./privacy.js";

/** Responde to_regclass conforme `existe`; registra o SQL de cada chamada. */
function txFalsa(existe: (tabela: string) => boolean, linhas: Record<string, unknown[]> = {}) {
  const sqls: string[] = [];
  const tx: PrivacyTx = {
    $queryRaw<T>(q: TemplateStringsArray, ...v: unknown[]) {
      const sql = q.join("?");
      sqls.push(sql);
      if (sql.includes("to_regclass")) return Promise.resolve([{ ok: existe(String(v[0]).replace("public.", "")) }] as T);
      const chave = Object.keys(linhas).find((k) => sql.includes(k));
      return Promise.resolve((chave ? linhas[chave] : []) as T);
    },
  };
  return { tx, sqls };
}

test("tabela ausente: eraseClient e eraseContact devolvem zero e não tocam em nada", async () => {
  const { tx, sqls } = txFalsa(() => false);
  assert.deepEqual(await automationsPrivacy.privacy.eraseClient(tx, "c1"), { runs: 0, steps: 0, replies: 0, clicks: 0 });
  assert.deepEqual(await automationsPrivacy.privacy.eraseContact(tx, "c1", { channel: "instagram", key: "123456" }), { runs: 0, steps: 0, replies: 0, clicks: 0 });
  assert.deepEqual(await automationsPrivacy.privacy.eraseContact(tx, "c1", { leadId: "l1" }), { runs: 0, steps: 0, replies: 0, clicks: 0 });
  assert.ok(sqls.every((s) => s.includes("to_regclass")), "rodou SQL além da guarda");
});

test("channel_contacts ausente com automation_runs presente: contato devolve zero", async () => {
  const { tx, sqls } = txFalsa((t) => t === "automation_runs");
  assert.deepEqual(await automationsPrivacy.privacy.eraseContact(tx, "c1", { leadId: "l1" }), { runs: 0, steps: 0, replies: 0, clicks: 0 });
  assert.ok(sqls.every((s) => s.includes("to_regclass")));
});

test("tabela presente: apaga as execuções e devolve as contagens", async () => {
  const { tx, sqls } = txFalsa(() => true, {
    "SELECT r.id": [{ id: "r1" }],
    "FROM automation_run_steps": [{ n: 2 }],
    "DELETE FROM automation_runs": [{ n: 1 }],
    "FROM automation_run_replies": [{ n: 3 }],
    "DELETE FROM automation_link_clicks": [{ n: 4 }],
  });
  assert.deepEqual(await automationsPrivacy.privacy.eraseContact(tx, "c1", { channel: "instagram", key: "123456" }), { runs: 1, steps: 2, replies: 3, clicks: 4 });
  assert.ok(sqls.some((s) => s.includes("DELETE FROM automation_runs")));
  // IG.7b/2: os cliques (FK RESTRICT) saem antes das execuções.
  assert.ok(sqls.findIndex((s) => s.includes("DELETE FROM automation_link_clicks")) < sqls.findIndex((s) => s.includes("DELETE FROM automation_runs")));
  assert.ok(!sqls.some((s) => /governance_events|automation_flows/.test(s)), "trilha ou fluxo tocados");
});

test("filtros do contato: IGSID, @usuario e Lead", () => {
  assert.deepEqual(contactFilters({ channel: "instagram", key: " 123456 " }), { leadId: null, channel: "instagram", externalId: "123456", username: null });
  assert.deepEqual(contactFilters({ channel: "instagram", key: "@Ana.B" }), { leadId: null, channel: "instagram", externalId: null, username: "ana.b" });
  assert.deepEqual(contactFilters({ leadId: "l1" }), { leadId: "l1", channel: null, externalId: null, username: null });
  assert.throws(() => contactFilters({ channel: "instagram", key: "@" }));
  assert.throws(() => contactFilters({ leadId: "" }));
});

test("descritor: nome e tabelas", () => {
  assert.equal(automationsPrivacy.name, "automations");
  assert.deepEqual([...automationsPrivacy.privacy.tables], ["automation_runs", "automation_run_steps", "automation_run_replies", "automation_link_clicks"]);
});
