/**
 * 0.2: mensagens de chat sem conversa (chat_messages.conversation_id sem chave estrangeira).
 * Órfã = linha de chat_messages sem linha em chat_conversations com o mesmo id.
 * Só SQL cru; quem chama passa o PrismaClient (o script só precisa de DATABASE_URL).
 *
 * D20 provisória: contar não grava. Apagar exige `esperado` igual à contagem do momento; se mudou, nada é apagado.
 * Apaga em lotes por id, cada lote numa transação curta com lock_timeout; nunca passa de `esperado` linhas.
 * Nunca devolve texto de mensagem: só contagens, datas e o id da conversa cortado em 8 caracteres.
 */
import type { PrismaClient, Prisma } from "@prisma/client";

export const LOTE_PADRAO = 1000;
export const LOTE_MAXIMO = 10_000;
export const LOCK_TIMEOUT = "3s";
const TOPO = 20;

const tamanho = (lote?: number) => (lote && Number.isInteger(lote) && lote > 0 ? Math.min(lote, LOTE_MAXIMO) : LOTE_PADRAO);

export interface ContagemOrfas {
  total: number;
  maisAntiga: Date | null;
  maisNova: Date | null;
  /** As 20 conversas com mais órfãs; id cortado nos 8 primeiros caracteres. */
  porConversa: Array<{ conversa: string; n: number }>;
}

export interface OpcoesApagar {
  /** Contagem que o dono viu. Obrigatória. */
  esperado: number;
  lote?: number;
  /** Pausa entre lotes, dada por quem chama (o script usa 200 ms). */
  pausar?: () => Promise<void>;
}

export interface ResultadoApagar {
  antes: number;
  apagadas: number;
  /** Linhas cujo lote não pegou a trava em LOCK_TIMEOUT: ficaram; rode de novo. */
  travados: number;
  depois: number;
  porLote: number[];
}

export class ContagemMudou extends Error {
  readonly code = "CONTAGEM_MUDOU";
  constructor(readonly atual: number | null, readonly esperado: number | undefined) {
    super("A contagem mudou: nada foi apagado.");
  }
}

/** Código SQLSTATE do erro do Postgres, como o Prisma entrega no SQL cru (P2010 com meta.code) ou direto. */
function codigoPg(e: unknown): string | null {
  const o = e as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null;
  if (!o || typeof o !== "object") return null;
  if (typeof o.meta?.code === "string") return o.meta.code;
  if (typeof o.code === "string" && /^[0-9A-Z]{5}$/.test(o.code) && !/^P[1-9]/.test(o.code)) return o.code;
  const m = typeof o.message === "string" ? /Code: `([0-9A-Z]{5})`/.exec(o.message) : null;
  return m ? m[1] : null;
}

/** Transação só de leitura e curta. */
function ler<R>(db: PrismaClient, f: (tx: Prisma.TransactionClient) => Promise<R>): Promise<R> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '60s'");
      return f(tx);
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}

async function total(tx: Prisma.TransactionClient): Promise<number> {
  const [{ n }] = await tx.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM chat_messages m
    WHERE NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.id = m.conversation_id)`;
  return Number(n);
}

export function contarOrfas(db: PrismaClient): Promise<ContagemOrfas> {
  return ler(db, async (tx) => {
    const [r] = await tx.$queryRaw<Array<{ n: bigint; antiga: Date | null; nova: Date | null }>>`
      SELECT count(*) AS n, min(m.created_at) AS antiga, max(m.created_at) AS nova FROM chat_messages m
      WHERE NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.id = m.conversation_id)`;
    const topo = await tx.$queryRaw<Array<{ conversa: string; n: bigint }>>`
      SELECT left(m.conversation_id, 8) AS conversa, count(*) AS n FROM chat_messages m
      WHERE NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.id = m.conversation_id)
      GROUP BY m.conversation_id ORDER BY n DESC, m.conversation_id LIMIT ${TOPO}`;
    return {
      total: Number(r.n),
      maisAntiga: r.antiga,
      maisNova: r.nova,
      porConversa: topo.map((x) => ({ conversa: x.conversa, n: Number(x.n) })),
    };
  });
}

export async function apagarOrfas(db: PrismaClient, opts: OpcoesApagar): Promise<ResultadoApagar> {
  const esperado = opts?.esperado;
  if (typeof esperado !== "number" || !Number.isSafeInteger(esperado) || esperado < 0) throw new ContagemMudou(null, esperado);
  const antes = await ler(db, total);
  if (antes !== esperado) throw new ContagemMudou(antes, esperado);

  const lote = tamanho(opts.lote);
  const pausar = opts.pausar ?? (async () => {});
  const r: ResultadoApagar = { antes, apagadas: 0, travados: 0, depois: 0, porLote: [] };
  let cursor = "";
  // Teto em `esperado`: órfã que surgiu depois da contagem fica para a próxima rodada.
  let resta = esperado;
  while (resta > 0) {
    const n = Math.min(lote, resta);
    const ids = (
      await ler(db, (tx) => tx.$queryRaw<Array<{ id: string }>>`
        SELECT m.id FROM chat_messages m
        WHERE m.id > ${cursor} AND NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.id = m.conversation_id)
        ORDER BY m.id LIMIT ${n}`)
    ).map((x) => x.id);
    if (!ids.length) break;
    if (r.porLote.length) await pausar();
    cursor = ids[ids.length - 1];
    resta -= ids.length;
    try {
      // NOT EXISTS de novo: a conversa pode ter voltado entre a leitura e o DELETE.
      const apagou = await db.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
          return tx.$executeRaw`
            DELETE FROM chat_messages WHERE id IN (
              SELECT m.id FROM chat_messages m
              WHERE m.id = ANY(${ids}::text[])
                AND NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.id = m.conversation_id))`;
        },
        { timeout: 60_000, maxWait: 10_000 },
      );
      r.porLote.push(apagou);
      r.apagadas += apagou;
    } catch (e) {
      if (codigoPg(e) !== "55P03") throw e;
      r.travados += ids.length;
      r.porLote.push(0);
    }
    if (ids.length < n) break;
  }
  r.depois = await ler(db, total);
  return r;
}
