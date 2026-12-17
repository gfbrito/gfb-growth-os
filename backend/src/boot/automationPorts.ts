/**
 * Portas dos passos do motor (4.4): o motor não importa whatsapp, traffic nem tasks; aqui ele
 * recebe as funções que gravam na transação do passo. Chamada por bootModules.
 * Só imports sem efeito no topo (nada de banco nem config/env.ts): boot/modules.ts carrega este
 * arquivo e o registry.test roda sem variáveis de ambiente. Funil, tarefas e fila do WhatsApp entram
 * por import dinâmico na primeira chamada de cada porta. 4.10: modelo do WhatsApp (conferir e enfileirar).
 */
import type { Prisma } from "@prisma/client";
import { AUTOR_SISTEMA } from "../modules/automations/chave.js";
import { ETAPAS_FUNIL } from "../modules/automations/graph.js";
import { registrarPortasEfeito } from "../modules/automations/portas.js";

/** DECISAO PROVISÓRIA (4.4): autor da mudança de etapa e prioridade da tarefa do passo. */
export const AUTOR_AUTOMACAO = { userId: AUTOR_SISTEMA, userName: "Sistema" } as const;
export const PRIORIDADE_TAREFA = "NORMAL" as const;

// O executor passa a transação inteira do Prisma; o tipo do motor só enxerga o SQL cru.
const comoTx = (tx: unknown) => tx as Prisma.TransactionClient;

export function registrarPortasAutomacao(): void {
  registrarPortasEfeito({
    async enfileirarWhatsApp(tx, p) {
      const { enfileirarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
      return enfileirarAutomacao(tx, p);
    },
    // 4.10: passo de modelo (só chamado com AUTOMATION_WHATSAPP_TEMPLATES_ENABLED=1).
    async enfileirarModeloWhatsApp(tx, p) {
      const { enfileirarModeloAutomacao } = await import("../modules/whatsapp/automationTemplate.js");
      return enfileirarModeloAutomacao(comoTx(tx), p);
    },
    async conferirModeloWhatsApp(tx, p) {
      const { conferirModeloAutomacao } = await import("../modules/whatsapp/automationTemplate.js");
      return conferirModeloAutomacao(comoTx(tx), p);
    },
    async moverEtapa(tx, p) {
      if (!(ETAPAS_FUNIL as readonly string[]).includes(p.etapa)) return "etapa inválida";
      const { isLeadStage } = await import("../modules/traffic/traffic.stages.js");
      if (!isLeadStage(p.etapa)) return "etapa inválida";
      const { aplicarMudancaTx } = await import("../modules/traffic/traffic.pipeline.js");
      // Como a mudança em lote: sem valor e sem correção. A venda pendente no CRM fica para
      // reprocessarCrmPendentes (o lead fica marcado), porque aqui não há depois do commit.
      const r = await aplicarMudancaTx(comoTx(tx), p.clientId, p.leadId, { etapa: p.etapa, motivo: null, nota: null, valor: undefined },
        { ...AUTOR_AUTOMACAO, moeda: "BRL", lote: true, agora: p.agora });
      return r.resultado;
    },
    async criarTarefa(tx, p) {
      const { ensureSystemTaskTx } = await import("../modules/tasks/systemTasks.service.js");
      await ensureSystemTaskTx(comoTx(tx), {
        clientId: p.clientId, organizationId: p.organizationId, sourceRef: p.sourceRef,
        title: p.titulo, area: "AUTOMATION", priority: PRIORIDADE_TAREFA,
      });
    },
  });
}
