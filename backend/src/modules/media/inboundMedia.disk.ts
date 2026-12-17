/**
 * 1.12: destino em disco da mídia recebida, no mesmo armazenamento da biblioteca de mídia
 * (STORAGE_LOCAL_PATH/media). Parcial em media/.tmp/<id>.part; o final é media/<clientId>/<assetId>.<ext>,
 * a mesma pasta por cliente da biblioteca, então a limpeza diária (media.cleanup.ts) já enxerga o arquivo.
 * A raiz vem de quem chama (mediaRoot()), para este arquivo não carregar env.ts.
 *
 * O parcial abre com O_CREAT|O_EXCL|O_NOFOLLOW (nunca segue link nem reaproveita um .part que já exista);
 * o nome do parcial é único por tentativa (inj_<job>_<tentativa>, ver inboundMedia.fila.ts), e a limpeza
 * diária (media.cleanup.ts) não apaga o parcial de job em 'processando'. O assetId é novo a cada tentativa,
 * então o rename final não sobrescreve arquivo de outra mídia.
 */
import { constants } from "node:fs";
import { mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { assetRelativePath, isSafeId, resolveInsideRoot, uploadTempRelativePath } from "./media.validation.js";
import type { DestinoMidia, TipoRecebido } from "./inboundMedia.js";

const ABRIR_PARCIAL = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

export interface DestinoDisco extends DestinoMidia {
  /** Caminho relativo final (media/<clientId>/<assetId>.<ext>), depois de concluir. */
  caminho(): string | null;
}

export function destinoEmDisco(raiz: string, clientId: string, assetId: string, parcialId: string = `in_${assetId}`): DestinoDisco {
  if (!isSafeId(clientId) || !isSafeId(assetId) || !isSafeId(parcialId)) throw new Error("Caminho de mídia inválido");
  const parcial = resolveInsideRoot(raiz, uploadTempRelativePath(parcialId));
  let fh: FileHandle | null = null;
  let final: string | null = null;
  /** Só apaga o parcial que este destino criou (O_EXCL falhou = o arquivo é de outro). */
  let criou = false;

  const fechar = async () => {
    const f = fh;
    fh = null;
    if (f) await f.close().catch(() => undefined);
  };

  return {
    async escrever(pedaco) {
      if (!fh) {
        await mkdir(path.dirname(parcial), { recursive: true });
        fh = await open(parcial, ABRIR_PARCIAL, 0o600);
        criou = true;
      }
      let feito = 0;
      while (feito < pedaco.length) {
        const { bytesWritten } = await fh.write(pedaco, feito, pedaco.length - feito);
        feito += bytesWritten;
      }
    },
    async abortar() {
      await fechar();
      if (criou) await rm(parcial, { force: true });
    },
    async concluir(tipo: TipoRecebido) {
      if (!fh) throw new Error("nada gravado");
      await fh.sync();
      await fechar();
      const rel = assetRelativePath(clientId, assetId, tipo.ext);
      const abs = resolveInsideRoot(raiz, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      await rename(parcial, abs);
      final = rel;
    },
    caminho: () => final,
  };
}
