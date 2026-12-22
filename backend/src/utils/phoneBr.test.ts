/**
 * HUB.11a: normalizadores puros de telefone BR.
 *   cd backend && node --import tsx --test src/utils/phoneBr.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DDD_UF, buildWaMeLink, contactKey, contactKeyString, extractWaMeContacts, extractWaMeLinks, isPersonalContact, parseWaLink,
  isValidDdd, normalizeE164Br, phoneType, sameContact,
} from "./phoneBr.js";

// [entrada, key, e164, type]
const OK: Array<[string, string, string | null, string]> = [
  // fixtures obrigatórios do plano (v04 2.3)
  ["tel:+5571999990000", "M557199990000", "+5571999990000", "M"],
  ["557199990000", "M557199990000", "+5571999990000", "M"], // wa_id antigo sem o 9
  ["tel:+557133334444", "F557133334444", "+557133334444", "F"],
  ["tel:+5571933334444", "M557133334444", "+5571933334444", "M"], // != fixo acima
  ["tel:+558001234567", "N558001234567", "+558001234567", "N"],
  ["0800 123 4567", "N558001234567", "+558001234567", "N"],
  ["tel:08001234567", "N558001234567", "+558001234567", "N"],
  ["tel:+551140041234", "U40041234", "+551140041234", "U"],
  ["tel:+552140041234", "U40041234", "+552140041234", "U"],
  ["4004-1234", "U40041234", null, "U"],
  ["tel:+557133334444;ext=21", "F557133334444", "+557133334444", "F"],
  ["tel:+557133334444,21", "F557133334444", "+557133334444", "F"],
  ["tel:+16505551234", "X16505551234", "+16505551234", "X"],
  ["tel:71999990000", "M557199990000", "+5571999990000", "M"],
  // formatos escritos de vários jeitos (mesmo número)
  ["+55 (71) 9 9999-0000", "M557199990000", "+5571999990000", "M"],
  ["5571999990000", "M557199990000", "+5571999990000", "M"],
  ["071999990000", "M557199990000", "+5571999990000", "M"],
  ["(71) 99999-0000", "M557199990000", "+5571999990000", "M"],
  ["71.99999.0000", "M557199990000", "+5571999990000", "M"],
  ["  71 9 9999 0000  ", "M557199990000", "+5571999990000", "M"],
  ["0055 71 99999-0000", "M557199990000", "+5571999990000", "M"],
  ["+55 071 99999-0000", "M557199990000", "+5571999990000", "M"],
  ["(71)99999-0000", "M557199990000", "+5571999990000", "M"],
  ["71 9999-0000", "M557199990000", "+5571999990000", "M"], // sem 9: ganha o 9 no E.164
  ["(71) 9999-0000", "M557199990000", "+5571999990000", "M"],
  ["https://wa.me/5571999990000?text=oi", "M557199990000", "+5571999990000", "M"],
  ["https://api.whatsapp.com/send?phone=5571999990000&text=oi", "M557199990000", "+5571999990000", "M"],
  ["whatsapp://send?phone=+5571999990000", "M557199990000", "+5571999990000", "M"],
  // prefixos de operadora
  ["015 71 99999-0000", "M557199990000", "+5571999990000", "M"],
  ["0 15 (71) 3333-4444", "F557133334444", "+557133334444", "F"],
  ["021 11 98765-4321", "M551187654321", "+5511987654321", "M"],
  ["0 41 11 3333-4444", "F551133334444", "+551133334444", "F"],
  // ramais
  ["(71) 3333-4444 ramal 21", "F557133334444", "+557133334444", "F"],
  ["71 3333-4444 ext. 5", "F557133334444", "+557133334444", "F"],
  ["71 3333-4444 x205", "F557133334444", "+557133334444", "F"],
  ["+55 71 3333-4444;21", "F557133334444", "+557133334444", "F"],
  // DDD 55 (RS) não é DDI
  ["(55) 99999-8888", "M555599998888", "+5555999998888", "M"],
  ["55 99999-8888", "M555599998888", "+5555999998888", "M"],
  ["5555999998888", "M555599998888", "+5555999998888", "M"],
  ["(55) 3333-4444", "F555533334444", "+555533334444", "F"],
  // fixos e celulares de várias praças
  ["11 3333-4444", "F551133334444", "+551133334444", "F"],
  ["(11) 98765-4321", "M551187654321", "+5511987654321", "M"],
  ["+55 21 2222-3333", "F552122223333", "+552122223333", "F"],
  ["(61) 98888-7777", "M556188887777", "+5561988887777", "M"],
  ["(92) 99123-4567", "M559291234567", "+5592991234567", "M"],
  ["(69) 98123-4567", "M556981234567", "+5569981234567", "M"],
  // não geográficos
  ["0300 313 1234", "N553003131234", "+553003131234", "N"],
  ["0500 123 4567", "N555001234567", "+555001234567", "N"],
  ["0900 123 4567", "N559001234567", "+559001234567", "N"],
  ["800 123 4567", "N558001234567", "+558001234567", "N"],
  ["+55 0800 123 4567", "N558001234567", "+558001234567", "N"],
  ["0303 11 3333-4444", "N0303113333 4444".replace(" ", ""), null, "N"],
  ["3003-1234", "U30031234", null, "U"],
  ["(11) 4003-1234", "U40031234", "+551140031234", "U"],
  ["4020 1234", "U40201234", null, "U"],
  ["tel:+55 21 4004 1234", "U40041234", "+552140041234", "U"],
  // estrangeiros: nunca ganham +55
  ["+1 (415) 555-0100", "X14155550100", "+14155550100", "X"],
  ["+351 912 345 678", "X351912345678", "+351912345678", "X"],
  ["00 351 912 345 678", "X351912345678", "+351912345678", "X"],
  ["+44 20 7946 0958", "X442079460958", "+442079460958", "X"],
  ["+54 9 11 2345-6789", "X5491123456789", "+5491123456789", "X"],
  ["+598 99 123 456", "X59899123456", "+59899123456", "X"],
  ["tel:+16505551234;ext=9", "X16505551234", "+16505551234", "X"],
];

test("contactKey: tabela de casos reais e de borda (válidos)", () => {
  for (const [raw, key, e164, type] of OK) {
    const r = contactKey(raw);
    assert.equal(r.ok, true, `${raw} deveria ser válido (${r.reason})`);
    assert.equal(r.key, key, `key de ${raw}`);
    assert.equal(r.e164, e164, `e164 de ${raw}`);
    assert.equal(r.type, type, `type de ${raw}`);
  }
});

const BAD: Array<[unknown, string]> = [
  ["tel:+55719999", "tamanho_invalido"],
  ["", "vazio"],
  ["   ", "vazio"],
  [null, "vazio"],
  [undefined, "vazio"],
  [12345, "vazio"],
  ["tel:", "vazio"],
  ["(  )", "vazio"],
  ["abc", "lixo"],
  ["71 99999-0000 ligar depois", "lixo"],
  ["1-800-FLOWERS", "lixo"],
  ["71+99999-0000", "lixo"],
  ["71/99999-0000", "lixo"],
  ["99999-0000", "sem_ddd"], // 9 dígitos sem DDD
  ["3333-4444", "sem_ddd"], // 8 dígitos sem DDD que não é número único
  ["1234", "tamanho_invalido"],
  ["00000000000", "repetido"],
  ["11111111111", "repetido"],
  ["(00) 00000-0000", "repetido"],
  ["+000000000", "repetido"],
  ["(10) 99999-0000", "ddd_invalido"],
  ["(20) 99999-0000", "ddd_invalido"],
  ["(23) 3333-4444", "ddd_invalido"],
  ["(36) 3333-4444", "ddd_invalido"],
  ["(52) 3333-4444", "ddd_invalido"],
  ["(72) 3333-4444", "ddd_invalido"],
  ["(80) 3333-4444", "ddd_invalido"],
  ["(90) 3333-4444", "ddd_invalido"],
  ["+55 10 99999-0000", "ddd_invalido"],
  ["(71) 88888-0000", "celular_invalido"], // 9 dígitos que não começam com 9
  ["(71) 1333-4444", "fixo_invalido"],
  ["(71) 0333-4444", "fixo_invalido"],
  ["71999990000123", "tamanho_invalido"], // 14 dígitos
  ["55719999900001", "tamanho_invalido"],
  ["7199999000012", "tamanho_invalido"], // 13 dígitos sem 55
  ["557199999", "sem_ddd"], // 55 + 7 dígitos: 9 dígitos sem DDD
  ["+55 71 99999-00001", "tamanho_invalido"],
  ["+55 7", "tamanho_invalido"],
  ["+1234567890123456", "internacional_invalido"], // > 15 dígitos
  ["+1234567", "internacional_invalido"], // < 8
  ["+0123456789", "internacional_invalido"],
  ["00", "repetido"],
];

test("contactKey: inválidos devolvem ok=false com motivo, sem forçar +55", () => {
  for (const [raw, reason] of BAD) {
    const r = contactKey(raw as string);
    assert.equal(r.ok, false, `${String(raw)} deveria ser inválido`);
    assert.equal(r.key, null);
    assert.equal(r.e164, null);
    assert.equal(r.type, null);
    assert.equal(r.reason, reason, `motivo de ${String(raw)}`);
  }
});

test("número de 13 dígitos: com 55 é celular; sem 55 é inválido", () => {
  assert.equal(contactKey("5571999990000").key, "M557199990000");
  assert.equal(contactKey("7199999000012").ok, false);
  assert.equal(contactKey("+5571999990000").e164, "+5571999990000");
});

test("separa celular com 9 de fixo no mesmo DDD (o bug da waKey)", () => {
  const cel = contactKey("(71) 9 3333-4444");
  const fixo = contactKey("(71) 3333-4444");
  assert.notEqual(cel.key, fixo.key);
  assert.equal(cel.type, "M");
  assert.equal(fixo.type, "F");
  assert.equal(sameContact("(71) 93333-4444", "(71) 3333-4444"), false);
});

test("celular com e sem o 9º dígito = mesma chave", () => {
  assert.equal(sameContact("(71) 99999-0000", "(71) 9999-0000"), true);
  assert.equal(sameContact("557199990000", "+55 71 9 9999-0000"), true);
  assert.equal(contactKey("(71) 9999-0000").flags.semNonoDigito, true);
  assert.equal(contactKey("(71) 99999-0000").flags.semNonoDigito, undefined);
});

test("mesmo número escrito de formas diferentes colapsa na mesma chave", () => {
  const forms = [
    "+55 71 99999-0000", "5571999990000", "(71) 99999-0000", "071 99999-0000", "0055 71 99999 0000",
    "tel:+5571999990000", "wa.me/5571999990000", "https://wa.me/5571999990000?text=ol%C3%A1", "71999990000",
    "71 9999-0000", "557199990000", " +55(71)99999.0000 ", "015 71 99999-0000", "tel:+5571999990000;ext=3",
  ];
  const keys = new Set(forms.map((f) => contactKeyString(f)));
  assert.deepEqual([...keys], ["M557199990000"]);
});

test("U: mesmo número único em DDDs diferentes; N: formatos do 0800", () => {
  assert.equal(contactKeyString("+55 11 4004-1234"), contactKeyString("+55 21 4004-1234"));
  assert.equal(contactKeyString("4004-1234"), "U40041234");
  const n = ["0800 123 4567", "08001234567", "+55 800 123 4567", "tel:+558001234567", "0800-123-4567", "(0800) 123 4567"];
  for (const f of n) assert.equal(contactKeyString(f), "N558001234567", f);
});

test("personal: 0800/0300/0303/4004 não são contato pessoal", () => {
  for (const f of ["0800 123 4567", "0300 313 1234", "0303 11 3333-4444", "4004-1234", "+55 11 3003 1234", "0500 123 4567"]) {
    assert.equal(isPersonalContact(f), false, f);
    assert.equal(contactKey(f).ok, true, f);
  }
  for (const f of ["(71) 99999-0000", "(71) 3333-4444", "+1 415 555 0100"]) assert.equal(isPersonalContact(f), true, f);
  assert.equal(isPersonalContact("lixo"), false);
  assert.equal(isPersonalContact(""), false);
  assert.equal(buildWaMeLink("0800 123 4567"), null);
  assert.equal(buildWaMeLink("4004-1234"), null);
});

test("fixo vs celular: tipos e e164", () => {
  assert.equal(phoneType("(11) 3333-4444"), "F");
  assert.equal(phoneType("(11) 93333-4444"), "M");
  assert.equal(phoneType("(11) 7333-4444"), "M"); // 8 dígitos começando por 6-9: celular antigo
  assert.equal(phoneType("(11) 5333-4444"), "F");
  assert.equal(phoneType("+1 415 555 0100"), "X");
  assert.equal(phoneType("abc"), null);
  assert.equal(normalizeE164Br("(11) 7333-4444"), "+5511973334444");
});

test("DDD: todos os 67 oficiais valem; os que não existem são rejeitados", () => {
  assert.equal(Object.keys(DDD_UF).length, 67);
  for (const ddd of Object.keys(DDD_UF)) {
    assert.equal(contactKey(`(${ddd}) 99999-0001`).ok, true, ddd);
    assert.equal(contactKey(`${ddd} 3333-4001`).type, "F", ddd);
  }
  const invalid = ["10", "20", "23", "25", "26", "29", "30", "36", "39", "40", "50", "52", "56", "57", "58", "59", "60", "70", "72", "76", "78", "80", "90"];
  for (const ddd of invalid) {
    assert.equal(isValidDdd(ddd), false, ddd);
    assert.equal(contactKey(`${ddd} 99999-0001`).reason, "ddd_invalido", ddd);
  }
  assert.equal(contactKey("(71) 99999-0000").uf, "BA");
  assert.equal(contactKey("(11) 99999-0000").uf, "SP");
});

test("flags: semDDI, extension, operadora, dddForaPraca, suspeito", () => {
  assert.equal(contactKey("71999990000").flags.semDDI, true);
  assert.equal(contactKey("+5571999990000").flags.semDDI, undefined);
  assert.equal(contactKey("tel:+557133334444;ext=21").flags.extension, "21");
  assert.equal(contactKey("tel:+557133334444,21").flags.extension, "21");
  assert.equal(contactKey("71 3333-4444 ramal 105").flags.extension, "105");
  assert.equal(contactKey("015 71 99999-0000").flags.operadora, "15");
  assert.equal(contactKey("(71) 99999-0000", { uf: "SP" }).flags.dddForaPraca, true);
  assert.equal(contactKey("(71) 99999-0000", { uf: "ba" }).flags.dddForaPraca, undefined);
  assert.equal(contactKey("(71) 99999-0000").flags.dddForaPraca, undefined);
  assert.equal(contactKey("(71) 99999-9999").flags.suspeito, true);
  assert.equal(contactKey("(71) 99999-9999").ok, true);
  assert.equal(contactKey("+1 415 555 0100", { uf: "SP" }).flags.dddForaPraca, undefined);
});

test("estrangeiro: isBR=false, sem DDD, nunca vira +55", () => {
  const r = contactKey("+1 415 555 0100");
  assert.equal(r.isBR, false);
  assert.equal(r.ddd, null);
  assert.equal(r.e164, "+14155550100");
  assert.equal(contactKey("(71) 99999-0000").isBR, true);
  // "+55" com número inválido NUNCA cai em estrangeiro
  assert.equal(contactKey("+55 99").ok, false);
  assert.equal(contactKey("+55 10 99999-0000").ok, false);
  // 11 dígitos sem + de um país estrangeiro não é forçado a BR válido
  assert.equal(contactKey("14155550100").ok, false); // DDD 14 + 9 dígitos que não começam com 9
});

test("ramal inválido/lista não vira número", () => {
  assert.equal(contactKey("71 3333-4444, 71 3333-5555").ok, false);
  assert.equal(contactKey("71 3333-4444 / 71 3333-5555").ok, false);
});

test("caracteres unicode: espaço não separável, hífen longo, dígitos largos", () => {
  assert.equal(contactKeyString("+55\u00a0(71)\u00a099999\u20130000"), "M557199990000");
  assert.equal(contactKeyString("\uff0b\uff15\uff15 71 99999-0000"), "M557199990000");
});

test("propriedade: chave é idempotente e vem do e164", () => {
  const forms = ["(71) 99999-0000", "(71) 3333-4444", "+1 415 555 0100", "0800 123 4567", "(11) 4004-1234", "(71) 9999-0000"];
  for (const f of forms) {
    const a = contactKey(f);
    if (a.e164) assert.equal(contactKey(a.e164).key, a.key, f);
  }
});

test("buildWaMeLink", () => {
  assert.equal(buildWaMeLink("(71) 99999-0000"), "https://wa.me/5571999990000");
  assert.equal(buildWaMeLink("(71) 9999-0000"), "https://wa.me/5571999990000");
  assert.equal(buildWaMeLink("(71) 3333-4444"), "https://wa.me/557133334444");
  assert.equal(buildWaMeLink("+1 415 555 0100"), "https://wa.me/14155550100");
  assert.equal(buildWaMeLink("(71) 99999-0000", { text: "Olá, quero o preço!" }), "https://wa.me/5571999990000?text=Ol%C3%A1%2C%20quero%20o%20pre%C3%A7o!");
  assert.equal(buildWaMeLink("(71) 99999-0000", { text: "   " }), "https://wa.me/5571999990000");
  assert.equal(buildWaMeLink("(71) 99999-0000", { text: null }), "https://wa.me/5571999990000");
  assert.equal(buildWaMeLink("lixo"), null);
  assert.equal(buildWaMeLink(""), null);
  assert.equal(buildWaMeLink(null), null);
  assert.equal(buildWaMeLink("(10) 99999-0000"), null);
});

test("extractWaMeLinks: formas de link, texto e pontuação", () => {
  const txt = "Fale: https://wa.me/5571999990000?text=ol%C3%A1%20tudo. Ou api.whatsapp.com/send?phone=557133334444&text=oi, ou whatsapp://send?phone=+14155550100 e wa.me/message/ABC123XYZ.";
  const l = extractWaMeLinks(txt);
  assert.equal(l.length, 4);
  assert.equal(l[0].kind, "phone");
  assert.equal(l[0].contact?.key, "M557199990000");
  assert.equal(l[0].text, "olá tudo");
  assert.equal(l[0].url, "https://wa.me/5571999990000?text=ol%C3%A1%20tudo");
  assert.equal(l[1].contact?.key, "F557133334444");
  assert.equal(l[1].text, "oi");
  assert.equal(l[2].contact?.key, "X14155550100");
  assert.equal(l[3].kind, "message");
  assert.equal(l[3].contact, null);
  assert.deepEqual(extractWaMeContacts(txt).map((c) => c.key), ["M557199990000", "F557133334444", "X14155550100"]);
});

test("extractWaMeLinks: wa.me sem número, número ruim, entradas vazias, duplicatas", () => {
  assert.deepEqual(extractWaMeLinks(""), []);
  assert.deepEqual(extractWaMeLinks(null), []);
  assert.deepEqual(extractWaMeLinks("sem link nenhum 71 99999-0000"), []);
  const bad = extractWaMeLinks("https://wa.me/123");
  assert.equal(bad.length, 1);
  assert.equal(bad[0].contact?.ok, false);
  assert.deepEqual(extractWaMeContacts("https://wa.me/123"), []);
  const dup = extractWaMeContacts("wa.me/5571999990000 e https://wa.me/557199990000 e wa.me/+55%2071%2099999-0000");
  assert.deepEqual(dup.map((c) => c.key), ["M557199990000"]);
  assert.equal(extractWaMeLinks("https://wa.me/qr/ABCDEF")[0].kind, "message");
  assert.doesNotThrow(() => extractWaMeLinks("https://wa.me/5571999990000?text=%E0%A4%A")); // decode inválido não quebra
});

test("pureza: sem efeito colateral e determinístico", () => {
  const a = contactKey("(71) 99999-0000", { uf: "SP" });
  const b = contactKey("(71) 99999-0000", { uf: "SP" });
  assert.deepEqual(a, b);
  assert.ok(Object.isFrozen(DDD_UF));
});

test("link wa.me é sempre E.164: estrangeiro sem + não vira celular BR", () => {
  const sg = contactKey("https://wa.me/6591234567");
  assert.equal(sg.key, "X6591234567");
  assert.equal(sg.e164, "+6591234567");
  assert.equal(sg.isBR, false);
  assert.equal(contactKey("+6591234567").key, sg.key);
  assert.notEqual(sg.key, contactKey("(65) 99123-4567").key);
  assert.equal(extractWaMeLinks("https://wa.me/6591234567")[0].contact?.key, "X6591234567");
  assert.equal(extractWaMeLinks("api.whatsapp.com/send?phone=6591234567")[0].contact?.key, "X6591234567");
  assert.equal(buildWaMeLink("https://wa.me/6591234567"), "https://wa.me/6591234567");
  // ida e volta link -> contactKey -> link
  for (const l of ["https://wa.me/5571999990000", "https://wa.me/557133334444", "https://wa.me/14155550100", "https://wa.me/351912345678", "https://wa.me/6591234567"]) {
    assert.equal(buildWaMeLink(l), l, l);
  }
  assert.equal(contactKey("wa.me/5571999990000").key, "M557199990000");
});

test("link wa.me com número BR sem 55: wa_sem_ddi", () => {
  for (const l of ["https://wa.me/11999998888", "wa.me/71999990000", "https://api.whatsapp.com/send?phone=11999998888"]) {
    const r = extractWaMeLinks(l)[0].contact;
    assert.equal(r?.ok, false, l);
    assert.equal(r?.reason, "wa_sem_ddi", l);
    assert.equal(buildWaMeLink(l), null, l);
  }
  assert.equal(contactKey("https://wa.me/011999998888").ok, false);
  assert.deepEqual(extractWaMeContacts("wa.me/11999998888"), []);
  // texto livre (não link) segue a regra nacional
  assert.equal(contactKey("11999998888").key, "M551199998888");
});

test("link com número no caminho e em ?phone= diferentes: caminho vence, flag conflito_link, três chamadores iguais", () => {
  const url = "https://wa.me/14155550100?phone=351912345678";
  const a = contactKey(url);
  const b = extractWaMeLinks(url)[0].contact;
  const c = extractWaMeContacts(`veja ${url}.`)[0];
  assert.equal(a.key, "X14155550100");
  assert.equal(b?.key, a.key);
  assert.equal(c.key, a.key);
  assert.equal(a.flags.conflito_link, true);
  assert.equal(b?.flags.conflito_link, true);
  assert.notEqual(a.key, contactKey("+351912345678").key);
  assert.equal(buildWaMeLink(url), "https://wa.me/14155550100");
  // BR no caminho, estrangeiro na consulta (e o inverso)
  const br = "wa.me/5571999990000?phone=14155550100";
  assert.equal(contactKey(br).key, "M557199990000");
  assert.equal(extractWaMeLinks(br)[0].contact?.key, "M557199990000");
  assert.equal(contactKey("wa.me/14155550100?phone=5571999990000").key, "X14155550100");
  // mesmo número nos dois lugares: sem conflito
  assert.equal(contactKey("wa.me/5571999990000?phone=+55 71 99999-0000").flags.conflito_link, undefined);
  // ?phone= vale em /send e em wa.me sem número no caminho
  assert.equal(contactKey("https://api.whatsapp.com/send?phone=5571999990000").key, "M557199990000");
  assert.equal(contactKey("https://api.whatsapp.com/send/?phone=5571999990000&text=oi").key, "M557199990000");
  assert.equal(contactKey("https://wa.me/?phone=5571999990000").key, "M557199990000");
  assert.equal(contactKey("https://wa.me/message/ABC?phone=5571999990000").ok, false); // caminho não numérico: sem número
  assert.equal(extractWaMeLinks("https://wa.me/message/ABC?phone=5571999990000")[0].kind, "message");
});

test("kind message/qr sai só de host + caminho, nunca da consulta", () => {
  for (const kind of ["message", "qr"]) {
    const num = `https://wa.me/14155550100?text=wa.me/${kind}/ABC`;
    const l = extractWaMeLinks(num)[0];
    assert.equal(l.kind, "phone", num);
    assert.equal(l.contact?.key, "X14155550100", num);
    assert.equal(contactKey(num).key, "X14155550100", num);
    assert.deepEqual(extractWaMeContacts(num).map((c) => c.key), ["X14155550100"], num);
    assert.equal(parseWaLink(num)?.kind, "phone");
    const frag = `https://wa.me/5571999990000#wa.me/${kind}/ABC`;
    assert.equal(extractWaMeLinks(frag)[0].kind, "phone");
    assert.equal(extractWaMeLinks(frag)[0].contact?.key, "M557199990000");
    // caminhos reais
    const real = `https://wa.me/${kind}/ABC123`;
    assert.equal(extractWaMeLinks(real)[0].kind, "message", real);
    assert.equal(extractWaMeLinks(real)[0].contact, null);
    assert.equal(parseWaLink(real)?.kind, "message");
    assert.equal(contactKey(real).ok, false);
    assert.deepEqual(extractWaMeContacts(real), []);
  }
  assert.equal(extractWaMeLinks("https://api.whatsapp.com/send?phone=5571999990000&text=wa.me/message/X")[0].contact?.key, "M557199990000");
});

// [entrada, chave esperada (null = sem contato), flags esperadas, testar também em texto livre]
const LINKS: Array<[string, string | null, Partial<Record<string, boolean>>?, boolean?]> = [
  ["https://wa.me/5571999990000", "M557199990000"],
  ["https://wa.me/5571999990000#?phone=14155550100", "M557199990000"], // ?phone no fragmento é ignorado
  ["https://api.whatsapp.com/send#?phone=5571999990000", null], // /send sem phone de verdade
  ["https://api.whatsapp.com/send?phone=5571999990000#?phone=14155550100", "M557199990000"],
  ["https://api.whatsapp.com/send?phone=5571999990000&phone=14155550100", "M557199990000"], // repetido: o primeiro
  ["https://wa.me/?phone=5571999990000&phone=14155550100", "M557199990000"],
  ["https://wa.me/%2B5571999990000", "M557199990000"],
  ["https://wa.me/?phone=%2B5571999990000", "M557199990000"],
  ["https://api.whatsapp.com/send?phone=%2B55%2071%2099999-0000", "M557199990000"],
  ["HTTPS://WA.ME/5571999990000", "M557199990000"],
  ["HTTPS://WA.ME/5571999990000?TEXT=oi", "M557199990000"],
  ["https://API.WhatsApp.com/send?phone=5571999990000", "M557199990000"],
  ["https://www.wa.me/5571999990000", "M557199990000"],
  ["www.wa.me/5571999990000", "M557199990000"],
  ["wa.me/5571999990000", "M557199990000"],
  ["//wa.me/5571999990000", "M557199990000", undefined, false], // protocol-relative
  ["https://web.whatsapp.com/send?phone=5571999990000", "M557199990000"],
  ["whatsapp://send?phone=5571999990000", "M557199990000"],
  ["WhatsApp://send/?phone=5571999990000&text=oi", "M557199990000"],
  ["whatsapp://other?phone=5571999990000", null],
  ["https://x@wa.me/5571999990000", "M557199990000"], // userinfo ignorado
  ["https://user:pw@wa.me/5571999990000?text=oi", "M557199990000"],
  ["https://wa.me:443/5571999990000", "M557199990000"], // porta
  ["https://wa.me:8080/5571999990000", "M557199990000"],
  ["https://wa.me//5571999990000", "M557199990000"], // barra dupla
  ["https://wa.me///5571999990000", "M557199990000"],
  ["https://wa.me/5571999990000/", "M557199990000"],
  ["https://wa.me/5571999990000/extra", null], // caminho não numérico: sem número
  ["https://wa.me/5571%2099999%200000", "M557199990000", undefined, false], // espaços codificados
  ["  https://wa.me/5571999990000  ", "M557199990000", undefined, false], // espaços em volta
  ["https://wa.me/ 5571999990000", "M557199990000", undefined, false],
  ["https://wa.me.evil.com/5571999990000", null], // host falso
  ["https://evilwa.me/5571999990000", null],
  ["https://wa.me.evil.com/?phone=5571999990000", null],
  ["https://evil.com/wa.me/5571999990000", null],
  ["https://evil.com/?u=wa.me/5571999990000", null],
  ["https://notwhatsapp.com/send?phone=5571999990000", null],
  ["https://api.whatsapp.com.evil.com/send?phone=5571999990000", null],
  ["https://wa.me@evil.com/5571999990000", null], // o host real é evil.com
  ["ftp://wa.me/5571999990000", null],
  ["https://wa.me/14155550100?phone=351912345678", "X14155550100", { conflito_link: true }],
  ["https://wa.me/5571999990000?phone=5571999990000", "M557199990000", { conflito_link: false }],
  ["https://wa.me/14155550100?text=wa.me/message/ABC", "X14155550100"],
  ["https://wa.me/message/ABC?phone=5571999990000", null],
  ["https://wa.me/qr/ABC#5571999990000", null],
  ["https://wa.me/6591234567", "X6591234567"],
  ["https://wa.me/11999998888", null],
  ["https://wa.me/?phone=", null],
  ["https://wa.me/", null],
  ["whatsapp://evil/../send?phone=5571999990000", null],
  ["whatsapp://send/../x?phone=5571999990000", null],
  ["whatsapp://evil/send?phone=5571999990000", null],
  ["whatsapp://SEND?phone=5571999990000", "M557199990000"],
  ["whatsapp://send/?phone=5571999990000", "M557199990000"],
  ["https://%77a.me/5571999990000", "M557199990000"], // host percent-encoded
  ["https://\uff57\uff41.\uff4d\uff45/5571999990000", "M557199990000"], // largura total
  ["https://api.\uff57hatsapp.com/send?phone=5571999990000", "M557199990000"],
  ["https://%77a.me.evil.com/5571999990000", null],
];

test("tabela adversarial de links: contactKey, extractWaMeLinks e extractWaMeContacts concordam", () => {
  assert.ok(LINKS.length >= 30);
  for (const [input, key, flags, textual] of LINKS) {
    const a = contactKey(input);
    assert.equal(a.key, key, `contactKey: ${input}`);
    for (const [name, val] of Object.entries(flags ?? {})) {
      assert.equal(Boolean((a.flags as Record<string, unknown>)[name]), val, `${name}: ${input}`);
    }
    if (textual === false) continue;
    const text = `veja ${input} obrigado`;
    const b = extractWaMeLinks(text).find((l) => l.kind === "phone")?.contact?.key ?? null;
    const c = extractWaMeContacts(text)[0]?.key ?? null;
    assert.equal(b, key, `extractWaMeLinks: ${input}`);
    assert.equal(c, key, `extractWaMeContacts: ${input}`);
    if (key) assert.equal(buildWaMeLink(input), `https://wa.me/${a.e164!.slice(1)}`, `buildWaMeLink: ${input}`);
  }
});

test("host falso não gera nenhum link no texto livre", () => {
  assert.deepEqual(extractWaMeLinks("https://wa.me.evil.com/5571999990000 e evilwa.me/5571999990000"), []);
});
