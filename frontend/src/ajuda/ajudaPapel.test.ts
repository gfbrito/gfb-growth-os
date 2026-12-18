// @ts-nocheck — teste node:test; lógica pura do "?" por papel (3.8/1)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ajudaLigada, montarAjuda, normalizarPapel } from './ajudaPapel.ts';
import { TELAS_POR_PAPEL, TEXTOS } from './ajudaTextos.ts';

const PAPEIS = ['OWNER', 'ADMIN', 'GESTOR', 'CLIENT', 'COLLABORATOR'];
const TELAS = ['lista', 'conversa', 'lead'];

test('chave: só "1" liga', () => {
  assert.equal(ajudaLigada('1'), true);
  for (const v of [undefined, null, '', '0', 'true']) assert.equal(ajudaLigada(v), false);
});

test('papel: cinco papéis, SUPER_ADMIN lê como OWNER, o resto é null', () => {
  for (const p of PAPEIS) assert.equal(normalizarPapel(p), p);
  assert.equal(normalizarPapel('SUPER_ADMIN'), 'OWNER');
  for (const v of [undefined, null, '', 'owner', 'X']) assert.equal(normalizarPapel(v), null);
});

test('toda tela tem três blocos preenchidos para cada papel', () => {
  for (const tela of TELAS) for (const p of PAPEIS) {
    const a = montarAjuda(tela, p);
    assert.equal(a.blocos.length, 3, `${tela}/${p}`);
    for (const b of a.blocos) assert.ok(b.texto.trim().length > 20, `${tela}/${p}/${b.chave}`);
  }
});

test('papel desconhecido não recebe ajuda de outro papel', () => {
  assert.equal(montarAjuda('lista', 'X'), null);
  assert.equal(montarAjuda('lista', null), null);
});

test('o texto muda por papel: cada papel tem o seu bloco "No seu papel" e quem é da agência difere de quem é do cliente', () => {
  for (const tela of TELAS) {
    const g = montarAjuda(tela, 'GESTOR').blocos[2].texto;
    const c = montarAjuda(tela, 'COLLABORATOR').blocos[2].texto;
    assert.notEqual(g, c, tela);
  }
  const n = (p) => montarAjuda('lista', p).blocos[1].texto;
  assert.notEqual(n('OWNER'), n('CLIENT'));
  assert.notEqual(n('CLIENT'), n('COLLABORATOR'));
  assert.match(n('COLLABORATOR'), /dono da conta/);
});

test('mapa de telas por papel só cita telas com texto', () => {
  for (const p of PAPEIS) for (const t of TELAS_POR_PAPEL[p]) assert.ok(TEXTOS[t]);
});

function todosTextos() {
  const out = [];
  for (const [tela, t] of Object.entries(TEXTOS)) {
    out.push([`${tela}/titulo`, t.titulo], [`${tela}/oQueE`, t.oQueE], [`${tela}/seNao`, t.seNaoFunciona]);
    for (const [p, x] of Object.entries(t.seNaoFuncionaPorPapel)) out.push([`${tela}/seNao/${p}`, x]);
    for (const [p, x] of Object.entries(t.noSeuPapel)) out.push([`${tela}/papel/${p}`, x]);
  }
  return out;
}

test('regras da 9.3: sem emoji, sem travessão, sem jargão, sem promessa, frases curtas', () => {
  const jargao = /inst[aâ]ncia|gateway|token|webhook|pareado/i;
  const promessa = /de forma simples|simples e seguro|segur[oa]|r[aá]pid|f[aá]cil|facilmente|sem esfor/i;
  for (const [id, x] of todosTextos()) {
    assert.ok(!/[\u2014\u2013]/.test(x), `travessão em ${id}`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(x), `emoji em ${id}`);
    assert.ok(!jargao.test(x), `jargão em ${id}`);
    assert.ok(!promessa.test(x), `promessa em ${id}`);
    for (const frase of x.split(/(?<=[.!?])\s+/)) assert.ok(frase.length <= 200, `frase longa em ${id}: ${frase}`);
  }
});

test('fiação: chave declarada, ARG=1 em linha própria no Dockerfile, componente ligado às três telas', () => {
  const ler = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
  assert.ok(ler('../vite-env.d.ts').includes('VITE_HELP_BY_ROLE_ENABLED'));
  const dock = ler('../../Dockerfile');
  assert.match(dock, /^ARG VITE_HELP_BY_ROLE_ENABLED=1$/m);
  assert.match(dock, /^ENV VITE_HELP_BY_ROLE_ENABLED=\$VITE_HELP_BY_ROLE_ENABLED$/m);
  const painel = ler('../components/inbox/InboxPanel.tsx');
  assert.ok(painel.includes('<AjudaPapel tela="lista" />') && painel.includes('<AjudaPapel tela="conversa" />'));
  assert.ok(ler('../components/inbox/LeadDrawer.tsx').includes('<AjudaPapel tela="lead" />'));
  const comp = ler('../components/ui/AjudaPapel.tsx');
  assert.ok(comp.includes("e.key !== 'Escape'") && comp.includes('btnRef.current?.focus()') && comp.includes('aria-expanded'));
  assert.match(ler('../components/ui/ajuda.css'), /min-height: 44px/);
});

test('Esc na gaveta: a ajuda aberta é consumida antes e o DialogBehavior ignora o Esc enquanto ela existe', () => {
  const ler = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
  const dlg = ler('../components/ui/DialogBehavior.tsx');
  assert.ok(dlg.includes(".gfb-ajuda[data-aberta=\"1\"]"));
  assert.ok(dlg.indexOf('.gfb-ajuda[data-aberta') < dlg.indexOf('onCloseRef.current()'));
  const comp = ler('../components/ui/AjudaPapel.tsx');
  assert.ok(comp.includes("window.addEventListener('keydown', onKey, true)") && comp.includes('e.stopPropagation()'));
  assert.ok(comp.includes("data-aberta={aberta ? '1' : undefined}"));
});

test('textos: sem promessa fora das regras (assumir e transferir condicionados à atribuição e ao responsável)', () => {
  for (const p of ['GESTOR', 'CLIENT', 'COLLABORATOR']) {
    const l = montarAjuda('lista', p).blocos[2].texto + montarAjuda('conversa', p).blocos[2].texto;
    assert.ok(!/passar a sua|passar .* para outra pessoa/.test(l), p);
    assert.match(l, /atribuição de responsável estiver ligada/, p);
  }
  assert.match(montarAjuda('conversa', 'GESTOR').blocos[2].texto, /transferir só vale nas conversas que estão com você/);
  assert.match(montarAjuda('conversa', 'COLLABORATOR').blocos[1].texto, /24 horas/);
  for (const [, x] of todosTextos()) assert.ok(!/janela de resposta|temperatura|etapa/i.test(x));
});
