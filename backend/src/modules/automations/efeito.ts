/**
 * Ponto único de efeito do motor (IG.8/b, L514). Só grava, dentro da transação do passo; rede
 * fica para depois do commit (L662). Fora de `real` o efeito vira só um passo `simulated = true`.
 */
import { genId } from "../../services/db.js";
import type { Efeito } from "./engine.js";
import type { Sql } from "./executor.js";
import type { SideEffect } from "./graph.js";

export const MODOS = ["simulacao", "sem_envio", "real"] as const;
export type ModoExecucao = (typeof MODOS)[number];

export const CATEGORIA_POR_EFEITO = {
  enviar: "envio",
  etiqueta: "contato",
  campo: "contato",
  humano: "atendimento",
  iniciar_lead: "crm",
} as const satisfies Record<Efeito["tipo"], Exclude<SideEffect, "nenhum">>;

export interface RunEfeito {
  id: string;
  clientId: string;
  organizationId: string;
  channelAccountId: string;
  channelContactId: string;
  mode: ModoExecucao;
}

export interface ContextoEfeito {
  agora: Date;
  commentId: string | null;
  expiresAt: Date;
  atrasoMs: () => number;
}

export function modoValido(m: unknown): m is ModoExecucao {
  return typeof m === "string" && (MODOS as readonly string[]).includes(m);
}

/** Devolve quantos passos novos gravou (0 quando a chave já existia). */
export async function applyEffect(tx: Sql, run: RunEfeito, efeito: Efeito, ctx: ContextoEfeito): Promise<number> {
  if (!Object.hasOwn(CATEGORIA_POR_EFEITO, efeito.tipo)) throw new Error(`efeito desconhecido: ${String(efeito.tipo)}`);
  if (!modoValido(run.mode)) throw new Error(`modo de execução desconhecido: ${String(run.mode)}`);
  if (run.mode !== "real") return gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: true });

  switch (efeito.tipo) {
    case "enviar": {
      const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "aguardando", simulado: false });
      if (n > 0) await enfileirar(tx, run, efeito, ctx);
      return n;
    }
    // IG.4b: a escrita de etiqueta e campo no contato entra aqui.
    case "etiqueta":
    case "campo":
    case "humano":
    case "iniciar_lead":
      return gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false });
    default: {
      const nunca: never = efeito;
      throw new Error(`efeito desconhecido: ${String((nunca as { tipo?: unknown }).tipo)}`);
    }
  }
}

async function gravarPasso(tx: Sql, run: RunEfeito, e: Efeito, agora: Date, p: { estado: "feito" | "aguardando"; simulado: boolean }): Promise<number> {
  const { chave, ...efeito } = e;
  return tx.$executeRaw`
    INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect, done_at, simulated, updated_at)
    VALUES (${run.id}, ${run.clientId}, ${run.organizationId}, ${e.nodeId}, ${e.passagem}, ${chave},
      ${p.estado}, ${JSON.stringify(efeito)}::jsonb, ${p.estado === "feito" ? agora : null}::timestamptz, ${p.simulado}, ${agora})
    ON CONFLICT (idempotency_key) DO NOTHING`;
}

/** Fila do Instagram (IG.6/a) com `e.chave` (stepKey) como `source_id`. */
async function enfileirar(tx: Sql, run: RunEfeito, e: Extract<Efeito, { tipo: "enviar" }>, ctx: ContextoEfeito): Promise<void> {
  const { agora, commentId, expiresAt } = ctx;
  const nextAttemptAt = new Date(agora.getTime() + Math.max(0, ctx.atrasoMs()));
  const enfileirados = await tx.$executeRaw`
    INSERT INTO instagram_outbox (
      id, client_id, channel_account_id, channel_contact_id, source_type, source_id,
      comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at
    ) VALUES (
      ${genId("igo")}, ${run.clientId}, ${run.channelAccountId}, ${run.channelContactId},
      'AUTOMATION', ${e.chave}, ${commentId}, ${e.texto},
      'PENDING', ${nextAttemptAt}, ${expiresAt}, ${agora}, ${agora}
    )
    ON CONFLICT DO NOTHING`;
  if (!enfileirados && commentId) {
    await tx.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at)
      VALUES (${genId("igo")}, ${run.clientId}, ${run.channelAccountId}, ${run.channelContactId}, 'AUTOMATION', ${e.chave}, NULL, ${e.texto}, 'PENDING', ${nextAttemptAt}, ${expiresAt}, ${agora}, ${agora}) ON CONFLICT (source_id) DO NOTHING`;
  }
}
