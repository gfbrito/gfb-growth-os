/**
 * 4.4: a cópia das etapas no motor bate com o funil, e as portas ficam registradas no boot.
 *   cd backend && node --import tsx --test src/boot/automationPorts.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

// 4.4: nós mover_etapa e criar_tarefa só existem com a chave; cada arquivo de teste roda no seu processo.
process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { ETAPAS_FUNIL } = await import("../modules/automations/graph.js");
const { LEAD_STAGES } = await import("../modules/traffic/traffic.stages.js");
const { applyEffect, limparPortasEfeito } = await import("../modules/automations/efeito.js");
const { registrarPortasAutomacao } = await import("./automationPorts.js");

test("ETAPAS_FUNIL = etapas do funil menos DESQUALIFICADO (pede motivo)", () => {
  assert.deepEqual([...ETAPAS_FUNIL], LEAD_STAGES.filter((s) => s !== "DESQUALIFICADO"));
});

test("sem registro a porta falta; com registrarPortasAutomacao, mover etapa inválida não chega ao funil", async () => {
  limparPortasEfeito();
  const tx = { $executeRaw: async () => 1, $queryRaw: async () => [] } as never;
  const run = { id: "r", clientId: "c", organizationId: "o", channelAccountId: "a", channelContactId: "ct", mode: "real", canal: "whatsapp", leadRef: "L" } as const;
  const e = { chave: "k", nodeId: "n", passagem: 1, tipo: "mover_etapa", etapa: "DESQUALIFICADO" } as const;
  await assert.rejects(applyEffect(tx, run, e, { agora: new Date(0), commentId: null, expiresAt: new Date(0), atrasoMs: () => 0 }), /porta do efeito não registrada: moverEtapa/);
  registrarPortasAutomacao();
  const sqls: string[] = [];
  const tx2 = { $executeRaw: async (s: TemplateStringsArray, ...v: unknown[]) => { sqls.push(s.join("?") + JSON.stringify(v)); return 1; }, $queryRaw: async () => [] } as never;
  assert.equal(await applyEffect(tx2, run, e, { agora: new Date(0), commentId: null, expiresAt: new Date(0), atrasoMs: () => 0 }), 1);
  assert.match(sqls[1], /etapa inválida/);
  limparPortasEfeito();
});
