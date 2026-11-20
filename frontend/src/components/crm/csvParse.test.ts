// @ts-nocheck — teste node:test (rodar: node --import tsx --test); o tsconfig do app não carrega os tipos do Node
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseCsvObjects, detectCsvDelimiter } from './csvParse.ts';

test('vírgula entre aspas não divide o campo', () => {
  assert.deepEqual(parseCsv('nome,obs\n"Silva, João","ok"'), [['nome', 'obs'], ['Silva, João', 'ok']]);
});

test('aspas escapadas e quebra de linha dentro de aspas', () => {
  assert.deepEqual(parseCsv('a,b\n"diz ""oi""","l1\nl2"'), [['a', 'b'], ['diz "oi"', 'l1\nl2']]);
});

test('CRLF, BOM e linhas vazias', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n1,2\r\n\r\n3,4\r\n'), [['a', 'b'], ['1', '2'], ['3', '4']]);
});

test('detecta ponto e vírgula (planilha pt-BR) e ignora ; entre aspas', () => {
  assert.equal(detectCsvDelimiter('Nome;Valor\nA;1,50'), ';');
  assert.equal(detectCsvDelimiter('"a;b",c\n1,2'), ',');
  assert.deepEqual(parseCsvObjects('Nome;Valor\nAna;1,50'), [{ Nome: 'Ana', Valor: '1,50' }]);
});

test('campo vazio entre aspas e colunas faltando', () => {
  assert.deepEqual(parseCsv('a,b,c\n"",x'), [['a', 'b', 'c'], ['', 'x']]);
  assert.deepEqual(parseCsvObjects('a,b,c\n1'), [{ a: '1', b: '', c: '' }]);
});

test('sem quebra final e só cabeçalho', () => {
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsvObjects('a,b'), []);
});
