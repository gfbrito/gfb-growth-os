/**
 * HUB.11b: CNPJ numérico e alfanumérico.
 *   cd backend && node --import tsx --test src/utils/cnpjBr.test.ts
 * Vetores: 12.ABC.345/01DE-35 é o exemplo da documentação da Receita (IN RFB 2.229/2024); 00.000.000/0001-91,
 * 11.222.333/0001-81 e 11.444.777/0001-61 são CNPJs numéricos de uso corrente. Os demais foram GERADOS pelo
 * algoritmo (módulo 11, valor = ASCII - 48) e conferidos por um cálculo independente no próprio teste.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalCnpj, cnpjDigitosVerificadores, cnpjRaiz, formatCnpj, isCnpjAlfanumerico, isValidCnpj, mesmaRaizCnpj, normalizeCnpj,
} from "./cnpjBr.js";

const VALIDOS: Array<[string, string]> = [
  ["12ABC34501DE35", "12.ABC.345/01DE-35"],
  ["12.abc.345/01de-35", "12.ABC.345/01DE-35"],
  ["  12.ABC.345/01DE-35 ", "12.ABC.345/01DE-35"],
  ["00000000000191", "00.000.000/0001-91"],
  ["11.222.333/0001-81", "11.222.333/0001-81"],
  ["11444777000161", "11.444.777/0001-61"],
];

test("CNPJ válido (numérico e alfanumérico): canônico e formato", () => {
  for (const [entrada, fmt] of VALIDOS) {
    assert.equal(isValidCnpj(entrada), true, entrada);
    assert.equal(formatCnpj(entrada), fmt, entrada);
    assert.equal(canonicalCnpj(entrada), fmt.replace(/[./-]/g, ""), entrada);
  }
});

test("CNPJ inválido", () => {
  const ruins: unknown[] = [
    "", "   ", null, undefined, 12345678000195, {},
    "12ABC34501DE36",            // DV errado
    "12ABC34501DE53",            // DV trocado
    "12ABC34501D035",            // caractere alterado
    "12ABC34501DE3",             // curto
    "12ABC34501DE355",           // longo
    "12ABC34501DEAB",            // DV com letra
    "11222333000180",            // DV errado (numérico)
    "00000000000000", "11111111111111", "AAAAAAAAAAAAAA",
    "12ß34501DE006", "12ß34501DE06", "ß",   // toUpperCase(ß)=SS não pode virar CNPJ
    "１２ＡＢＣ34501DE35",        // largura total: não converte
    "12ABC34501DÉ35",            // acento
    "12ABC#34501DE35",           // símbolo
    "1222333000181",             // 13 dígitos: sem preenchimento de zeros
  ];
  for (const r of ruins) assert.equal(isValidCnpj(r), false, String(r));
});

test("DV conferido por cálculo independente em 500 bases pseudoaleatórias", () => {
  const alfa = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  const indep = (s: string) => { // pesos 2..9 da direita para a esquerda
    let soma = 0, p = 2;
    for (let i = s.length - 1; i >= 0; i--) { soma += (s.charCodeAt(i) - 48) * p; p = p === 9 ? 2 : p + 1; }
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  for (let k = 0; k < 500; k++) {
    let base = "";
    for (let i = 0; i < 12; i++) base += alfa[rnd() % alfa.length];
    const d1 = indep(base), d2 = indep(base + d1);
    assert.equal(cnpjDigitosVerificadores(base), `${d1}${d2}`, base);
    if (!/^(.)\1{11}$/.test(base)) assert.equal(isValidCnpj(`${base}${d1}${d2}`), true, base);
  }
});

test("raiz, agrupamento matriz/filial e alfanumérico", () => {
  assert.equal(cnpjRaiz("12.ABC.345/01DE-35"), "12ABC345");
  assert.equal(cnpjRaiz("12.ABC.345/01DE-36"), null);
  const base = "12ABC3450002"; // filial 0002 da mesma raiz
  const filial = base + cnpjDigitosVerificadores(base)!;
  assert.equal(mesmaRaizCnpj("12ABC34501DE35", filial), true);
  assert.equal(mesmaRaizCnpj("12ABC34501DE35", "11222333000181"), false);
  assert.equal(mesmaRaizCnpj("lixo", "lixo"), false);
  assert.equal(isCnpjAlfanumerico("12ABC34501DE35"), true);
  assert.equal(isCnpjAlfanumerico("11222333000181"), false);
  assert.equal(isCnpjAlfanumerico("12ABC34501DE36"), false);
});

test("normalizeCnpj: só maiúsculas e sem pontuação; idempotente", () => {
  assert.equal(normalizeCnpj("12.abc.345/01de-35"), "12ABC34501DE35");
  assert.equal(normalizeCnpj(normalizeCnpj("12.abc.345/01de-35")), "12ABC34501DE35");
  assert.equal(normalizeCnpj("12ABC*345"), null);
  assert.equal(normalizeCnpj(42), null);
  assert.equal(cnpjDigitosVerificadores("12ABC34501D"), null);
});
