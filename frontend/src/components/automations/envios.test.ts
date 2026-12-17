// @ts-nocheck — teste node:test (rodar: node --test src/components/automations/envios.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { pausadoPorEmergencia, podeRetomarPelaTela, horaBrasilia, igEnviosUiLigada, mensagemErroEnvios, podePausarEnvios, resumoEstado, textoCamada, textoFluxo, validarMotivo } from './envios.ts';

test('chave: só "1" liga', () => {
  assert.equal(igEnviosUiLigada('1'), true);
  for (const v of ['true', '', undefined, null, '0']) assert.equal(igEnviosUiLigada(v), false);
});

test('pausar e retomar: só OWNER e ADMIN', () => {
  assert.equal(podePausarEnvios('OWNER'), true);
  assert.equal(podePausarEnvios('ADMIN'), true);
  for (const r of ['GESTOR', 'CLIENT', 'COLLABORATOR', null, undefined]) assert.equal(podePausarEnvios(r), false);
});

test('texto da camada: ligado, desligado pela agência e pausa do cliente com quem e motivo', () => {
  assert.equal(textoCamada({ camada: 'geral', segura: false, motivo: null, desde: null, porNome: null }), 'Ligado');
  assert.equal(horaBrasilia('2026-12-17T12:30:00Z'), '17/12 às 09:30');
  assert.equal(
    textoCamada({ camada: 'geral', segura: true, motivo: 'incidente', desde: '2026-12-17T12:30:00Z', porNome: null }),
    'Desligado desde 17/12 às 09:30 pela agência: incidente',
  );
  assert.equal(
    textoCamada({ camada: 'cliente', origem: 'tela', segura: true, motivo: 'revisar texto', desde: '2026-12-17T12:30:00Z', porNome: 'Ana' }),
    'Pausado desde 17/12 às 09:30 por Ana: revisar texto',
  );
  assert.match(textoCamada({ camada: 'cliente', origem: 'emergencia', segura: true, motivo: null, desde: null, porNome: null }), /freio de emergência/);
  assert.match(textoCamada({ camada: 'motor', segura: true, motivo: null, desde: null, porNome: null }), /ainda não foi liberado/);
});

test('resumo dos três estados', () => {
  assert.match(resumoEstado({ estado: 'ligado', fluxos: [] }), /Não há automação ligada/);
  assert.match(resumoEstado({ estado: 'ligado', fluxos: [{}] }), /liberados\.$/);
  assert.match(resumoEstado({ estado: 'pausado', fluxos: [] }), /parados/);
  assert.match(resumoEstado({ estado: 'segurado_teto', fluxos: [{ estado: 'segurado_teto' }] }), /^1 automação bateu o limite do dia/);
  assert.match(resumoEstado({ estado: 'segurado_teto', fluxos: [{ estado: 'segurado_teto' }, { estado: 'segurado_teto' }] }), /^2 automações bateram/);
});

test('texto do fluxo: segurado mostra uso, limite e volta', () => {
  const f = { id: 'f', nome: 'G', estado: 'segurado_teto', motivo: 'm', usadoHoje: 50, teto: 50, voltaEm: '2026-12-18T11:05:00Z' };
  assert.equal(textoFluxo(f, true), 'Segurado: usou 50 de 50 mensagens hoje; volta em 18/12 às 08:05.');
  assert.equal(textoFluxo({ ...f, estado: 'ligado', usadoHoje: 3 }, true), 'Ligado: usou 3 de 50 mensagens hoje.');
  assert.equal(textoFluxo({ ...f, estado: 'ligado' }, false), 'Ligado.');
  assert.equal(textoFluxo({ ...f, estado: 'pausado' }, true), 'Pausado junto com o cliente.');
});

test('motivo e mensagens de erro', () => {
  assert.equal(validarMotivo('  '), 'Escreva o motivo da pausa.');
  assert.equal(validarMotivo('ok'), null);
  assert.match(validarMotivo('a'.repeat(201)), /até 200/);
  assert.equal(mensagemErroEnvios(403), 'Só o dono ou um administrador pausa ou retoma os envios.');
  assert.match(mensagemErroEnvios(0), /Sem conexão/);
  assert.equal(mensagemErroEnvios(400, 'MOTIVO_OBRIGATORIO'), 'Escreva o motivo da pausa.');
});

test('retomar: só a pausa da tela; emergência ou origem desconhecida não oferece Retomar', () => {
  const e = (origem) => ({ camadas: [{ camada: 'cliente', segura: true, origem }] });
  assert.equal(podeRetomarPelaTela(e('tela')), true);
  assert.equal(pausadoPorEmergencia(e('tela')), false);
  for (const o of ['emergencia', null, undefined]) {
    assert.equal(podeRetomarPelaTela(e(o)), false);
    assert.equal(pausadoPorEmergencia(e(o)), true);
  }
  assert.equal(pausadoPorEmergencia({ camadas: [{ camada: 'cliente', segura: false }] }), false);
  assert.equal(mensagemErroEnvios(409, 'PAUSA_DE_EMERGENCIA').includes('freio de emergência'), true);
});
