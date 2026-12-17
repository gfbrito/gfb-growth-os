/**
 * 1.9/2: devolve a 'recebido' os itens de entrada do WhatsApp que a 1.9/1 deixou 'ignorado' com
 * last_error 'adiado:<tratamento>', quando o tratamento ficou pronto. Hoje 'adiado:echo' (1.9/2) e
 * 'adiado:status' (1.8a-status). 'adiado:optout' (1.10b-1: SAIR que chegou com as chaves desligadas) só
 * conta e volta com WHATSAPP_SUPPRESSIONS_ENABLED=1 (1.9-boot): com WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1 a
 * entrada pergunta (descadastroConfirmacao.ts), sem ela descadastra direto (optout.ts); sem
 * WHATSAPP_SUPPRESSIONS_ENABLED=1 voltaria só para ser adiado de novo. 'adiado:optout_mestre' (1.9-boot: SAIR no
 * número mestre sem a V3.17) só conta e volta com WHATSAPP_MASTER_REPLIES_ENABLED=1 (masterReplies.ts grava o
 * descadastro da organização, D28).
 * Sem corte de 23 h (1.9-boot, R1/R3): o SAIR que o ciclo não fecha por idade volta inteiro, até 14 dias:
 * 'adiado:optout' no descadastro direto (saidaSemPerguntaAtiva) e 'adiado:optout_mestre' (só volta com a V3.17,
 * e aí o ciclo também não o fecha por idade).
 *
 * Nada roda sozinho: só o script scripts/devolver-adiados.mjs chama, e por padrão só conta.
 * Devolver exige `esperado` igual à contagem do momento (como a 0.2); se mudou, nada muda.
 * Só volta item criado há menos de JANELA_DEVOLVER_MS (24 h do ciclo menos 1 h de margem): o ciclo
 * (inbound.cycle.ts, MAX_AGE_MS = 24 h) fecha como 'falhou', sem processar, o item 'recebido' mais velho que
 * isso e apaga o marcador. Os mais velhos, até 14 dias (retenção do item, plano 1.9c), só aparecem na
 * contagem como `velhos` e ficam intocados em 'ignorado' com o motivo adiado, para decisão.
 * Nunca lê nem devolve texto, telefone ou nome: só contagens e datas.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { saidaSemPerguntaAtiva, suppressionsEnabled } from "./optout.js";

export const JANELA_ADIADOS_MS = 14 * 24 * 3600_000;
export const IDADE_CICLO_MS = 24 * 3600_000;
/** Margem para o item não passar de 24 h entre a devolução e o ciclo. */
export const MARGEM_CICLO_MS = 3600_000;
export const JANELA_DEVOLVER_MS = IDADE_CICLO_MS - MARGEM_CICLO_MS;
/** Motivos que já têm tratamento pronto e podem voltar. */
export const MOTIVOS_DEVOLVIVEIS = ["adiado:echo", "adiado:status", "adiado:optout", "adiado:optout_mestre"] as const;

/** Mesmo teste de channels/masterReplies.ts (masterRepliesEnabled); lido aqui para o script não abrir o logger. */
function masterRepliesEnabled(): boolean {
  return process.env.WHATSAPP_MASTER_REPLIES_ENABLED === "1";
}

function motivoPronto(m: string): boolean {
  if (m === "adiado:optout") return suppressionsEnabled();
  if (m === "adiado:optout_mestre") return masterRepliesEnabled();
  return true;
}

/** Motivos que voltam sem o corte de 23 h (o ciclo não os fecha por idade). */
export function motivosSemCorte(): string[] {
  const out: string[] = [];
  if (saidaSemPerguntaAtiva()) out.push("adiado:optout");
  if (masterRepliesEnabled()) out.push("adiado:optout_mestre");
  return out;
}

/** Padrão: os que têm tratamento pronto agora. */
export function motivosPadrao(): string[] {
  return MOTIVOS_DEVOLVIVEIS.filter(motivoPronto);
}
export type MotivoDevolvivel = (typeof MOTIVOS_DEVOLVIVEIS)[number];

type Db = Pick<PrismaClient, "$queryRaw" | "$transaction">;

export interface ContagemAdiados {
  /** Os que voltam (criados há menos de JANELA_DEVOLVER_MS): é este número que vale para `esperado`. */
  total: number;
  /** Mais velhos que a janela, até 14 dias: não voltam (o ciclo os fecharia como 'falhou'). */
  velhos: number;
  /** Só dos que voltam. */
  porMotivo: Record<string, number>;
  maisAntigo: Date | null;
  maisNovo: Date | null;
}

export class ContagemAdiadosMudou extends Error {
  readonly code = "CONTAGEM_MUDOU";
  constructor(readonly atual: number, readonly esperado: number) {
    super("A contagem mudou: nada foi devolvido.");
  }
}

function validar(motivos: readonly string[]): string[] {
  if (!motivos.length) throw new Error("nenhum motivo");
  for (const m of motivos) {
    if (!(MOTIVOS_DEVOLVIVEIS as readonly string[]).includes(m) || !motivoPronto(m)) throw new Error(`motivo sem tratamento pronto: ${m}`);
  }
  return [...new Set(motivos)];
}

type Q = Pick<Prisma.TransactionClient, "$queryRaw">;

async function contar(q: Q, motivos: string[], agora: Date): Promise<ContagemAdiados> {
  const desde = new Date(agora.getTime() - JANELA_ADIADOS_MS);
  const limite = new Date(agora.getTime() - JANELA_DEVOLVER_MS);
  const semCorte = motivosSemCorte();
  // Volta: criado depois do corte de 23 h, ou motivo sem corte (dentro dos 14 dias).
  const linhas = await q.$queryRaw<Array<{ motivo: string; n: bigint; velhos: bigint; min: Date | null; max: Date | null }>>`
    WITH x AS (
      SELECT last_error, created_at, (created_at >= ${limite} OR last_error = ANY(${semCorte})) AS volta
      FROM inbound_items
      WHERE channel = 'whatsapp' AND state = 'ignorado' AND last_error = ANY(${motivos}) AND created_at >= ${desde})
    SELECT last_error AS motivo, count(*) FILTER (WHERE volta) AS n, count(*) FILTER (WHERE NOT volta) AS velhos,
      min(created_at) FILTER (WHERE volta) AS min, max(created_at) FILTER (WHERE volta) AS max
    FROM x GROUP BY last_error`;
  const c: ContagemAdiados = { total: 0, velhos: 0, porMotivo: {}, maisAntigo: null, maisNovo: null };
  for (const l of linhas) {
    c.total += Number(l.n);
    c.velhos += Number(l.velhos);
    if (Number(l.n)) c.porMotivo[l.motivo] = Number(l.n);
    if (l.min && (!c.maisAntigo || l.min < c.maisAntigo)) c.maisAntigo = l.min;
    if (l.max && (!c.maisNovo || l.max > c.maisNovo)) c.maisNovo = l.max;
  }
  return c;
}

/** Só conta; não grava. */
export async function contarAdiados(db: Pick<PrismaClient, "$queryRaw">, motivos: readonly string[] = motivosPadrao(), agora = new Date()): Promise<ContagemAdiados> {
  return contar(db, validar(motivos), agora);
}

/**
 * Devolve a 'recebido' (attempts 0, sem aluguel, sem last_error) os itens criados há menos de
 * JANELA_DEVOLVER_MS (ou, nos motivos sem corte, há menos de 14 dias), numa transação. `esperado` tem de ser igual a `total` da contagem do momento.
 */
export async function devolverAdiados(
  db: Db,
  o: { esperado: number; motivos?: readonly string[]; agora?: Date },
): Promise<{ devolvidos: number }> {
  const motivos = validar(o.motivos ?? motivosPadrao());
  const agora = o.agora ?? new Date();
  const limite = new Date(agora.getTime() - JANELA_DEVOLVER_MS);
  const desde = new Date(agora.getTime() - JANELA_ADIADOS_MS);
  const semCorte = motivosSemCorte();
  return db.$transaction(async (tx) => {
    // Trava as linhas antes de contar: um ciclo ou outro script não muda a contagem no meio.
    const ids = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM inbound_items
      WHERE channel = 'whatsapp' AND state = 'ignorado' AND last_error = ANY(${motivos}) AND created_at >= ${desde}
        AND (created_at >= ${limite} OR last_error = ANY(${semCorte}))
      FOR UPDATE`;
    if (ids.length !== o.esperado) throw new ContagemAdiadosMudou(ids.length, o.esperado);
    if (!ids.length) return { devolvidos: 0 };
    const n = await tx.$executeRaw`
      UPDATE inbound_items SET state = 'recebido', attempts = 0, locked_until = NULL, last_error = NULL, updated_at = ${agora}
      WHERE id = ANY(${ids.map((r) => r.id)}) AND state = 'ignorado' AND last_error = ANY(${motivos})`;
    return { devolvidos: n };
  });
}
