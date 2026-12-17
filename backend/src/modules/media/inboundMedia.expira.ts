/**
 * 1.12-3: expiração da mídia recebida (D17, 90 dias). Apaga a linha de media_assets (source 'INBOUND',
 * expires_at < agora) e o arquivo, em lotes, dentro da limpeza diária (media.cleanup.ts).
 * - Linha primeiro, arquivo depois: se o unlink falhar, o arquivo vira órfão e a própria limpeza o apaga depois.
 * - Nunca apaga mídia de job em 'processando' (asset_id apontando para ela).
 * - Só roda com INBOUND_MEDIA_QUEUE_ENABLED=1.
 * - Lote travado com FOR UPDATE SKIP LOCKED: duas execuções não disputam a mesma linha.
 * Sem env.ts: o banco e o apagador de arquivo vêm por parâmetro.
 *
 * 2.5-m: FONTE DA VERDADE da regra e do contador da mídia recebida velha (D17). A guarda automática
 * (ops/guardaAutomatica.ts) e a limpeza diária (media.cleanup.ts) chamam ESTA função, nunca outra regra.
 * Regra: source INBOUND e (expires_at vencido OU created_at com mais de 90 dias), fora job 'processando'.
 * Quem executa: com GUARDA_AUTOMATICA_ENABLED=1 a guarda (e a limpeza pula este passo); sem ela, a
 * limpeza, com INBOUND_MEDIA_QUEUE_ENABLED=1. Assim um dia tem uma só passada e um só contador.
 * Modo 'simular' só conta (SELECT), não apaga linha nem arquivo. UPLOAD da biblioteca nunca entra.
 * Só toca arquivo de linha de media_assets (pronta): .part de media/.tmp e arquivo de job em andamento ficam.
 */
import { inboundMediaLigada } from "./inboundMedia.js";

export const LOTE_EXPIRA = 200;
export const MAX_LOTES_EXPIRA = 50;

export interface ConsultaExpira {
  $queryRaw<T = unknown>(q: TemplateStringsArray, ...v: unknown[]): Promise<T>;
}

export const MS_GUARDA = 90 * 24 * 3600_000;

export interface ResultadoExpira {
  linhas: number;
  arquivos: number;
  falhas: number;
}

export async function apagarMidiaRecebidaVencida(
  db: ConsultaExpira,
  agora: Date,
  apagarArquivo: (storagePath: string) => Promise<void>,
  opts: { lote?: number; maxLotes?: number; modo?: "apagar" | "simular"; ignorarChaveFila?: boolean } = {},
): Promise<ResultadoExpira> {
  const r: ResultadoExpira = { linhas: 0, arquivos: 0, falhas: 0 };
  if (!opts.ignorarChaveFila && !inboundMediaLigada()) return r;
  const velha = new Date(agora.getTime() - MS_GUARDA);
  if (opts.modo === "simular") {
    const c = await db.$queryRaw<Array<{ n: unknown }>>`
      SELECT COUNT(*)::int AS n FROM media_assets a
      WHERE a.source = 'INBOUND' AND ((a.expires_at IS NOT NULL AND a.expires_at < ${agora}) OR a.created_at < ${velha})
        AND NOT EXISTS (SELECT 1 FROM inbound_media_jobs j WHERE j.asset_id = a.id AND j.state = 'processando')`;
    r.linhas = Number(c[0]?.n ?? 0);
    return r;
  }
  const lote = opts.lote ?? LOTE_EXPIRA;
  for (let i = 0; i < (opts.maxLotes ?? MAX_LOTES_EXPIRA); i++) {
    const rows = await db.$queryRaw<Array<{ storage_path: string }>>`
      DELETE FROM media_assets WHERE id IN (
        SELECT a.id FROM media_assets a
        WHERE a.source = 'INBOUND' AND ((a.expires_at IS NOT NULL AND a.expires_at < ${agora}) OR a.created_at < ${velha})
          AND NOT EXISTS (SELECT 1 FROM inbound_media_jobs j WHERE j.asset_id = a.id AND j.state = 'processando')
        ORDER BY a.created_at, a.id
        LIMIT ${lote}
        FOR UPDATE OF a SKIP LOCKED)
      RETURNING storage_path`;
    r.linhas += rows.length;
    for (const row of rows) {
      try {
        await apagarArquivo(row.storage_path);
        r.arquivos++;
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "ENOENT") r.arquivos++;
        else r.falhas++;
      }
    }
    if (rows.length < lote) break;
  }
  return r;
}
