/**
 * HUB.12: IBGE lite — normalização, resolução de municípios, haversine e leitura de fixture/CSV/JSON.
 * Biblioteca pura: sem banco e sem rede.
 *
 * Fonte oficial dos dados da fixture (backend/prisma/fixtures/ibge-lite.json):
 * - UFs (27): https://servicodados.ibge.gov.br/api/v1/localidades/estados
 * - Municípios (5.571): https://servicodados.ibge.gov.br/api/v1/localidades/municipios
 * - Coordenadas (centroides oficiais da malha municipal IBGE v4):
 *   https://servicodados.ibge.gov.br/api/v4/malhas/paises/BR/metadados?intrarregiao=municipio
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Raio médio da Terra (WGS84 / IUGG), em quilômetros. */
export const RAIO_TERRA_KM = 6371.0088;

export interface IbgeUfRegistro {
  codigo: string;
  sigla: string;
  nome: string;
  nomeNormalizado: string;
  regiao: string;
}

export interface IbgeMunicipioRegistro {
  codigo: string;
  nome: string;
  nomeNormalizado: string;
  uf: string;
  latitude: number;
  longitude: number;
}

export type MetodoAlias = "ALIAS" | "MANUAL";

export interface IbgeAliasRegistro {
  alias: string;
  aliasNormalizado: string;
  municipioCodigo: string;
  metodo: MetodoAlias;
}

export interface DadosIbge {
  ufs: IbgeUfRegistro[];
  municipios: IbgeMunicipioRegistro[];
  aliases: IbgeAliasRegistro[];
}

export type MetodoResolucaoMunicipio = "EXATO" | "ALIAS" | "MANUAL" | null;

export type MotivoNaoResolvido =
  | "vazio"
  | "uf_invalida"
  | "uf_conflitante"
  | "ambiguo"
  | "nao_encontrado";

export interface CandidatoMunicipio {
  codigo: string;
  nome: string;
  uf: string;
}

export interface ResultadoResolucaoMunicipio {
  codigo: string | null;
  nome: string | null;
  uf: string | null;
  metodo: MetodoResolucaoMunicipio;
  motivo?: MotivoNaoResolvido;
  candidatos?: CandidatoMunicipio[];
}

export type PontoGeo =
  | { latitude: number; longitude: number }
  | { lat: number; lng: number }
  | { lat: number; lon: number };

export interface EntradaAliasIndice {
  municipio: IbgeMunicipioRegistro;
  metodo: MetodoAlias;
}

export interface IndiceIbge {
  ufsPorSigla: Map<string, IbgeUfRegistro>;
  porCodigo: Map<string, IbgeMunicipioRegistro>;
  porUfENome: Map<string, IbgeMunicipioRegistro>;
  porNome: Map<string, IbgeMunicipioRegistro[]>;
  aliasesPorNorm: Map<string, EntradaAliasIndice[]>;
}

/** Tabela oficial das 27 UFs do Brasil (IBGE). */
export const UFS_OFICIAIS_BR: readonly IbgeUfRegistro[] = [
  { codigo: "11", sigla: "RO", nome: "Rondônia", nomeNormalizado: "RONDONIA", regiao: "Norte" },
  { codigo: "12", sigla: "AC", nome: "Acre", nomeNormalizado: "ACRE", regiao: "Norte" },
  { codigo: "13", sigla: "AM", nome: "Amazonas", nomeNormalizado: "AMAZONAS", regiao: "Norte" },
  { codigo: "14", sigla: "RR", nome: "Roraima", nomeNormalizado: "RORAIMA", regiao: "Norte" },
  { codigo: "15", sigla: "PA", nome: "Pará", nomeNormalizado: "PARA", regiao: "Norte" },
  { codigo: "16", sigla: "AP", nome: "Amapá", nomeNormalizado: "AMAPA", regiao: "Norte" },
  { codigo: "17", sigla: "TO", nome: "Tocantins", nomeNormalizado: "TOCANTINS", regiao: "Norte" },
  { codigo: "21", sigla: "MA", nome: "Maranhão", nomeNormalizado: "MARANHAO", regiao: "Nordeste" },
  { codigo: "22", sigla: "PI", nome: "Piauí", nomeNormalizado: "PIAUI", regiao: "Nordeste" },
  { codigo: "23", sigla: "CE", nome: "Ceará", nomeNormalizado: "CEARA", regiao: "Nordeste" },
  { codigo: "24", sigla: "RN", nome: "Rio Grande do Norte", nomeNormalizado: "RIO GRANDE DO NORTE", regiao: "Nordeste" },
  { codigo: "25", sigla: "PB", nome: "Paraíba", nomeNormalizado: "PARAIBA", regiao: "Nordeste" },
  { codigo: "26", sigla: "PE", nome: "Pernambuco", nomeNormalizado: "PERNAMBUCO", regiao: "Nordeste" },
  { codigo: "27", sigla: "AL", nome: "Alagoas", nomeNormalizado: "ALAGOAS", regiao: "Nordeste" },
  { codigo: "28", sigla: "SE", nome: "Sergipe", nomeNormalizado: "SERGIPE", regiao: "Nordeste" },
  { codigo: "29", sigla: "BA", nome: "Bahia", nomeNormalizado: "BAHIA", regiao: "Nordeste" },
  { codigo: "31", sigla: "MG", nome: "Minas Gerais", nomeNormalizado: "MINAS GERAIS", regiao: "Sudeste" },
  { codigo: "32", sigla: "ES", nome: "Espírito Santo", nomeNormalizado: "ESPIRITO SANTO", regiao: "Sudeste" },
  { codigo: "33", sigla: "RJ", nome: "Rio de Janeiro", nomeNormalizado: "RIO DE JANEIRO", regiao: "Sudeste" },
  { codigo: "35", sigla: "SP", nome: "São Paulo", nomeNormalizado: "SAO PAULO", regiao: "Sudeste" },
  { codigo: "41", sigla: "PR", nome: "Paraná", nomeNormalizado: "PARANA", regiao: "Sul" },
  { codigo: "42", sigla: "SC", nome: "Santa Catarina", nomeNormalizado: "SANTA CATARINA", regiao: "Sul" },
  { codigo: "43", sigla: "RS", nome: "Rio Grande do Sul", nomeNormalizado: "RIO GRANDE DO SUL", regiao: "Sul" },
  { codigo: "50", sigla: "MS", nome: "Mato Grosso do Sul", nomeNormalizado: "MATO GROSSO DO SUL", regiao: "Centro-Oeste" },
  { codigo: "51", sigla: "MT", nome: "Mato Grosso", nomeNormalizado: "MATO GROSSO", regiao: "Centro-Oeste" },
  { codigo: "52", sigla: "GO", nome: "Goiás", nomeNormalizado: "GOIAS", regiao: "Centro-Oeste" },
  { codigo: "53", sigla: "DF", nome: "Distrito Federal", nomeNormalizado: "DISTRITO FEDERAL", regiao: "Centro-Oeste" },
];

const SIGLAS_UF_SET = new Set(UFS_OFICIAIS_BR.map((u) => u.sigla));
const UF_POR_CODIGO = new Map(UFS_OFICIAIS_BR.map((u) => [u.codigo, u]));
const UF_POR_SIGLA = new Map(UFS_OFICIAIS_BR.map((u) => [u.sigla, u]));

// Abreviações que só expandem com ponto (para não colidir com palavras oficiais como "Pé de Serra").
const ABREVIACOES_COM_PONTO: ReadonlyArray<readonly [string, string]> = [
  ["PE", "PADRE"],
  ["SR", "SENHOR"],
];

// Abreviações seguras: verificadas contra os 5.571 municípios oficiais do IBGE (zero colisões).
const ABREVIACOES_SEGURAS: ReadonlyArray<readonly [string, string]> = [
  ["STA", "SANTA"],
  ["STO", "SANTO"],
  ["SRA", "SENHORA"],
  ["S", "SAO"],
  ["PRES", "PRESIDENTE"],
  ["GOV", "GOVERNADOR"],
  ["SEN", "SENADOR"],
  ["DEP", "DEPUTADO"],
  ["DR", "DOUTOR"],
  ["PROF", "PROFESSOR"],
  ["ENG", "ENGENHEIRO"],
  ["CEL", "CORONEL"],
  ["GEN", "GENERAL"],
  ["MAL", "MARECHAL"],
  ["MAJ", "MAJOR"],
  ["CAP", "CAPITAO"],
  ["ALM", "ALMIRANTE"],
  ["MONS", "MONSENHOR"],
  ["VISC", "VISCONDE"],
  ["CONS", "CONSELHEIRO"],
  ["COM", "COMENDADOR"],
];

const REGEX_COM_PONTO = ABREVIACOES_COM_PONTO.map(([abrev, exp]) => [
  new RegExp(`(^|\\s)${abrev}\\.(?=\\s|$|[A-Z0-9])`, "g"),
  `$1${exp} `,
] as const);

const REGEX_SEGURAS = ABREVIACOES_SEGURAS.map(([abrev, exp]) => [
  new RegExp(`(^|\\s)${abrev}\\.(?=\\s|$|[A-Z0-9])`, "g"),
  `$1${exp} `,
  new RegExp(`(^|\\s)${abrev}(?=\\s+[A-Z0-9])`, "g"),
  `$1${exp}`,
] as const);

/**
 * Normaliza sigla de UF brasileira (somente 2 letras ASCII válidas).
 * Devolve null para qualquer valor fora das 27 siglas oficiais.
 */
export function normalizarUf(uf: unknown): string | null {
  if (typeof uf !== "string") return null;
  const trimmed = uf.trim();
  if (!/^[A-Za-z]{2}$/.test(trimmed)) return null;
  const sigla = trimmed.toUpperCase();
  return SIGLAS_UF_SET.has(sigla) ? sigla : null;
}

/**
 * Normaliza nome de município ou alias:
 * - remove acentos/diacríticos (NFD);
 * - converte para maiúsculas;
 * - troca apóstrofos, hífens e pontuação por espaço;
 * - expande abreviações comuns ("Sta." -> "SANTA", "S." -> "SAO", "Sto." -> "SANTO", "N. Sra." -> "NOSSA SENHORA" etc.);
 * - colapsa espaços repetidos e apara extremidades.
 * Idempotente: normalizarNomeMunicipio(normalizarNomeMunicipio(x)) === normalizarNomeMunicipio(x).
 */
export function normalizarNomeMunicipio(texto: unknown): string {
  if (typeof texto !== "string") return "";
  let s = texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    // Mantém "." temporariamente para diferenciar abreviações com ponto (ex.: "Pe." vs "Pé de Serra")
    .replace(/['\u2018\u2019`\-–—_/\\,;:+()[\]{}"]/g, " ")
    // Remove caracteres fora de ASCII alfanumérico, espaço e ponto ANTES de toUpperCase (evita "ß" -> "SS")
    .replace(/[^A-Za-z0-9 .]+/g, " ")
    .toUpperCase();

  s = s.replace(/\s+/g, " ").trim();
  if (!s) return "";

  // 1) Multi-palavra: Nossa Senhora (antes de expandir S. -> SAO)
  s = s.replace(/(^|\s)N\.\s*SRA\.(?=\s|$|[A-Z0-9])/g, "$1NOSSA SENHORA ");
  s = s.replace(/(^|\s)N\.?\s*SRA(?=\s)/g, "$1NOSSA SENHORA");
  s = s.replace(/(^|\s)N\.\s*S\.(?=\s|$|[A-Z0-9])/g, "$1NOSSA SENHORA ");
  s = s.replace(/(^|\s)NOSSA\s+SRA\.(?=\s|$|[A-Z0-9])/g, "$1NOSSA SENHORA ");
  s = s.replace(/(^|\s)NOSSA\s+SRA(?=\s)/g, "$1NOSSA SENHORA");

  // 2) Abreviações estritamente com ponto
  for (const [re, rep] of REGEX_COM_PONTO) {
    s = s.replace(re, rep);
  }

  // 3) Abreviações seguras (com ponto ou seguidas de espaço e outra palavra)
  for (const [reComPonto, repComPonto, reSemPonto, repSemPonto] of REGEX_SEGURAS) {
    s = s.replace(reComPonto, repComPonto);
    s = s.replace(reSemPonto, repSemPonto);
  }

  // 4) Remove pontos restantes e caracteres fora de [A-Z0-9 ]
  return s.replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Extrai sufixo explícito de UF do texto (ex.: "Campinas - SP", "Campinas/SP", "Campinas, SP", "Campinas (SP)").
 * Só extrai se os 2 caracteres ASCII forem uma sigla válida de UF brasileira.
 */
function extrairUfEmbutida(texto: string): { nomeLimpo: string; ufEmbutida: string | null } {
  const bruto = texto.trim();
  const m = bruto.match(/^(.+?)\s*(?:\(\s*([A-Za-z]{2})\s*\)|(?:[-–—/,])\s*([A-Za-z]{2}))$/);
  if (!m) return { nomeLimpo: bruto, ufEmbutida: null };
  const candidata = normalizarUf(m[2] ?? m[3]);
  if (!candidata) return { nomeLimpo: bruto, ufEmbutida: null };
  const parteNome = m[1]!.trim();
  if (!parteNome) return { nomeLimpo: bruto, ufEmbutida: null };
  return { nomeLimpo: parteNome, ufEmbutida: candidata };
}

function ordenarCandidatos(lista: Iterable<IbgeMunicipioRegistro>): CandidatoMunicipio[] {
  return [...lista]
    .sort((a, b) => a.uf.localeCompare(b.uf) || a.codigo.localeCompare(b.codigo))
    .map((m) => ({ codigo: m.codigo, nome: m.nome, uf: m.uf }));
}

/** Constrói índice em memória para buscas O(1) em `resolverMunicipioComIndice`. */
export function criarIndiceIbge(dados: {
  ufs?: readonly IbgeUfRegistro[];
  municipios: readonly IbgeMunicipioRegistro[];
  aliases?: readonly IbgeAliasRegistro[];
}): IndiceIbge {
  const ufsPorSigla = new Map<string, IbgeUfRegistro>();
  for (const u of dados.ufs ?? UFS_OFICIAIS_BR) {
    const sigla = normalizarUf(u.sigla);
    if (!sigla) continue;
    ufsPorSigla.set(sigla, {
      ...u,
      sigla,
      nomeNormalizado: u.nomeNormalizado || normalizarNomeMunicipio(u.nome),
    });
  }

  const porCodigo = new Map<string, IbgeMunicipioRegistro>();
  const porUfENome = new Map<string, IbgeMunicipioRegistro>();
  const porNome = new Map<string, IbgeMunicipioRegistro[]>();

  for (const m of dados.municipios) {
    const uf = normalizarUf(m.uf);
    if (!uf) continue;
    const nomeNormalizado = normalizarNomeMunicipio(m.nomeNormalizado || m.nome);
    if (!nomeNormalizado) continue;
    const reg: IbgeMunicipioRegistro = {
      ...m,
      uf,
      nomeNormalizado,
    };
    porCodigo.set(reg.codigo, reg);
    porUfENome.set(`${reg.uf}:${reg.nomeNormalizado}`, reg);
    const lista = porNome.get(reg.nomeNormalizado);
    if (lista) {
      if (!lista.some((x) => x.codigo === reg.codigo)) lista.push(reg);
    } else {
      porNome.set(reg.nomeNormalizado, [reg]);
    }
  }

  const aliasesPorNorm = new Map<string, EntradaAliasIndice[]>();
  for (const a of dados.aliases ?? []) {
    const municipio = porCodigo.get(a.municipioCodigo);
    if (!municipio) continue;
    const aliasNorm = normalizarNomeMunicipio(a.aliasNormalizado || a.alias);
    if (!aliasNorm) continue;
    const metodo: MetodoAlias = a.metodo === "MANUAL" ? "MANUAL" : "ALIAS";
    const lista = aliasesPorNorm.get(aliasNorm) ?? [];
    const existente = lista.find((e) => e.municipio.codigo === municipio.codigo);
    if (existente) {
      if (metodo === "MANUAL") existente.metodo = "MANUAL";
    } else {
      lista.push({ municipio, metodo });
      aliasesPorNorm.set(aliasNorm, lista);
    }
  }

  return { ufsPorSigla, porCodigo, porUfENome, porNome, aliasesPorNorm };
}

/**
 * Resolve nome de município usando um índice em memória.
 * Ordem estrita:
 * 1. Valida UF explícita (se fornecida) e eventual UF embutida no texto (ex.: "Campinas - SP").
 * 2. Casamento exato pelo nome normalizado (+ UF se houver). Homônimos oficiais sem UF retornam null com motivo "ambiguo".
 * 3. Casamento por alias/manual (+ UF se houver). Aliases ambíguos sem UF retornam null com motivo "ambiguo".
 */
export function resolverMunicipioComIndice(
  indice: IndiceIbge,
  texto: unknown,
  uf?: unknown
): ResultadoResolucaoMunicipio {
  const temUfExplicita = uf !== undefined && uf !== null && !(typeof uf === "string" && uf.trim() === "");
  let ufExplicita: string | null = null;
  if (temUfExplicita) {
    ufExplicita = normalizarUf(uf);
    if (!ufExplicita) {
      return { codigo: null, nome: null, uf: null, metodo: null, motivo: "uf_invalida" };
    }
  }

  if (typeof texto !== "string" || texto.trim() === "") {
    return { codigo: null, nome: null, uf: null, metodo: null, motivo: "vazio" };
  }

  const { nomeLimpo, ufEmbutida } = extrairUfEmbutida(texto);
  if (ufExplicita && ufEmbutida && ufExplicita !== ufEmbutida) {
    return { codigo: null, nome: null, uf: null, metodo: null, motivo: "uf_conflitante" };
  }

  const ufEfetiva = ufExplicita ?? ufEmbutida;
  const nomeNorm = normalizarNomeMunicipio(nomeLimpo);
  if (!nomeNorm) {
    return { codigo: null, nome: null, uf: null, metodo: null, motivo: "vazio" };
  }

  // 1) Casamento EXATO pelo nome normalizado
  if (ufEfetiva) {
    const exato = indice.porUfENome.get(`${ufEfetiva}:${nomeNorm}`);
    if (exato) {
      return { codigo: exato.codigo, nome: exato.nome, uf: exato.uf, metodo: "EXATO" };
    }
  } else {
    const candidatos = indice.porNome.get(nomeNorm);
    if (candidatos && candidatos.length === 1) {
      const unico = candidatos[0]!;
      return { codigo: unico.codigo, nome: unico.nome, uf: unico.uf, metodo: "EXATO" };
    }
    if (candidatos && candidatos.length > 1) {
      return {
        codigo: null,
        nome: null,
        uf: null,
        metodo: null,
        motivo: "ambiguo",
        candidatos: ordenarCandidatos(candidatos),
      };
    }
  }

  // 2) Casamento por ALIAS / MANUAL
  const entradasAlias = indice.aliasesPorNorm.get(nomeNorm);
  if (entradasAlias && entradasAlias.length > 0) {
    const filtradas = ufEfetiva
      ? entradasAlias.filter((e) => e.municipio.uf === ufEfetiva)
      : entradasAlias;

    if (filtradas.length === 1) {
      const unico = filtradas[0]!;
      return {
        codigo: unico.municipio.codigo,
        nome: unico.municipio.nome,
        uf: unico.municipio.uf,
        metodo: unico.metodo,
      };
    }
    if (filtradas.length > 1) {
      return {
        codigo: null,
        nome: null,
        uf: null,
        metodo: null,
        motivo: "ambiguo",
        candidatos: ordenarCandidatos(filtradas.map((e) => e.municipio)),
      };
    }
  }

  return { codigo: null, nome: null, uf: null, metodo: null, motivo: "nao_encontrado" };
}

/** Caminho da fixture oficial no repositório (funciona tanto a partir de src/ quanto de dist/). */
export function caminhoFixtureIbge(): string {
  return fileURLToPath(new URL("../../../../prisma/fixtures/ibge-lite.json", import.meta.url));
}

let indicePadraoCache: IndiceIbge | null = null;

/** Carrega e valida a fixture oficial do repositório em memória (síncrono, sem banco nem rede). */
export function carregarFixtureIbge(caminho = caminhoFixtureIbge()): DadosIbge {
  const bruto = readFileSync(caminho, "utf8");
  return parseArquivoIbge(bruto, "json");
}

/** Retorna o índice padrão em memória construído a partir da fixture do repositório (carregamento preguiçoso). */
export function obterIndiceIbgePadrao(): IndiceIbge {
  if (!indicePadraoCache) {
    indicePadraoCache = criarIndiceIbge(carregarFixtureIbge());
  }
  return indicePadraoCache;
}

/**
 * Resolve um município pelo texto e UF opcional.
 * Quando `indice` não é informado, usa o índice padrão da fixture oficial do repositório (puro, sem banco/rede).
 */
export function resolverMunicipio(
  texto: unknown,
  uf?: unknown,
  indice?: IndiceIbge
): ResultadoResolucaoMunicipio {
  return resolverMunicipioComIndice(indice ?? obterIndiceIbgePadrao(), texto, uf);
}

function extrairLatLng(p: PontoGeo, nome: string): { lat: number; lng: number } {
  if (!p || typeof p !== "object") {
    throw new RangeError(`Coordenada ${nome} inválida: objeto esperado.`);
  }
  const rec = p as Record<string, unknown>;
  const lat = rec.latitude !== undefined ? rec.latitude : rec.lat;
  const lng = rec.longitude !== undefined ? rec.longitude : rec.lng !== undefined ? rec.lng : rec.lon;
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RangeError(`Latitude inválida em ${nome}: ${String(lat)} (esperado número entre -90 e 90).`);
  }
  if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new RangeError(`Longitude inválida em ${nome}: ${String(lng)} (esperado número entre -180 e 180).`);
  }
  return { lat, lng };
}

/**
 * Distância geodésica aproximada em quilômetros entre dois pontos (fórmula de Haversine, raio médio IUGG/WGS84).
 * Lança RangeError se alguma coordenada for não finita ou estiver fora de [-90, 90] × [-180, 180].
 */
export function haversineKm(a: PontoGeo, b: PontoGeo): number {
  const p1 = extrairLatLng(a, "a");
  const p2 = extrairLatLng(b, "b");
  if (p1.lat === p2.lat && p1.lng === p2.lng) return 0;

  const toRad = (graus: number) => (graus * Math.PI) / 180;
  const dLat = toRad(p2.lat - p1.lat);
  const dLng = toRad(p2.lng - p1.lng);
  const lat1 = toRad(p1.lat);
  const lat2 = toRad(p2.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const clamped = Math.min(1, Math.max(0, h));
  return 2 * RAIO_TERRA_KM * Math.asin(Math.sqrt(clamped));
}

function parseNumeroCoord(valor: unknown): number | null {
  if (typeof valor === "number") {
    return Number.isFinite(valor) ? valor : null;
  }
  if (typeof valor === "string") {
    const trimmed = valor.trim();
    if (trimmed === "") return null;
    const normalizado = trimmed.replace(",", ".");
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalizado)) {
      return null;
    }
    const n = Number(normalizado);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function validarNumeroCoord(valor: unknown, min: number, max: number, rotulo: string): number {
  const n = parseNumeroCoord(valor);
  if (n === null || n < min || n > max) {
    throw new Error(`${rotulo} inválida ou ausente: ${JSON.stringify(valor)}`);
  }
  return n;
}

function resolverUfDoMunicipio(
  codigo: string,
  ufInformada: unknown,
  aceitarCodigoUf: boolean,
  contexto: string
): IbgeUfRegistro {
  const prefixo = codigo.slice(0, 2);
  const ufDoCodigo = UF_POR_CODIGO.get(prefixo);
  if (!ufDoCodigo) {
    throw new Error(`Prefixo de UF inválido no código IBGE "${codigo}" (${contexto}).`);
  }

  const temUfInformada =
    ufInformada !== undefined &&
    ufInformada !== null &&
    !(typeof ufInformada === "string" && ufInformada.trim() === "");

  if (!temUfInformada) {
    return ufDoCodigo;
  }

  let ufObj: IbgeUfRegistro | undefined;
  if (typeof ufInformada === "string") {
    const trimmed = ufInformada.trim();
    const sigla = normalizarUf(trimmed);
    if (sigla) {
      ufObj = UF_POR_SIGLA.get(sigla);
    } else if (aceitarCodigoUf && /^[0-9]{2}$/.test(trimmed)) {
      ufObj = UF_POR_CODIGO.get(trimmed);
    }
  }

  if (!ufObj) {
    throw new Error(`UF inválida "${String(ufInformada)}" para o código IBGE ${codigo} (${contexto}).`);
  }

  if (ufObj.sigla !== ufDoCodigo.sigla) {
    throw new Error(
      `UF "${ufObj.sigla}" diverge do prefixo "${prefixo}" (${ufDoCodigo.sigla}) do código IBGE ${codigo} (${contexto}).`
    );
  }

  return ufObj;
}

function dividirLinhaCsv(linha: string, sep: string): string[] {
  const cols: string[] = [];
  let atual = "";
  let emAspas = false;
  for (let i = 0; i < linha.length; i++) {
    const ch = linha[i]!;
    if (emAspas) {
      if (ch === '"' && linha[i + 1] === '"') {
        atual += '"';
        i++;
      } else if (ch === '"') {
        emAspas = false;
      } else {
        atual += ch;
      }
    } else if (ch === '"') {
      emAspas = true;
    } else if (ch === sep) {
      cols.push(atual.trim());
      atual = "";
    } else {
      atual += ch;
    }
  }
  cols.push(atual.trim());
  return cols;
}

/**
 * Lê e valida um arquivo de dados IBGE em JSON (formato da fixture) ou CSV (colunas: codigo/codigo_ibge, nome, uf/codigo_uf, latitude, longitude).
 */
export function parseArquivoIbge(conteudo: string, formato: "json" | "csv"): DadosIbge {
  if (formato === "json") {
    const parsed = JSON.parse(conteudo) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.municipios)) {
      throw new Error("JSON IBGE inválido: esperado objeto com array 'municipios'.");
    }

    const ufsBrutas = Array.isArray(parsed.ufs) ? parsed.ufs : UFS_OFICIAIS_BR;
    const ufs: IbgeUfRegistro[] = [];
    for (const raw of ufsBrutas) {
      const u = raw as Record<string, unknown>;
      const sigla = normalizarUf(u.sigla);
      const codigo = String(u.codigo ?? "").trim();
      const nome = String(u.nome ?? "").trim();
      const regiao = String(u.regiao ?? "").trim();
      if (!sigla || !/^[0-9]{2}$/.test(codigo) || UF_POR_CODIGO.get(codigo)?.sigla !== sigla || !nome || !regiao) {
        throw new Error(`UF inválida no JSON: ${JSON.stringify(raw)}`);
      }
      ufs.push({
        codigo,
        sigla,
        nome,
        nomeNormalizado: normalizarNomeMunicipio(nome),
        regiao,
      });
    }

    const ufsSet = new Set(ufs.map((u) => u.sigla));
    const municipios: IbgeMunicipioRegistro[] = [];
    for (const raw of parsed.municipios) {
      const m = raw as Record<string, unknown>;
      const codigo = String(m.codigo ?? m.codigo_ibge ?? "").trim();
      const nome = String(m.nome ?? "").trim();
      if (!/^[0-9]{7}$/.test(codigo) || !nome) {
        throw new Error(`Município inválido no JSON: ${JSON.stringify(raw)}`);
      }
      const ufObj = resolverUfDoMunicipio(codigo, m.uf, false, "JSON");
      if (!ufsSet.has(ufObj.sigla)) {
        throw new Error(`Município inválido no JSON (UF ${ufObj.sigla} ausente em ufs): ${JSON.stringify(raw)}`);
      }
      const latitude = validarNumeroCoord(m.latitude ?? m.lat, -90, 90, `latitude (${codigo})`);
      const longitude = validarNumeroCoord(m.longitude ?? m.lng ?? m.lon, -180, 180, `longitude (${codigo})`);
      municipios.push({
        codigo,
        nome,
        nomeNormalizado: normalizarNomeMunicipio(nome),
        uf: ufObj.sigla,
        latitude,
        longitude,
      });
    }

    const codigosMun = new Set(municipios.map((m) => m.codigo));
    const aliases: IbgeAliasRegistro[] = [];
    for (const raw of Array.isArray(parsed.aliases) ? parsed.aliases : []) {
      const a = raw as Record<string, unknown>;
      const alias = String(a.alias ?? "").trim();
      const municipioCodigo = String(a.municipioCodigo ?? a.municipio_codigo ?? "").trim();
      const metodoBruto = String(a.metodo ?? "ALIAS").trim().toUpperCase();
      if (!alias || !codigosMun.has(municipioCodigo) || (metodoBruto !== "ALIAS" && metodoBruto !== "MANUAL")) {
        throw new Error(`Alias inválido no JSON: ${JSON.stringify(raw)}`);
      }
      const aliasNormalizado = normalizarNomeMunicipio(alias);
      if (!aliasNormalizado) {
        throw new Error(`Alias vazio após normalização: ${JSON.stringify(raw)}`);
      }
      aliases.push({
        alias,
        aliasNormalizado,
        municipioCodigo,
        metodo: metodoBruto,
      });
    }

    return { ufs, municipios, aliases };
  }

  // CSV
  const linhas = conteudo
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (linhas.length < 2) {
    throw new Error("CSV IBGE vazio: esperado cabeçalho e ao menos uma linha de dados.");
  }

  const cabLinha = linhas[0]!;
  const sep = cabLinha.includes(";") && !cabLinha.includes(",") ? ";" : ",";
  const cab = dividirLinhaCsv(cabLinha, sep).map((c) => c.toLowerCase().trim());

  const idx = (nomes: string[]) => cab.findIndex((c) => nomes.includes(c));
  const iCod = idx(["codigo_ibge", "codigo", "id", "cod_ibge"]);
  const iNome = idx(["nome", "municipio", "nome_municipio"]);
  const iUf = idx(["uf", "sigla_uf", "codigo_uf"]);
  const iLat = idx(["latitude", "lat"]);
  const iLng = idx(["longitude", "lng", "lon"]);

  if (iCod < 0 || iNome < 0 || iLat < 0 || iLng < 0) {
    throw new Error(
      `Cabeçalho CSV IBGE inválido: colunas obrigatórias codigo_ibge/codigo, nome, latitude, longitude (encontrado: ${cab.join(", ")}).`
    );
  }

  const ufsUsadas = new Map<string, IbgeUfRegistro>();
  const municipios: IbgeMunicipioRegistro[] = [];

  for (let n = 1; n < linhas.length; n++) {
    const cols = dividirLinhaCsv(linhas[n]!, sep);
    const codigo = (cols[iCod] ?? "").trim();
    const nome = (cols[iNome] ?? "").trim();
    if (!/^[0-9]{7}$/.test(codigo) || !nome) {
      throw new Error(`Linha CSV ${n + 1} inválida: ${linhas[n]}`);
    }
    const ufRaw = iUf >= 0 ? (cols[iUf] ?? "").trim() : "";
    const ufObj = resolverUfDoMunicipio(codigo, ufRaw, true, `linha CSV ${n + 1}`);
    const latitude = validarNumeroCoord(cols[iLat], -90, 90, `latitude (linha ${n + 1})`);
    const longitude = validarNumeroCoord(cols[iLng], -180, 180, `longitude (linha ${n + 1})`);

    ufsUsadas.set(ufObj.sigla, ufObj);
    municipios.push({
      codigo,
      nome,
      nomeNormalizado: normalizarNomeMunicipio(nome),
      uf: ufObj.sigla,
      latitude,
      longitude,
    });
  }

  const ufs = [...ufsUsadas.values()].sort((a, b) => a.codigo.localeCompare(b.codigo));
  return { ufs, municipios, aliases: [] };
}
