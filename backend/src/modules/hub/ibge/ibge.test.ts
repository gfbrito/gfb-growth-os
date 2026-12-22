/**
 * HUB.12: testes unitários puros (sem rede, sem banco) da normalização, fixture oficial, resolver e haversine.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  carregarFixtureIbge,
  criarIndiceIbge,
  haversineKm,
  normalizarNomeMunicipio,
  normalizarUf,
  obterIndiceIbgePadrao,
  parseArquivoIbge,
  RAIO_TERRA_KM,
  resolverMunicipio,
  resolverMunicipioComIndice,
} from "./ibge.js";

test("normalizarUf: aceita 27 siglas oficiais e rejeita inválidas/não-ASCII", () => {
  assert.equal(normalizarUf("sp"), "SP");
  assert.equal(normalizarUf("  rJ "), "RJ");
  assert.equal(normalizarUf("DF"), "DF");
  assert.equal(normalizarUf("XX"), null);
  assert.equal(normalizarUf("S"), null);
  assert.equal(normalizarUf("SPP"), null);
  assert.equal(normalizarUf("ß"), null);
  assert.equal(normalizarUf("ＳＰ"), null);
  assert.equal(normalizarUf(""), null);
  assert.equal(normalizarUf(null), null);
  assert.equal(normalizarUf(35), null);
});

test("normalizarNomeMunicipio: acentos, maiúsculas, espaços, apóstrofos, hífens e abreviações", () => {
  const casos: Array<[string, string]> = [
    ["São Paulo", "SAO PAULO"],
    ["  são   paulo  ", "SAO PAULO"],
    ["S. Paulo", "SAO PAULO"],
    ["S.Paulo", "SAO PAULO"],
    ["S Paulo", "SAO PAULO"],
    ["Sta. Maria", "SANTA MARIA"],
    ["Sta.Maria", "SANTA MARIA"],
    ["Sta Luzia", "SANTA LUZIA"],
    ["Sto. André", "SANTO ANDRE"],
    ["Sto.André", "SANTO ANDRE"],
    ["Sto Amaro", "SANTO AMARO"],
    ["N. Sra. do Socorro", "NOSSA SENHORA DO SOCORRO"],
    ["N.Sra. Aparecida", "NOSSA SENHORA APARECIDA"],
    ["N. S. das Graças", "NOSSA SENHORA DAS GRACAS"],
    ["Nossa Sra. da Glória", "NOSSA SENHORA DA GLORIA"],
    ["Pres. Prudente", "PRESIDENTE PRUDENTE"],
    ["Gov. Valadares", "GOVERNADOR VALADARES"],
    ["Cel. Fabriciano", "CORONEL FABRICIANO"],
    ["Mal. Cândido Rondon", "MARECHAL CANDIDO RONDON"],
    ["Alm. Tamandaré", "ALMIRANTE TAMANDARE"],
    ["Pe. Bernardo", "PADRE BERNARDO"],
    ["Pé de Serra", "PE DE SERRA"],
    ["Sr. do Bonfim", "SENHOR DO BONFIM"],
    ["Alta Floresta D'Oeste", "ALTA FLORESTA D OESTE"],
    ["Santa Bárbara d’Oeste", "SANTA BARBARA D OESTE"],
    ["Ji-Paraná", "JI PARANA"],
    ["Sant'Ana do Livramento", "SANT ANA DO LIVRAMENTO"],
    ["Paßo Fundo", "PA O FUNDO"],
    ["   ", ""],
  ];

  for (const [entrada, esperado] of casos) {
    const out = normalizarNomeMunicipio(entrada);
    assert.equal(out, esperado, `entrada "${entrada}"`);
    assert.equal(normalizarNomeMunicipio(out), out, `idempotência para "${entrada}"`);
  }

  assert.equal(normalizarNomeMunicipio(null), "");
  assert.equal(normalizarNomeMunicipio(123), "");
});

test("fixture oficial do IBGE: 27 UFs, 5.571 municípios válidos, sem duplicatas na mesma UF e todos resolvem exato com UF", () => {
  const dados = carregarFixtureIbge();
  assert.equal(dados.ufs.length, 27);
  assert.equal(dados.municipios.length, 5571);
  assert.ok(dados.aliases.length > 0);

  const indice = obterIndiceIbgePadrao();
  assert.equal(indice.ufsPorSigla.size, 27);
  assert.equal(indice.porCodigo.size, 5571);

  for (const m of dados.municipios) {
    assert.match(m.codigo, /^[0-9]{7}$/);
    assert.ok(m.latitude >= -34 && m.latitude <= 6, `latitude fora do Brasil para ${m.codigo} ${m.nome}: ${m.latitude}`);
    assert.ok(m.longitude >= -75 && m.longitude <= -32, `longitude fora do Brasil para ${m.codigo} ${m.nome}: ${m.longitude}`);

    const r = resolverMunicipio(m.nome, m.uf, indice);
    assert.equal(r.codigo, m.codigo, `falha ao resolver ${m.nome} (${m.uf})`);
    assert.equal(r.nome, m.nome);
    assert.equal(r.uf, m.uf);
    assert.equal(r.metodo, "EXATO");
  }
});

test("resolverMunicipio: casamento exato com e sem UF, abreviações e UF embutida", () => {
  // Único no Brasil, com e sem UF
  assert.deepEqual(resolverMunicipio("São Paulo"), {
    codigo: "3550308",
    nome: "São Paulo",
    uf: "SP",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("S. Paulo", "sp"), {
    codigo: "3550308",
    nome: "São Paulo",
    uf: "SP",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Sta. Bárbara d'Oeste", "SP"), {
    codigo: "3545803",
    nome: "Santa Bárbara d'Oeste",
    uf: "SP",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("N. Sra. do Socorro", "SE"), {
    codigo: "2804805",
    nome: "Nossa Senhora do Socorro",
    uf: "SE",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Pé de Serra", "BA"), {
    codigo: "2924058",
    nome: "Pé de Serra",
    uf: "BA",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Pe. Bernardo", "GO"), {
    codigo: "5215603",
    nome: "Padre Bernardo",
    uf: "GO",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Boa Esperança do Norte", "MT"), {
    codigo: "5101837",
    nome: "Boa Esperança do Norte",
    uf: "MT",
    metodo: "EXATO",
  });

  // UF embutida no texto
  assert.deepEqual(resolverMunicipio("Campinas - SP"), {
    codigo: "3509502",
    nome: "Campinas",
    uf: "SP",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Curitiba/PR"), {
    codigo: "4106902",
    nome: "Curitiba",
    uf: "PR",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Bom Jesus (RS)"), {
    codigo: "4302303",
    nome: "Bom Jesus",
    uf: "RS",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Palmas, TO"), {
    codigo: "1721000",
    nome: "Palmas",
    uf: "TO",
    metodo: "EXATO",
  });
});

test("resolverMunicipio: homônimos sem UF retornam null com motivo 'ambiguo' e nunca escolhem ao acaso", () => {
  const bomJesus = resolverMunicipio("Bom Jesus");
  assert.equal(bomJesus.codigo, null);
  assert.equal(bomJesus.nome, null);
  assert.equal(bomJesus.uf, null);
  assert.equal(bomJesus.metodo, null);
  assert.equal(bomJesus.motivo, "ambiguo");
  assert.equal(bomJesus.candidatos?.length, 5);
  assert.deepEqual(
    bomJesus.candidatos?.map((c) => c.uf),
    ["PB", "PI", "RN", "RS", "SC"]
  );

  // Capitais que possuem homônimos em outras UFs também são ambíguas sem UF!
  const palmas = resolverMunicipio("Palmas");
  assert.equal(palmas.codigo, null);
  assert.equal(palmas.metodo, null);
  assert.equal(palmas.motivo, "ambiguo");
  assert.deepEqual(
    palmas.candidatos?.map((c) => c.uf),
    ["PR", "TO"]
  );

  const campoGrande = resolverMunicipio("Campo Grande");
  assert.equal(campoGrande.codigo, null);
  assert.equal(campoGrande.motivo, "ambiguo");
  assert.deepEqual(
    campoGrande.candidatos?.map((c) => c.uf),
    ["AL", "MS", "RN"]
  );

  // Com UF, desambigua exato
  assert.deepEqual(resolverMunicipio("Palmas", "TO"), {
    codigo: "1721000",
    nome: "Palmas",
    uf: "TO",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("Palmas", "PR"), {
    codigo: "4117602",
    nome: "Palmas",
    uf: "PR",
    metodo: "EXATO",
  });
});

test("resolverMunicipio: aliases, precedência EXATO sobre ALIAS e suporte a MANUAL", () => {
  assert.deepEqual(resolverMunicipio("BH"), {
    codigo: "3106200",
    nome: "Belo Horizonte",
    uf: "MG",
    metodo: "ALIAS",
  });
  assert.deepEqual(resolverMunicipio("bh", "MG"), {
    codigo: "3106200",
    nome: "Belo Horizonte",
    uf: "MG",
    metodo: "ALIAS",
  });
  assert.deepEqual(resolverMunicipio("Floripa"), {
    codigo: "4205407",
    nome: "Florianópolis",
    uf: "SC",
    metodo: "ALIAS",
  });
  assert.deepEqual(resolverMunicipio("Santana do Livramento"), {
    codigo: "4317103",
    nome: "Sant'Ana do Livramento",
    uf: "RS",
    metodo: "ALIAS",
  });

  // Precedência EXATO > ALIAS: "Poá" é município oficial em SP; "POA" com UF RS cai no alias de Porto Alegre!
  assert.deepEqual(resolverMunicipio("Poá"), {
    codigo: "3539806",
    nome: "Poá",
    uf: "SP",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipio("POA", "RS"), {
    codigo: "4314902",
    nome: "Porto Alegre",
    uf: "RS",
    metodo: "ALIAS",
  });

  // UF incompatível com o alias não retorna outro estado
  const bhEmSp = resolverMunicipio("BH", "SP");
  assert.equal(bhEmSp.codigo, null);
  assert.equal(bhEmSp.metodo, null);
  assert.equal(bhEmSp.motivo, "nao_encontrado");

  // Índice customizado com método MANUAL e alias ambíguo sem UF
  const indiceCustom = criarIndiceIbge({
    municipios: [
      { codigo: "3550308", nome: "São Paulo", nomeNormalizado: "SAO PAULO", uf: "SP", latitude: -23.6504, longitude: -46.6482 },
      { codigo: "3304557", nome: "Rio de Janeiro", nomeNormalizado: "RIO DE JANEIRO", uf: "RJ", latitude: -22.9255, longitude: -43.458 },
      { codigo: "1721000", nome: "Palmas", nomeNormalizado: "PALMAS", uf: "TO", latitude: -10.24, longitude: -48.35 },
      { codigo: "4117602", nome: "Palmas", nomeNormalizado: "PALMAS", uf: "PR", latitude: -26.48, longitude: -51.99 },
    ],
    aliases: [
      { alias: "Matriz Sudeste", aliasNormalizado: "MATRIZ SUDESTE", municipioCodigo: "3550308", metodo: "MANUAL" },
      { alias: "Polo", aliasNormalizado: "POLO", municipioCodigo: "3550308", metodo: "ALIAS" },
      { alias: "Polo", aliasNormalizado: "POLO", municipioCodigo: "3304557", metodo: "ALIAS" },
      // Mesmo havendo alias "Palmas" -> TO, homônimo oficial sem UF nunca cai para alias
      { alias: "Palmas", aliasNormalizado: "PALMAS", municipioCodigo: "1721000", metodo: "MANUAL" },
    ],
  });

  assert.deepEqual(resolverMunicipioComIndice(indiceCustom, "Matriz Sudeste"), {
    codigo: "3550308",
    nome: "São Paulo",
    uf: "SP",
    metodo: "MANUAL",
  });

  const poloSemUf = resolverMunicipioComIndice(indiceCustom, "Polo");
  assert.equal(poloSemUf.codigo, null);
  assert.equal(poloSemUf.metodo, null);
  assert.equal(poloSemUf.motivo, "ambiguo");
  assert.equal(poloSemUf.candidatos?.length, 2);

  assert.deepEqual(resolverMunicipioComIndice(indiceCustom, "Polo", "RJ"), {
    codigo: "3304557",
    nome: "Rio de Janeiro",
    uf: "RJ",
    metodo: "ALIAS",
  });

  const palmasSemUf = resolverMunicipioComIndice(indiceCustom, "Palmas");
  assert.equal(palmasSemUf.codigo, null);
  assert.equal(palmasSemUf.motivo, "ambiguo");
});

test("resolverMunicipio: entradas inválidas, vazias, UF inválida e UF conflitante", () => {
  assert.equal(resolverMunicipio("").motivo, "vazio");
  assert.equal(resolverMunicipio("   ").motivo, "vazio");
  assert.equal(resolverMunicipio("...").motivo, "vazio");
  assert.equal(resolverMunicipio(null).motivo, "vazio");
  assert.equal(resolverMunicipio("São Paulo", "XX").motivo, "uf_invalida");
  assert.equal(resolverMunicipio("São Paulo", "12").motivo, "uf_invalida");
  assert.equal(resolverMunicipio("Campinas - SP", "MG").motivo, "uf_conflitante");
  assert.equal(resolverMunicipio("São Paulo", "RJ").motivo, "nao_encontrado");
  assert.equal(resolverMunicipio("Cidade Que Não Existe").motivo, "nao_encontrado");
});

test("haversineKm: distâncias conhecidas com tolerância, simetria, zero, antípodas e validação", () => {
  // Coordenadas geográficas de referência (centros urbanos):
  const sp = { latitude: -23.55052, longitude: -46.633308 };
  const rj = { latitude: -22.906847, longitude: -43.172896 };
  const bsb = { latitude: -15.793889, longitude: -47.882778 };
  const cwb = { latitude: -25.428954, longitude: -49.267137 };

  // Mesma coordenada = 0 exato
  assert.equal(haversineKm(sp, sp), 0);

  // São Paulo (Praça da Sé) <-> Rio de Janeiro (Centro) ≈ 360.75 km
  const spRj = haversineKm(sp, rj);
  assert.ok(Math.abs(spRj - 360.75) < 0.5, `SP-RJ esperado ~360.75 km, obtido ${spRj}`);
  // Simetria
  assert.equal(spRj, haversineKm(rj, sp));

  // São Paulo <-> Brasília ≈ 872.34 km
  const spBsb = haversineKm(sp, bsb);
  assert.ok(Math.abs(spBsb - 872.34) < 0.5, `SP-BSB esperado ~872.34 km, obtido ${spBsb}`);

  // São Paulo <-> Curitiba ≈ 338.60 km
  const spCwb = haversineKm(sp, cwb);
  assert.ok(Math.abs(spCwb - 338.6) < 0.5, `SP-CWB esperado ~338.60 km, obtido ${spCwb}`);

  // Distância usando os centroides oficiais da fixture IBGE
  const idx = obterIndiceIbgePadrao();
  const spIbge = idx.porCodigo.get("3550308")!;
  const rjIbge = idx.porCodigo.get("3304557")!;
  const distIbge = haversineKm(spIbge, rjIbge);
  assert.ok(distIbge > 320 && distIbge < 370, `SP-RJ centroides IBGE: ${distIbge}`);

  // Aceita { lat, lng } e { lat, lon }
  assert.equal(
    haversineKm({ lat: sp.latitude, lng: sp.longitude }, { lat: rj.latitude, lon: rj.longitude }),
    spRj
  );

  // Antípodas exatas = π * R ≈ 20015.11 km (sem NaN por erro de ponto flutuante)
  const antipoda = haversineKm({ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 180 });
  assert.ok(Math.abs(antipoda - Math.PI * RAIO_TERRA_KM) < 0.01);

  // Cruzamento do antimeridiano (2° no equador ≈ 222.39 km)
  const antimeridiano = haversineKm({ latitude: 0, longitude: 179 }, { latitude: 0, longitude: -179 });
  assert.ok(Math.abs(antimeridiano - 222.39) < 0.5);

  // Validações (falha fechada)
  assert.throws(() => haversineKm({ latitude: 91, longitude: 0 }, sp), RangeError);
  assert.throws(() => haversineKm({ latitude: -91, longitude: 0 }, sp), RangeError);
  assert.throws(() => haversineKm({ latitude: 0, longitude: 181 }, sp), RangeError);
  assert.throws(() => haversineKm({ latitude: NaN, longitude: 0 }, sp), RangeError);
  assert.throws(() => haversineKm(sp, { latitude: 0, longitude: Infinity }), RangeError);
});

test("parseArquivoIbge: aceita CSV (vírgula e ponto-e-vírgula) e rejeita linhas inválidas", () => {
  const csv = [
    "codigo_ibge;nome;uf;latitude;longitude",
    '3550308;"São Paulo";SP;-23,6504;-46,6482',
    "3304557;Rio de Janeiro;RJ;-22.9255;-43.4580",
  ].join("\n");

  const dados = parseArquivoIbge(csv, "csv");
  assert.equal(dados.ufs.length, 2);
  assert.equal(dados.municipios.length, 2);
  assert.equal(dados.municipios[0]?.nomeNormalizado, "SAO PAULO");
  assert.equal(dados.municipios[0]?.latitude, -23.6504);

  assert.throws(
    () => parseArquivoIbge("codigo_ibge,nome,uf,latitude,longitude\n123,Ruim,SP,-23,-46", "csv"),
    /Linha CSV 2 inválida/
  );
  assert.throws(
    () => parseArquivoIbge("codigo_ibge,nome,uf,latitude,longitude\n3550308,SP,SP,95,-46", "csv"),
    /latitude/
  );
});

test("parseArquivoIbge: rejeita latitude/longitude vazias ou só espaços em CSV e JSON (nunca vira 0)", () => {
  // CSV: vazias, só espaços e ausentes
  assert.throws(
    () => parseArquivoIbge("codigo,nome,uf,latitude,longitude\n3550308,São Paulo,SP,,", "csv"),
    /latitude/
  );
  assert.throws(
    () => parseArquivoIbge('codigo,nome,uf,latitude,longitude\n3550308,São Paulo,SP,"   ",-46.63', "csv"),
    /latitude/
  );
  assert.throws(
    () => parseArquivoIbge('codigo,nome,uf,latitude,longitude\n3550308,São Paulo,SP,-23.55," \t "', "csv"),
    /longitude/
  );
  assert.throws(
    () => parseArquivoIbge("codigo,nome,uf,latitude,longitude\n3550308,São Paulo,SP,-23.55,", "csv"),
    /longitude/
  );

  // JSON: string vazia, só espaços e null/ausente
  const jsonCom = (lat: unknown, lng: unknown) =>
    JSON.stringify({
      municipios: [{ codigo: "3550308", nome: "São Paulo", uf: "SP", latitude: lat, longitude: lng }],
    });

  assert.throws(() => parseArquivoIbge(jsonCom("", ""), "json"), /latitude/);
  assert.throws(() => parseArquivoIbge(jsonCom("   ", -46.63), "json"), /latitude/);
  assert.throws(() => parseArquivoIbge(jsonCom(-23.55, "  \t "), "json"), /longitude/);
  assert.throws(() => parseArquivoIbge(jsonCom(null, -46.63), "json"), /latitude/);
  assert.throws(() => parseArquivoIbge(jsonCom(-23.55, undefined), "json"), /longitude/);

  // Zero explícito (numérico ou string) continua sendo coordenada válida
  const zeroCsv = parseArquivoIbge("codigo,nome,uf,latitude,longitude\n1600303,Macapá,AP,0,-51.0664", "csv");
  assert.equal(zeroCsv.municipios[0]?.latitude, 0);
  const zeroJson = parseArquivoIbge(jsonCom("0", "0.0"), "json");
  assert.equal(zeroJson.municipios[0]?.latitude, 0);
  assert.equal(zeroJson.municipios[0]?.longitude, 0);
});

test("parseArquivoIbge: UF informada deve bater com prefixo de 2 dígitos do código IBGE e UF inválida é rejeitada", () => {
  // CSV: UF diverge do prefixo do código IBGE (35 = SP, não RJ / 33)
  assert.throws(
    () => parseArquivoIbge("codigo,nome,uf,latitude,longitude\n3550308,São Paulo,RJ,-23.55,-46.63", "csv"),
    /diverge/
  );
  assert.throws(
    () => parseArquivoIbge("codigo,nome,codigo_uf,latitude,longitude\n3550308,São Paulo,33,-23.55,-46.63", "csv"),
    /diverge/
  );

  // CSV: UF explícita inválida não é substituída em silêncio
  assert.throws(
    () => parseArquivoIbge("codigo,nome,uf,latitude,longitude\n3550308,São Paulo,XX,-23.55,-46.63", "csv"),
    /UF inválida/
  );
  assert.throws(
    () => parseArquivoIbge("codigo,nome,codigo_uf,latitude,longitude\n3550308,São Paulo,99,-23.55,-46.63", "csv"),
    /UF inválida/
  );

  // CSV: prefixo de código IBGE inexistente
  assert.throws(
    () => parseArquivoIbge("codigo,nome,uf,latitude,longitude\n9950308,Fictício,SP,-23.55,-46.63", "csv"),
    /Prefixo de UF inválido/
  );

  // CSV: UF coerente (sigla ou código UF) e UF omitida (derivada do prefixo) continuam válidas
  const csvCodUf = parseArquivoIbge("codigo,nome,codigo_uf,latitude,longitude\n3550308,São Paulo,35,-23.55,-46.63", "csv");
  assert.equal(csvCodUf.municipios[0]?.uf, "SP");
  const csvSemUf = parseArquivoIbge("codigo,nome,latitude,longitude\n3550308,São Paulo,-23.55,-46.63", "csv");
  assert.equal(csvSemUf.municipios[0]?.uf, "SP");

  // JSON: UF diverge do prefixo do código IBGE
  assert.throws(
    () =>
      parseArquivoIbge(
        JSON.stringify({
          municipios: [{ codigo: "3550308", nome: "São Paulo", uf: "RJ", latitude: -23.55, longitude: -46.63 }],
        }),
        "json"
      ),
    /diverge/
  );

  // JSON: UF explícita inválida não é substituída em silêncio
  assert.throws(
    () =>
      parseArquivoIbge(
        JSON.stringify({
          municipios: [{ codigo: "3550308", nome: "São Paulo", uf: "XX", latitude: -23.55, longitude: -46.63 }],
        }),
        "json"
      ),
    /UF inválida/
  );
  assert.throws(
    () =>
      parseArquivoIbge(
        JSON.stringify({
          municipios: [{ codigo: "3550308", nome: "São Paulo", uf: 35, latitude: -23.55, longitude: -46.63 }],
        }),
        "json"
      ),
    /UF inválida/
  );

  // JSON: UF na lista `ufs` inconsistente com seu código
  assert.throws(
    () =>
      parseArquivoIbge(
        JSON.stringify({
          ufs: [{ codigo: "35", sigla: "RJ", nome: "São Paulo", regiao: "Sudeste" }],
          municipios: [{ codigo: "3550308", nome: "São Paulo", uf: "SP", latitude: -23.55, longitude: -46.63 }],
        }),
        "json"
      ),
    /UF inválida no JSON/
  );

  // JSON: UF omitida continua derivando do prefixo válido do código IBGE
  const jsonSemUf = parseArquivoIbge(
    JSON.stringify({
      municipios: [{ codigo: "3550308", nome: "São Paulo", latitude: -23.55, longitude: -46.63 }],
    }),
    "json"
  );
  assert.equal(jsonSemUf.municipios[0]?.uf, "SP");
});
