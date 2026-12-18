// @ts-nocheck: teste node:test (rodar: node --test src/legalPages.test.ts); o tsconfig do app não carrega os tipos do Node
// Páginas legais estáticas em public/ (1.22a, D85). Lê os arquivos como texto.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

const PAGES = ['privacidade', 'termos', 'exclusao-de-dados'];
const AVISO = 'Versão provisória 3, de 17/12/2026. Este texto será revisado por advogado até 11/02/2027.';
const PROIBIDAS = ['garantimos', '100%', 'nunca', 'certificad'];
const MARCAS = [
  '[CONTATO DO ENCARREGADO: a definir, D67/D68]',
  '[RAZÃO SOCIAL E CNPJ: a definir]',
  '[nome a definir]',
  '[PRAZO DE GUARDA DAS CONVERSAS: a definir, D17]',
  '[PRAZO PARA APAGAR AO FIM DO CONTRATO: a definir, D17]',
];
const FRASE_IA = 'O painel tem um recurso opcional de sugestões escritas por inteligência artificial, que só funciona quando a empresa cliente liga.';

const read = (p: string) => readFileSync(file(p), 'utf8');

test('as três páginas existem em public/<pasta>/index.html', () => {
  for (const p of PAGES) assert.ok(existsSync(file(`public/${p}/index.html`)), `falta public/${p}/index.html`);
  assert.ok(existsSync(file('public/legal.css')), 'falta public/legal.css');
});

for (const p of PAGES) {
  test(`/${p}: aviso, idioma, sem script, sem recurso de fora`, () => {
    const html = read(`public/${p}/index.html`);
    assert.ok(html.includes(AVISO), 'sem o aviso de revisão');
    assert.ok(html.includes('11/02/2027'));
    assert.ok(html.includes('Versão provisória 3'));
    assert.doesNotMatch(html, /\d+\s+dias úteis/i, 'prazo de incidente não conferido (N32)');
    assert.match(html, /Última atualização: 17\/12\/2026/);
    assert.match(html, /<html lang="pt-BR">/);
    assert.match(html, /<link rel="stylesheet" href="\/legal\.css"/);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /\son[a-z]+=/i, 'atributo de evento é JavaScript');
    assert.doesNotMatch(html, /(src|href)="(https?:)?\/\//i, 'recurso de fora');
  });

  test(`/${p}: texto sem travessão, emoji ou promessa da lista`, () => {
    const html = read(`public/${p}/index.html`);
    assert.ok(!html.includes('—'), 'travessão');
    assert.doesNotMatch(html, /\p{Extended_Pictographic}/u, 'emoji');
    const low = html.toLowerCase();
    for (const w of PROIBIDAS) assert.ok(!low.includes(w), `palavra proibida: ${w}`);
  });

  test(`/${p}: rodapé liga as outras duas`, () => {
    const footer = read(`public/${p}/index.html`).split('<footer')[1] ?? '';
    for (const other of PAGES) assert.ok(footer.includes(`href="/${other}"`), `rodapé sem link para /${other}`);
  });
}

const titulos = (p: string) => [...read(`public/${p}/index.html`).matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);

test('/termos tem as seções novas', () => {
  const t = titulos('termos');
  for (const h of ['Papéis', 'Suboperadores', 'Quem paga o quê', 'Fim do contrato', 'Incidente', 'Aviso curto para formulários e WhatsApp']) {
    assert.ok(t.includes(h), `falta o título ${h}`);
  }
});

test('/privacidade tem encarregado e guarda', () => {
  const t = titulos('privacidade');
  for (const h of ['Encarregado de dados', 'Por quanto tempo guardamos']) assert.ok(t.includes(h), `falta o título ${h}`);
});

test('IA (D34, 6.10): frase igual, provedor, finalidade, o que é enviado e o que fica', () => {
  for (const p of ['termos', 'privacidade']) assert.ok(read(`public/${p}/index.html`).includes(FRASE_IA), `sem a frase em ${p}`);
  const priv = read('public/privacidade/index.html');
  for (const t of ['Anthropic', 'Estados Unidos', 'Finalidade', 'só o texto necessário', 'primeiro nome', 'O telefone do cadastro não é enviado, e números de telefone, e-mail e CPF escritos na mensagem são mascarados antes do envio', 'identificada por um código interno, sem o telefone', 'depois que uma pessoa da equipe aprova']) {
    assert.ok(priv.includes(t), `privacidade sem "${t}"`);
  }
  assert.ok(read('public/termos/index.html').includes('<strong>Anthropic</strong>'), 'termos sem o provedor na lista');
  assert.ok(read('public/exclusao-de-dados/index.html').includes('sugestões de inteligência artificial'), 'exclusão sem as sugestões de IA');
  assert.ok(!/anthropic/i.test(read('public/exclusao-de-dados/index.html')), 'Anthropic na página de exclusão');
});

test('marcas do dono aparecem iguais nas páginas', () => {
  const all = PAGES.map((p) => read(`public/${p}/index.html`)).join('\n');
  for (const m of MARCAS) assert.ok(all.includes(m), `falta a marca ${m}`);
  // Qualquer outro colchete "a definir" seria uma marca fora da lista.
  const found = all.match(/\[[^\]]*a definir[^\]]*\]/g) ?? [];
  for (const f of found) assert.ok(MARCAS.includes(f), `marca fora da lista: ${f}`);
});

test('/exclusao-de-dados diz o que é apagado e o que fica', () => {
  const html = read('public/exclusao-de-dados/index.html');
  for (const t of ['conversas', 'mensagens', 'O que fica']) assert.ok(html.includes(t), `falta "${t}"`);
});

// eraseSubject não apaga OrganicComment nem o texto dos avisos de lead; LeadIdentity guarda o IP da compra
test('texto de exclusão e de IP bate com o que o backend faz', () => {
  const priv = read('public/privacidade/index.html');
  const exc = read('public/exclusao-de-dados/index.html');
  assert.ok(!priv.includes('apagamos seus dados'), 'promete apagar tudo');
  assert.ok(priv.includes('cadastro do comprador'), 'falta o IP guardado na compra');
  const fica = exc.slice(exc.indexOf('O que fica'));
  assert.ok(!exc.includes('IP e navegador'), 'promete apagar o navegador, que fica no registro de visitas');
  assert.ok(fica.includes('Registro de visitas'), '"O que fica" sem o registro de visitas');
  const termos = read('public/termos/index.html');
  assert.ok(!termos.includes('no painel, que só roda'), 'promete tela de desligamento que não existe');
  assert.ok(termos.includes('cliente.gfbdigital.com.br/privacidade'), 'aviso curto sem endereço completo');
  assert.ok(termos.includes('notificação do navegador'), 'falta o suboperador de notificação');
  assert.ok(!termos.includes('guarda quem pediu'), 'promete registro de quem conectou, que o código não grava');
  assert.ok(termos.includes('o de compras iniciadas não saem'), 'fim do contrato sem as compras iniciadas');
  for (const t of ['Comentários do Instagram', 'Avisos de lead novo', 'participantes de lançamento']) {
    assert.ok(fica.includes(t), `"O que fica" sem "${t}"`);
  }
});

test('legal.css: tema escuro e nenhuma fonte abaixo de 12px', () => {
  const css = read('public/legal.css');
  assert.match(css, /#090D14/i);
  assert.match(css, /#F8FAFC/i);
  const sizes = [...css.matchAll(/font-size:\s*([^;}]+)/g)].map((m) => m[1].trim());
  assert.ok(sizes.length > 0);
  for (const s of sizes) {
    const px = /^(\d+(?:\.\d+)?)px$/.exec(s);
    assert.ok(px, `font-size fora de px: ${s}`);
    assert.ok(Number(px[1]) >= 12, `font-size abaixo de 12px: ${s}`);
  }
});

test('nginx: location / tenta $uri/ (pasta cai no index.html)', () => {
  const tpl = read('templates/default.conf.template');
  const block = tpl.split(/location \/ \{/)[1]?.split('}')[0] ?? '';
  assert.match(block, /try_files \$uri \$uri\/ /);
});
