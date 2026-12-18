// @ts-nocheck — teste node:test (rodar: node --test src/nginxPolicy.test.ts); o tsconfig do app não carrega os tipos do Node
// Limite conhecido: lê só blocos `location` de um nível (`{` no fim da linha) e `add_header` de uma linha; qualquer outro formato de `location` reprova. Não é parser de nginx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TEMPLATE = fileURLToPath(new URL('../templates/default.conf.template', import.meta.url));

const PANEL = [
  'Content-Security-Policy',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Referrer-Policy',
  'Permissions-Policy',
];

// Lista própria, menor: o que existe hoje nelas é o mínimo exigido.
// sw.js, manifesto e estáticos não são documento: não abrem em quadro e não pedem Permissions-Policy.
// Só o sw.js roda script, então só ele leva CSP.
const SW = ['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy'];
const STATIC = ['X-Content-Type-Options', 'Referrer-Policy'];

// Valor fixo exigido nestes cabeçalhos; os demais só não podem ficar vazios.
const FIXED = new Map([
  ['x-frame-options', 'DENY'],
  ['x-content-type-options', 'nosniff'],
]);

// Lista fechada: chave = modificador + caminho como está no template.
const KNOWN = new Map([
  ['^~ /assets/', { kind: 'panel', need: PANEL }],
  ['/', { kind: 'panel', need: PANEL }],
  ['= /index.html', { kind: 'panel', need: PANEL }],
  ['= /sw.js', { kind: 'panel', need: SW }],
  ['= /manifest.webmanifest', { kind: 'panel', need: STATIC }],
  ['~* \\.(png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$', { kind: 'panel', need: STATIC }],
  // Proxy para o backend: os cabeçalhos vêm do helmet, e não podem servir arquivo do painel.
  ['^~ /api/', { kind: 'proxy' }],
  // SSE da caixa de entrada (3.2b): proxy sem buffer.
  ['= /api/inbox/events', { kind: 'proxy' }],
  ['^~ /l/', { kind: 'proxy' }],
  ['^~ /s/', { kind: 'proxy' }],
  // IG.7b/2: link rastreado das automações (/r/:token/:ref); /r/:token com 1 segmento segue sendo do painel.
  ['~ "^/r/[A-Za-z0-9_-]{16,64}/[A-Za-z0-9_-]{1,64}\\.[A-Za-z0-9_-]{22}$"', { kind: 'proxy' }],
  // rev2: /r/<a>/<...> fora do formato do link e a página de erro do link: resposta fixa do nginx (sem arquivo nem proxy).
  ['~* "^/r/[^/]+/"', { kind: 'fixa' }],
  ['@r_erro', { kind: 'fixa' }],
  ['= /health', { kind: 'proxy' }],
  ['= /health/ready', { kind: 'proxy' }],
  // Página de erro do nginx: HTML fixo, sem dado do painel.
  ['= /50x.html', { kind: 'erro' }],
]);

/** Acha cada `location` (com linha e corpo) e cada `add_header`. */
function parse(text) {
  const lines = text.split('\n');
  const locations = [];
  const unread = [];
  let current = null;
  let depth = 0;
  lines.forEach((raw, i) => {
    const line = raw.replace(/^\s*#.*$/, '');
    const open = /^\s*location\s+(.+?)\s*\{\s*$/.exec(line);
    if (open && !current) {
      current = { key: open[1], line: i + 1, headers: [], body: [] };
      depth = 1;
      return;
    }
    if (/\blocation\b/.test(line)) unread.push({ line: i + 1, text: line.trim() });
    if (!current) return;
    const h = /^\s*add_header\s+(\S+)\s+("(?:[^"\\]|\\.)*"|\S+?)\s*(always)?\s*;/.exec(line);
    if (h) current.headers.push({ name: h[1].toLowerCase(), value: h[2].replace(/^"|"$/g, ''), always: !!h[3], line: i + 1 });
    current.body.push(line);
    depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
    if (depth === 0) {
      locations.push(current);
      current = null;
    }
  });
  const allCsp = [];
  lines.forEach((raw, i) => {
    if (/^\s*#/.test(raw)) return;
    const m = /^\s*add_header\s+Content-Security-Policy\s+(?:"([^"]*)"|'([^']*)'|([^\s;]+))/i.exec(raw);
    if (m) allCsp.push({ value: m[1] ?? m[2] ?? m[3], line: i + 1 });
  });
  return { locations, allCsp, unread };
}

/** Devolve a lista de erros (vazia = política em dia). */
function check(text) {
  const errors = [];
  const { locations, allCsp, unread } = parse(text);
  for (const u of unread) {
    errors.push(`location em formato que o teste não lê (linha ${u.line}): abra com "location <caminho> {" e a "{" no fim da linha, um bloco por vez`);
  }
  for (const loc of locations) {
    const rule = KNOWN.get(loc.key);
    if (!rule) {
      errors.push(
        `location "${loc.key}" (linha ${loc.line}) sem classificação: se serve o painel, ponha os cabeçalhos de segurança e acrescente a location em KNOWN no teste; se é proxy, classifique como proxy`,
      );
      continue;
    }
    if (rule.kind === 'proxy') {
      const serveFile = loc.body.some((l) => /^\s*(try_files|root|alias)\b/.test(l));
      if (serveFile || !loc.body.some((l) => /^\s*proxy_pass\b/.test(l))) {
        errors.push(`location "${loc.key}" (linha ${loc.line}) é de proxy, mas ${serveFile ? 'serve arquivo' : 'não tem proxy_pass'}`);
      }
      continue;
    }
    if (rule.kind === 'fixa') {
      const outro = loc.body.some((l) => /^\s*(try_files|root|alias|proxy_pass)\b/.test(l));
      if (outro || !loc.body.some((l) => /^\s*return\s+\d{3}\s*;/.test(l))) {
        errors.push(`location "${loc.key}" (linha ${loc.line}) é de resposta fixa, mas ${outro ? 'serve arquivo ou faz proxy' : 'não tem return'}`);
      }
      continue;
    }
    for (const name of rule.need || []) {
      const hit = loc.headers.find((h) => h.name === name.toLowerCase());
      if (!hit) errors.push(`location "${loc.key}" (linha ${loc.line}) sem o cabeçalho ${name}`);
      else if (!hit.value.trim()) errors.push(`location "${loc.key}" cabeçalho ${name} com valor vazio (linha ${hit.line}): o nginx não envia`);
      else if (FIXED.has(hit.name) && hit.value !== FIXED.get(hit.name)) errors.push(`location "${loc.key}" cabeçalho ${name} deve ser ${FIXED.get(hit.name)} (linha ${hit.line})`);
      else if (!hit.always) errors.push(`location "${loc.key}" cabeçalho ${name} sem "always" (linha ${hit.line})`);
    }
  }
  for (const csp of allCsp) {
    const dirs = csp.value.split(';').map((s) => s.trim());
    if (!dirs.some((s) => /^script-src(\s|$)/.test(s))) {
      errors.push(`CSP sem script-src (linha ${csp.line}): sem ele vale o default-src`);
    }
    // script-src-elem e script-src-attr mandam no lugar de script-src, então levam a mesma regra.
    for (const dir of dirs.filter((s) => /^script-src(-elem|-attr)?(\s|$)/.test(s))) {
      const [name, ...sources] = dir.split(/\s+/);
      const bad = sources.filter((s) => s !== "'self'");
      if (sources.length === 0 || bad.length) {
        errors.push(`${name} só aceita 'self'; achei ${bad.join(' ') || '(vazio)'} (linha ${csp.line})`);
      }
    }
  }
  return errors;
}

const real = readFileSync(TEMPLATE, 'utf8');

test('template real: toda location serve com os cabeçalhos certos', () => {
  const { locations } = parse(real);
  assert.ok(locations.length >= 12, `esperava achar as locations do template, achei ${locations.length}`);
  for (const key of ['^~ /assets/', '/', '= /index.html', '= /sw.js']) {
    assert.ok(locations.some((l) => l.key === key), `location ${key} sumiu do template`);
  }
  assert.deepEqual(check(real), []);
});

test('mutação (a): sem X-Frame-Options em "/" reprova', () => {
  const start = real.indexOf('location / {');
  const head = real.slice(0, start);
  const tail = real.slice(start).replace(/^\s*add_header X-Frame-Options.*\n/m, '');
  const errors = check(head + tail);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /location "\/" \(linha \d+\) sem o cabeçalho X-Frame-Options/);
});

test('mutação (b): script-src com domínio de fora reprova', () => {
  const errors = check(real.replace("script-src 'self';", "script-src 'self' https://exemplo.com;"));
  assert.ok(errors.length >= 1);
  assert.match(errors[0], /script-src só aceita 'self'; achei https:\/\/exemplo\.com \(linha \d+\)/);
});

test("mutação (b2): 'unsafe-inline' e 'unsafe-eval' em script-src reprovam", () => {
  for (const bad of ["'unsafe-inline'", "'unsafe-eval'"]) {
    const errors = check(real.replace("script-src 'self';", `script-src 'self' ${bad};`));
    assert.ok(errors.some((e) => e.includes(bad)), bad);
  }
});

test('mutação (c): location nova sem classificação reprova com a instrução', () => {
  const novo = real.replace('    location / {', '    location /novo/ {\n        try_files $uri =404;\n    }\n\n    location / {');
  const errors = check(novo);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /location "\/novo\/" \(linha \d+\) sem classificação: .*acrescente a location em KNOWN/);
});

test('mutação (d): header sem always e proxy servindo arquivo reprovam', () => {
  const semAlways = real.replace(/(add_header X-Content-Type-Options "nosniff") always;/, '$1;');
  assert.ok(check(semAlways).some((e) => /sem "always"/.test(e)));
  const proxyArquivo = real.replace('location = /health {', 'location = /health {\n        try_files $uri =404;');
  assert.ok(check(proxyArquivo).some((e) => /\/health.*serve arquivo/.test(e)));
});

test('mutação (e): location em uma linha ou com "{" na linha seguinte reprova', () => {
  const umaLinha = real.replace('    location / {', '    location /novo/ { try_files $uri /index.html; }\n\n    location / {');
  assert.ok(check(umaLinha).some((e) => /location em formato que o teste não lê \(linha \d+\)/.test(e)));
  const chaveDepois = real.replace('    location / {', '    location /novo/\n    {\n        try_files $uri /index.html;\n    }\n\n    location / {');
  assert.ok(check(chaveDepois).some((e) => /location em formato que o teste não lê/.test(e)));
});

test('mutação (f): script-src-elem e script-src-attr com domínio de fora reprovam', () => {
  for (const dir of ['script-src-elem', 'script-src-attr']) {
    const errors = check(real.replace("script-src 'self';", `script-src 'self'; ${dir} https://evil.com;`));
    assert.ok(errors.some((e) => e.includes(`${dir} só aceita 'self'; achei https://evil.com`)), dir);
  }
});

test('mutação (g): cabeçalho com valor vazio ou trocado reprova', () => {
  const vazio = real.replace(/add_header X-Frame-Options "DENY" always;/, 'add_header X-Frame-Options "" always;');
  assert.ok(check(vazio).some((e) => /X-Frame-Options com valor vazio/.test(e)));
  const trocado = real.replace(/add_header X-Frame-Options "DENY" always;/, 'add_header X-Frame-Options "SAMEORIGIN" always;');
  assert.ok(check(trocado).some((e) => /X-Frame-Options deve ser DENY/.test(e)));
});

test('mutação (h): CSP com aspas simples em location de proxy também é lida', () => {
  const linha = "add_header Content-Security-Policy 'script-src https://evil.com' always;";
  const errors = check(real.replace('location ^~ /api/ {', `location ^~ /api/ {\n        ${linha}`));
  assert.ok(errors.some((e) => /script-src só aceita 'self'; achei https:\/\/evil\.com/.test(e)));
});
