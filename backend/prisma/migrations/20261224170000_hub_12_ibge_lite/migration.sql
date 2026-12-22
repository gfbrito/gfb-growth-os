SET lock_timeout = '3s';

-- HUB.12: IBGE lite — tabelas de referência de UFs, municípios (com centroide) e aliases.
-- Tabelas novas e vazias; compatível com N-1 (docs/MIGRACOES.md). A carga idempotente é feita fora da migração
-- por backend/scripts/ibge-carga.mjs.
-- Volta manual transacional: docs/SQL_MANUAL.md, seção HUB.12.

CREATE TABLE "ibge_ufs" (
    "sigla" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "nome_normalizado" TEXT NOT NULL,
    "regiao" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ibge_ufs_pkey" PRIMARY KEY ("sigla")
);

CREATE TABLE "ibge_municipios" (
    "codigo" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "nome_normalizado" TEXT NOT NULL,
    "uf" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ibge_municipios_pkey" PRIMARY KEY ("codigo")
);

CREATE TABLE "ibge_municipio_aliases" (
    "id" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "alias_normalizado" TEXT NOT NULL,
    "municipio_codigo" TEXT NOT NULL,
    "metodo" TEXT NOT NULL DEFAULT 'ALIAS',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ibge_municipio_aliases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ibge_ufs_codigo_key" ON "ibge_ufs"("codigo");

CREATE UNIQUE INDEX "ibge_municipios_uf_nome_norm_key" ON "ibge_municipios"("uf", "nome_normalizado");

CREATE INDEX "ibge_municipios_nome_norm_idx" ON "ibge_municipios"("nome_normalizado");

CREATE UNIQUE INDEX "ibge_municipio_aliases_norm_municipio_key" ON "ibge_municipio_aliases"("alias_normalizado", "municipio_codigo");

CREATE INDEX "ibge_municipio_aliases_norm_idx" ON "ibge_municipio_aliases"("alias_normalizado");

CREATE INDEX "ibge_municipio_aliases_municipio_codigo_idx" ON "ibge_municipio_aliases"("municipio_codigo");

ALTER TABLE "ibge_municipios" ADD CONSTRAINT "ibge_municipios_uf_fkey"
    FOREIGN KEY ("uf") REFERENCES "ibge_ufs"("sigla") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ibge_municipio_aliases" ADD CONSTRAINT "ibge_municipio_aliases_municipio_codigo_fkey"
    FOREIGN KEY ("municipio_codigo") REFERENCES "ibge_municipios"("codigo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "ibge_ufs" ADD CONSTRAINT "ibge_ufs_sigla_chk" CHECK ("sigla" ~ '^[A-Z]{2}$');
ALTER TABLE "ibge_ufs" ADD CONSTRAINT "ibge_ufs_codigo_chk" CHECK ("codigo" ~ '^[0-9]{2}$');
ALTER TABLE "ibge_municipios" ADD CONSTRAINT "ibge_municipios_codigo_chk" CHECK ("codigo" ~ '^[0-9]{7}$');
ALTER TABLE "ibge_municipios" ADD CONSTRAINT "ibge_municipios_lat_chk" CHECK ("latitude" BETWEEN -90 AND 90);
ALTER TABLE "ibge_municipios" ADD CONSTRAINT "ibge_municipios_lng_chk" CHECK ("longitude" BETWEEN -180 AND 180);
ALTER TABLE "ibge_municipio_aliases" ADD CONSTRAINT "ibge_municipio_aliases_metodo_chk" CHECK ("metodo" IN ('ALIAS', 'MANUAL'));
