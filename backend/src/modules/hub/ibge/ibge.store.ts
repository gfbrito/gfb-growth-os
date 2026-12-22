/**
 * HUB.12: persistência e carga idempotente das tabelas IBGE lite (ibge_ufs, ibge_municipios, ibge_municipio_aliases).
 * Usa upsert em lotes com consultas parametrizadas (ON CONFLICT ... DO UPDATE).
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  criarIndiceIbge,
  type DadosIbge,
  type IbgeAliasRegistro,
  type IbgeMunicipioRegistro,
  type IbgeUfRegistro,
  type IndiceIbge,
  type MetodoAlias,
} from "./ibge.js";

export interface OpcoesCargaIbge {
  tamanhoLote?: number;
}

export interface ResultadoCargaIbge {
  ufsProcessadas: number;
  municipiosProcessados: number;
  aliasesProcessados: number;
  totaisNoBanco: {
    ufs: number;
    municipios: number;
    aliases: number;
  };
}

function fatiar<T>(itens: readonly T[], tamanho: number): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) {
    lotes.push(itens.slice(i, i + tamanho));
  }
  return lotes;
}

function deduplicarPorChave<T>(itens: readonly T[], chave: (item: T) => string): T[] {
  const mapa = new Map<string, T>();
  for (const item of itens) {
    mapa.set(chave(item), item);
  }
  return [...mapa.values()];
}

/**
 * Carrega UFs, municípios e aliases no Postgres de forma idempotente (upsert em lotes).
 * Rodar várias vezes com os mesmos dados mantém as mesmas contagens sem duplicar linhas.
 */
export async function carregarIbgeNoBanco(
  prisma: PrismaClient,
  dados: DadosIbge,
  opcoes: OpcoesCargaIbge = {}
): Promise<ResultadoCargaIbge> {
  const tamanhoLote = opcoes.tamanhoLote ?? 500;
  if (!Number.isInteger(tamanhoLote) || tamanhoLote < 1 || tamanhoLote > 2000) {
    throw new RangeError(`tamanhoLote inválido: ${tamanhoLote} (esperado inteiro entre 1 e 2000).`);
  }

  const ufs = deduplicarPorChave(dados.ufs, (u) => u.sigla);
  const municipios = deduplicarPorChave(dados.municipios, (m) => m.codigo);
  const aliases = deduplicarPorChave(dados.aliases, (a) => `${a.aliasNormalizado}:${a.municipioCodigo}`);

  const totaisNoBanco = await prisma.$transaction(
    async (tx) => {
      for (const lote of fatiar<IbgeUfRegistro>(ufs, tamanhoLote)) {
        const siglas = lote.map((u) => u.sigla);
        const codigos = lote.map((u) => u.codigo);
        const nomes = lote.map((u) => u.nome);
        const nomesNorm = lote.map((u) => u.nomeNormalizado);
        const regioes = lote.map((u) => u.regiao);

        await tx.$executeRaw`
          INSERT INTO "ibge_ufs" ("sigla", "codigo", "nome", "nome_normalizado", "regiao", "updated_at")
          SELECT s, c, n, nn, r, CURRENT_TIMESTAMP
          FROM unnest(${siglas}::text[], ${codigos}::text[], ${nomes}::text[], ${nomesNorm}::text[], ${regioes}::text[])
            AS t(s, c, n, nn, r)
          ON CONFLICT ("sigla") DO UPDATE SET
            "codigo" = EXCLUDED."codigo",
            "nome" = EXCLUDED."nome",
            "nome_normalizado" = EXCLUDED."nome_normalizado",
            "regiao" = EXCLUDED."regiao",
            "updated_at" = CURRENT_TIMESTAMP
        `;
      }

      for (const lote of fatiar<IbgeMunicipioRegistro>(municipios, tamanhoLote)) {
        const codigos = lote.map((m) => m.codigo);
        const nomes = lote.map((m) => m.nome);
        const nomesNorm = lote.map((m) => m.nomeNormalizado);
        const ufsCol = lote.map((m) => m.uf);
        const lats = lote.map((m) => m.latitude);
        const lngs = lote.map((m) => m.longitude);

        await tx.$executeRaw`
          INSERT INTO "ibge_municipios" ("codigo", "nome", "nome_normalizado", "uf", "latitude", "longitude", "updated_at")
          SELECT c, n, nn, u, lat, lng, CURRENT_TIMESTAMP
          FROM unnest(
            ${codigos}::text[],
            ${nomes}::text[],
            ${nomesNorm}::text[],
            ${ufsCol}::text[],
            ${lats}::double precision[],
            ${lngs}::double precision[]
          ) AS t(c, n, nn, u, lat, lng)
          ON CONFLICT ("codigo") DO UPDATE SET
            "nome" = EXCLUDED."nome",
            "nome_normalizado" = EXCLUDED."nome_normalizado",
            "uf" = EXCLUDED."uf",
            "latitude" = EXCLUDED."latitude",
            "longitude" = EXCLUDED."longitude",
            "updated_at" = CURRENT_TIMESTAMP
        `;
      }

      for (const lote of fatiar<IbgeAliasRegistro>(aliases, tamanhoLote)) {
        const ids = lote.map(() => randomUUID());
        const textos = lote.map((a) => a.alias);
        const textosNorm = lote.map((a) => a.aliasNormalizado);
        const munCodigos = lote.map((a) => a.municipioCodigo);
        const metodos = lote.map((a) => a.metodo);

        await tx.$executeRaw`
          INSERT INTO "ibge_municipio_aliases" ("id", "alias", "alias_normalizado", "municipio_codigo", "metodo", "created_at", "updated_at")
          SELECT i, a, an, mc, m, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
          FROM unnest(
            ${ids}::text[],
            ${textos}::text[],
            ${textosNorm}::text[],
            ${munCodigos}::text[],
            ${metodos}::text[]
          ) AS t(i, a, an, mc, m)
          ON CONFLICT ("alias_normalizado", "municipio_codigo") DO UPDATE SET
            "alias" = EXCLUDED."alias",
            "metodo" = EXCLUDED."metodo",
            "updated_at" = CURRENT_TIMESTAMP
        `;
      }

      const [totalUfs, totalMunicipios, totalAliases] = await Promise.all([
        tx.ibgeUf.count(),
        tx.ibgeMunicipio.count(),
        tx.ibgeMunicipioAlias.count(),
      ]);

      return { ufs: totalUfs, municipios: totalMunicipios, aliases: totalAliases };
    },
    { maxWait: 10_000, timeout: 60_000 }
  );

  return {
    ufsProcessadas: ufs.length,
    municipiosProcessados: municipios.length,
    aliasesProcessados: aliases.length,
    totaisNoBanco,
  };
}

/** Lê UFs, municípios e aliases persistidos no banco e monta um IndiceIbge em memória. */
export async function carregarIndiceIbgeDoBanco(prisma: PrismaClient): Promise<IndiceIbge> {
  const [ufs, municipios, aliases] = await Promise.all([
    prisma.ibgeUf.findMany({
      select: { codigo: true, sigla: true, nome: true, nomeNormalizado: true, regiao: true },
    }),
    prisma.ibgeMunicipio.findMany({
      select: { codigo: true, nome: true, nomeNormalizado: true, uf: true, latitude: true, longitude: true },
    }),
    prisma.ibgeMunicipioAlias.findMany({
      select: { alias: true, aliasNormalizado: true, municipioCodigo: true, metodo: true },
    }),
  ]);

  return criarIndiceIbge({
    ufs,
    municipios,
    aliases: aliases.map((a) => ({
      ...a,
      metodo: (a.metodo === "MANUAL" ? "MANUAL" : "ALIAS") as MetodoAlias,
    })),
  });
}
