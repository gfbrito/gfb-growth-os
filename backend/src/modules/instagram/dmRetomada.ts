/**
 * IG.dm: acordar o que a pausa da caixa de Direct segurou, sem segurar contato e execução juntos.
 *
 * A pausa grava `channel_contacts.human_takeover_until = PAUSA_ATE_RETOMAR` (2100-01-01T00:00:00Z). O executor
 * (automations/executor.ts) e a fila (instagram.send.ts) releem esse campo ao alugar a linha e, com a pausa ativa,
 * devolvem a linha com `next_run_at` / `next_attempt_at` = essa mesma data. Nenhum outro código grava essa data
 * (é um valor exato, o sentinela): linha com a data exatamente igual a ele só pode ter sido segurada pela pausa.
 *
 * - acordarLinha: um comando por linha (trava só aquela linha), com lock_timeout de 3 s e 2 tentativas; só mexe se
 *   a linha ainda estiver no sentinela e o contato não estiver pausado (nunca espera nem trava o contato).
 * - acordarSeguradas: o retomar (depois do commit do contato) percorre as linhas do contato em ordem de id.
 * - redeDeRetomadas: rede de segurança no ciclo do executor (registrada abaixo, o motor não importa instagram/) e no
 *   da fila (instagram.send.ts); acha linhas no sentinela cujo contato já não está pausado (o retomar falhou, pulou
 *   ou foi interrompido) e acorda uma a uma. É a garantia principal: só o ciclo que consome a linha precisa dela.
 */
import { logger } from "../../utils/logger.js";
import { registrarAntesDoCiclo } from "../automations/index.js";
import { PAUSA_ATE_RETOMAR } from "./dmRegras.js";

type Raw = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
};
type Db = Raw & { $transaction<R>(fn: (tx: Raw) => Promise<R>, opts?: unknown): Promise<R> };

export type Tabela = "automation_runs" | "instagram_outbox";
export const LOTE_REDE = 100;
const TENTATIVAS = 2;

/** Uma linha: antecipa para `agora` se ainda estiver no sentinela e o contato não estiver pausado. */
export async function acordarLinha(db: Db, tabela: Tabela, id: string, agora: Date): Promise<boolean> {
  for (let t = 1; ; t++) {
    try {
      return await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '3s'`);
        const n = tabela === "automation_runs"
          ? await tx.$executeRaw`
              UPDATE automation_runs r SET next_run_at = ${agora}, updated_at = ${agora}
              WHERE r.id = ${id} AND r.status = 'esperando' AND r.next_run_at = ${PAUSA_ATE_RETOMAR}
                AND NOT EXISTS (SELECT 1 FROM channel_contacts c WHERE c.id = r.channel_contact_id AND c.human_takeover_until > ${agora})`
          : await tx.$executeRaw`
              UPDATE instagram_outbox o SET next_attempt_at = ${agora}, updated_at = ${agora}
              WHERE o.id = ${id} AND o.status IN ('PENDING', 'RETRY') AND o.next_attempt_at = ${PAUSA_ATE_RETOMAR}
                AND NOT EXISTS (SELECT 1 FROM channel_contacts c WHERE c.id = o.channel_contact_id AND c.human_takeover_until > ${agora})`;
        return n > 0;
      });
    } catch (err) {
      if (t >= TENTATIVAS) throw err;
    }
  }
}

async function acordarIds(db: Db, tabela: Tabela, ids: string[], agora: Date): Promise<{ acordadas: number; falhas: number }> {
  let acordadas = 0;
  let falhas = 0;
  for (const id of ids) {
    try {
      if (await acordarLinha(db, tabela, id, agora)) acordadas++;
    } catch {
      falhas++; // fica para a rede de segurança
    }
  }
  return { acordadas, falhas };
}

/** Retomar (T2): as linhas seguradas do contato, uma por vez, em ordem de id. */
export async function acordarSeguradas(db: Db, contactId: string, agora: Date) {
  const runs = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM automation_runs WHERE channel_contact_id = ${contactId} AND status = 'esperando' AND next_run_at = ${PAUSA_ATE_RETOMAR}
    ORDER BY id`;
  const fila = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM instagram_outbox WHERE channel_contact_id = ${contactId} AND status IN ('PENDING', 'RETRY') AND next_attempt_at = ${PAUSA_ATE_RETOMAR}
    ORDER BY id`;
  const e = await acordarIds(db, "automation_runs", runs.map((x) => x.id), agora);
  const o = await acordarIds(db, "instagram_outbox", fila.map((x) => x.id), agora);
  return { execucoes: e.acordadas, envios: o.acordadas, falhas: e.falhas + o.falhas };
}

/** Rede de segurança: linhas no sentinela de contato já sem pausa (de qualquer cliente), até LOTE_REDE por ciclo. */
export async function redeDeRetomadas(db: Db, tabela: Tabela, agora: Date, lote = LOTE_REDE): Promise<{ acordadas: number; falhas: number }> {
  const ids = tabela === "automation_runs"
    ? await db.$queryRaw<Array<{ id: string }>>`
        SELECT r.id FROM automation_runs r JOIN channel_contacts c ON c.id = r.channel_contact_id
        WHERE r.status = 'esperando' AND r.next_run_at = ${PAUSA_ATE_RETOMAR}
          AND (c.human_takeover_until IS NULL OR c.human_takeover_until <= ${agora})
        ORDER BY r.id LIMIT ${lote}`
    : await db.$queryRaw<Array<{ id: string }>>`
        SELECT o.id FROM instagram_outbox o JOIN channel_contacts c ON c.id = o.channel_contact_id
        WHERE o.status IN ('PENDING', 'RETRY') AND o.next_attempt_at = ${PAUSA_ATE_RETOMAR}
          AND (c.human_takeover_until IS NULL OR c.human_takeover_until <= ${agora})
        ORDER BY o.id LIMIT ${lote}`;
  if (!ids.length) return { acordadas: 0, falhas: 0 };
  const r = await acordarIds(db, tabela, ids.map((x) => x.id), agora);
  if (r.acordadas || r.falhas) logger.info({ tipo: "instagram_dm_rede_retomadas", tabela, ...r }, "Caixa de Direct: rede de segurança acordou linhas da pausa");
  return r;
}

// Ciclo do executor: este módulo sobe com as rotas da caixa (dmCaixa) e com a fila do Instagram.
registrarAntesDoCiclo((db, agora) => redeDeRetomadas(db as unknown as Db, "automation_runs", agora));
