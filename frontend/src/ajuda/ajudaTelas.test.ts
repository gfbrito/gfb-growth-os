// @ts-nocheck — teste node:test; ajuda "?" das demais telas (3.8/2)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { montarAjuda } from './ajudaPapel.ts';
import { TELAS_POR_PAPEL, TEXTOS } from './ajudaTextos.ts';
import { ROTAS } from '../routes.ts';
import { DEFAULT_ENABLED_TABS } from '../config/tabs.ts';

const PAPEIS = ['OWNER', 'ADMIN', 'GESTOR', 'CLIENT', 'COLLABORATOR'];
const ABAS = ['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'automacoes', 'whatsapp', 'media'];
const ler = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');

test('toda aba do menu tem ajuda; atendente não tem a de Tarefas', () => {
  assert.deepEqual([...DEFAULT_ENABLED_TABS].sort(), [...ABAS].sort());
  for (const aba of ABAS) {
    assert.ok(TEXTOS[aba], aba);
    for (const p of PAPEIS) {
      const a = montarAjuda(aba, p);
      if (aba === 'tasks' && p === 'COLLABORATOR') { assert.equal(a, null); continue; }
      assert.equal(a.blocos.length, 3, `${aba}/${p}`);
      for (const b of a.blocos) assert.ok(b.texto.trim().length > 20, `${aba}/${p}/${b.chave}`);
    }
  }
  assert.ok(!TELAS_POR_PAPEL.COLLABORATOR.includes('tasks'));
  assert.ok(TELAS_POR_PAPEL.CLIENT.includes('tasks'));
});

test('o texto de cada aba muda por papel (agência x gestor x cliente x atendente)', () => {
  for (const aba of ABAS) {
    const t = (p) => montarAjuda(aba, p)?.blocos[2].texto;
    assert.notEqual(t('OWNER'), t('CLIENT'), aba);
    if (aba !== 'tasks') assert.notEqual(t('CLIENT'), t('COLLABORATOR'), aba);
  }
});

test('textos conferem com as permissões reais do backend', () => {
  const t = (aba, p, i = 2) => montarAjuda(aba, p).blocos[i].texto;
  // Tráfego e Relatórios: cliente e atendente só consultam
  for (const aba of ['traffic', 'reports']) for (const p of ['CLIENT', 'COLLABORATOR']) assert.match(t(aba, p), /consulta|acompanha/, `${aba}/${p}`);
  for (const p of ['OWNER', 'ADMIN', 'GESTOR']) assert.match(t('reports', p), /envia o relatório/);
  // Automações: ativar e desativar só dono e administrador
  assert.match(t('automacoes', 'OWNER'), /ativa e desativa/);
  assert.match(t('automacoes', 'GESTOR'), /Ativar e desativar fluxos é com o dono e os administradores/);
  assert.match(t('automacoes', 'CLIENT'), /Criar, publicar, ativar e aprovar sugestões é com a agência/);
  // CRM: mensagens em massa e segredos de venda não são do cliente nem do atendente nem (segredos) do gestor
  assert.match(t('crm', 'CLIENT'), /Mensagens em massa e os segredos da conexão de vendas ficam com a agência/);
  assert.match(t('crm', 'COLLABORATOR'), /Excluir, importar, exportar, configurar e mandar mensagens em massa ficam/);
  assert.match(t('crm', 'GESTOR'), /segredos da conexão de vendas ficam com o dono e os administradores/);
  assert.ok(!/segredos/.test(t('crm', 'COLLABORATOR')));
  // WhatsApp e Mídia: atendente não cadastra número, não exclui lançamento nem apaga arquivo
  assert.match(t('whatsapp', 'COLLABORATOR'), /ficam com o dono da conta ou com a agência/);
  assert.match(t('media', 'COLLABORATOR'), /Apagar fica com o dono da conta/);
  assert.match(t('media', 'CLIENT'), /apaga arquivos/);
  // Tarefas: rotinas só dono e administrador
  assert.match(t('tasks', 'GESTOR'), /rotinas de repetição ficam com o dono e os administradores/);
  // Orgânico: atendente não atualiza dados nem ajusta temas
  assert.match(t('organic', 'COLLABORATOR'), /fica com o dono da conta ou com a agência/);
  assert.match(t('organic', 'CLIENT'), /pede atualização de dados/);
});

test('só promete o que depende de liberação com "liberado"; nada de promessa irrestrita para GESTOR', () => {
  for (const aba of ABAS) {
    const g = montarAjuda(aba, 'GESTOR').blocos[2].texto;
    assert.ok(/liberad/.test(g), `GESTOR/${aba}`);
  }
});

test('regras da 9.3 nos textos novos', () => {
  const jargao = /inst[aâ]ncia|gateway|token|webhook|pareado/i;
  const promessa = /de forma simples|simples e seguro|segur[oa]|r[aá]pid|f[aá]cil|facilmente|sem esfor/i;
  for (const aba of ABAS) {
    const t = TEXTOS[aba];
    const todos = [t.titulo, t.oQueE, t.seNaoFunciona, ...Object.values(t.seNaoFuncionaPorPapel), ...Object.values(t.noSeuPapel)];
    for (const x of todos) {
      assert.ok(!/[\u2014\u2013]/.test(x) && !/\p{Extended_Pictographic}/u.test(x), `${aba}: ${x}`);
      assert.ok(!jargao.test(x) && !promessa.test(x), `${aba}: ${x}`);
      assert.ok(!/janela de resposta|temperatura|etapa/i.test(x), `${aba}: ${x}`);
      for (const f of x.split(/(?<=[.!?])\s+/)) assert.ok(f.length <= 200, `frase longa em ${aba}: ${f}`);
    }
  }
});

test('fiação: App liga o "?" na aba aberta, mesma chave, Esc e foco na mesma base, CSS sem posição flutuante', () => {
  const app = ler('../App.tsx');
  assert.ok(app.includes('<AjudaPapel key={shownTab} tela={shownTab} />'));
  assert.ok(ler('../components/ui/ajuda.css').includes('.gfb-ajuda-tela:empty'));
  assert.ok(!/position:\s*(fixed|absolute)/.test(ler('../components/ui/ajuda.css')));
  const comp = ler('../components/ui/AjudaPapel.tsx');
  assert.ok(comp.includes("e.key !== 'Escape'") && comp.includes('btnRef.current?.focus()'));
  assert.ok(comp.includes('ajudaLigada()'));
  for (const aba of ABAS) assert.ok(ABAS.includes(aba) && aba in ROTAS, aba);
});

// Tabela papel x ação, conferida contra o backend (3.8/2, revisão). true = o texto promete a ação.
// Fontes: whatsapp.controller.ts (connectInstance só irrestrito, create/toggle e lançamentos só barram atendente),
// clients.routes.ts e requireAgency (religar Instagram só irrestrito), traffic podeEditar, canWriteReportNote,
// automations.routes (ativar só OWNER/ADMIN), crm.broadcasts SENDER_ROLES, requireUnrestricted (rotinas).
const PROMESSAS = [
  // [tela, bloco(0..2), papel, regex que a frase deve ter, deve casar?]
  ['whatsapp', 2, 'OWNER', /cadastra, altera e conecta números/, true],
  ['whatsapp', 2, 'ADMIN', /cadastra, altera e conecta números/, true],
  ['whatsapp', 2, 'GESTOR', /conecta/, false],
  ['whatsapp', 2, 'GESTOR', /Conectar o número \(ler o QR Code\) é com o dono e os administradores/, true],
  ['whatsapp', 2, 'CLIENT', /conecta/, false],
  ['whatsapp', 2, 'CLIENT', /Conectar o número \(ler o QR Code\) é com a agência/, true],
  ['whatsapp', 2, 'COLLABORATOR', /conecta/, false],
  ['whatsapp', 1, 'GESTOR', /conecte de novo/, false],
  ['whatsapp', 1, 'GESTOR', /peça ao dono ou a um administrador/, true],
  ['whatsapp', 1, 'CLIENT', /conecte de novo/, false],
  ['whatsapp', 1, 'COLLABORATOR', /conecte de novo/, false],
  ['whatsapp', 1, 'OWNER', /conecte de novo/, true],
  ['whatsapp', 1, 'ADMIN', /conecte de novo/, true],
  ['organic', 1, 'GESTOR', /ligue a conta de novo/, false],
  ['organic', 1, 'GESTOR', /peça ao dono ou a um administrador para ligar a conta de novo/, true],
  ['organic', 1, 'OWNER', /ligue a conta de novo/, true],
  ['organic', 1, 'CLIENT', /ligue a conta de novo/, false],
  ['organic', 1, 'COLLABORATOR', /ligue a conta de novo/, false],
  ['automacoes', 0, 'CLIENT', /a sua aprovação/, false],
  ['automacoes', 0, 'COLLABORATOR', /a sua aprovação/, false],
  ['automacoes', 0, 'GESTOR', /aprovação da agência/, true],
  ['automacoes', 2, 'CLIENT', /aprova sugest|decide as sugest/, false],
  ['automacoes', 2, 'COLLABORATOR', /decide as sugest/, false],
  ['automacoes', 2, 'GESTOR', /decide as sugestões/, true],
  ['automacoes', 2, 'GESTOR', /ativa e desativa/, false],
  ['crm', 2, 'GESTOR', /segredos da conexão de vendas ficam com o dono e os administradores/, true],
  ['crm', 2, 'CLIENT', /Mensagens em massa .* ficam com a agência/, true],
  ['crm', 2, 'COLLABORATOR', /mensagens em massa ficam/, true],
  ['tasks', 2, 'GESTOR', /rotinas de repetição ficam com o dono e os administradores/, true],
  ['traffic', 2, 'CLIENT', /é com a agência/, true],
  ['reports', 2, 'CLIENT', /só consulta/, true],
  ['media', 2, 'COLLABORATOR', /Apagar fica com/, true],
];

test('tabela papel x ação: nenhuma frase promete o que o backend nega', () => {
  for (const [tela, bloco, papel, re, deve] of PROMESSAS) {
    const texto = montarAjuda(tela, papel).blocos[bloco].texto;
    assert.equal(re.test(texto), deve, `${tela}/${papel}/bloco ${bloco}: ${re} em "${texto}"`);
  }
});
