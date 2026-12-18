// Confere o template do nginx do frontend: o canal SSE da caixa de entrada passa sem buffer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(join(aqui, '..', 'frontend', 'templates', 'default.conf.template'), 'utf8');

// Corpo de um location, contando chaves.
function bloco(cabecalho) {
  const inicio = template.indexOf(cabecalho);
  assert.notEqual(inicio, -1, `bloco não encontrado: ${cabecalho}`);
  assert.equal(template.indexOf(cabecalho, inicio + 1), -1, `bloco repetido: ${cabecalho}`);
  const abre = template.indexOf('{', inicio);
  let nivel = 0;
  for (let i = abre; i < template.length; i++) {
    if (template[i] === '{') nivel++;
    if (template[i] === '}' && --nivel === 0) return template.slice(abre + 1, i);
  }
  throw new Error('chave sem fechar');
}

const diretivas = (corpo) =>
  corpo.split('\n').map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean);

test('location = /api/inbox/events repassa o SSE sem buffer, cache nem gzip', () => {
  const d = diretivas(bloco('location = /api/inbox/events'));
  for (const linha of [
    'proxy_pass $backend_upstream;',
    'proxy_http_version 1.1;',
    'proxy_set_header Host $host;',
    'proxy_set_header X-Real-IP $remote_addr;',
    'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    'proxy_set_header X-Forwarded-Proto $scheme;',
    'proxy_set_header X-Request-Id $request_id;',
    'proxy_buffering off;',
    'proxy_cache off;',
    'proxy_read_timeout 1h;',
    'gzip off;',
  ]) {
    assert.ok(d.includes(linha), `falta: ${linha}`);
  }
});

test('o bloco /api/ segue com timeout de 300s e com buffer', () => {
  const d = diretivas(bloco('location ^~ /api/'));
  assert.ok(d.includes('proxy_read_timeout 300s;'));
  assert.ok(!d.some((l) => l.startsWith('proxy_buffering')));
});

test('gzip on segue no nível do server', () => {
  const fora = template.replace(/location [^{]*\{[^}]*\}/g, '');
  assert.match(fora, /^\s*gzip on;/m);
});

test('IG.7b/2: /r/<token>/<ref> vai ao backend e /r/<token> continua no SPA', () => {
  const cab = 'location ~ "^/r/[A-Za-z0-9_-]{16,64}/[A-Za-z0-9_-]{1,64}\\.[A-Za-z0-9_-]{22}$"';
  // A regex tem chaves ({16,64}): o corpo começa depois de '" {'.
  const inicio = template.indexOf(cab);
  assert.notEqual(inicio, -1);
  const abre = template.indexOf('" {', inicio) + 3;
  const d = diretivas(template.slice(abre, template.indexOf('}', abre)));
  assert.ok(d.includes('proxy_pass $backend_upstream;'));
  // A regex vem antes da dos arquivos estáticos (a primeira regex que casa vence).
  assert.ok(template.indexOf(cab) < template.indexOf('location ~* \\.(png'));
  const re = /^\/r\/[A-Za-z0-9_-]{16,64}\/[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{22}$/;
  assert.ok(re.test('/r/abcdefghijklmnopqrstuvwxyz012345/run_1734_abc1234.' + 'A'.repeat(22)));
  assert.ok(!re.test('/r/abcdefghijklmnopqrstuvwxyz012345'));
});

test('IG.7b/2 (revisão F1): access log grava /r/[token]/[ref] no lugar do link rastreado; erro do proxy só crit', () => {
  // O formato do access log usa a variável mascarada, e todo access_log do servidor usa esse formato.
  assert.match(template, /log_format noquery '[^']*"\$request_method \$uri_log \$server_protocol"/);
  assert.ok(!/log_format noquery[^;]*\$uri /.test(template), 'o formato não grava $uri cru');
  for (const linha of template.split('\n').filter((l) => /^\s*access_log\s/.test(l))) {
    assert.match(linha, /access_log (off|\S+ noquery);/, `access_log sem o formato mascarado: ${linha.trim()}`);
  }
  // O map mascara 2 segmentos ou mais depois de /r/ (o relatório do SPA, 1 segmento, fica igual).
  const map = template.slice(template.indexOf('map $uri $uri_log {'), template.indexOf('}', template.indexOf('map $uri $uri_log {')));
  assert.ok(map.includes('"~*^/r/[^/]+/"  "/r/[token]/[ref]";'));
  assert.ok(map.includes('default        $uri;'));
  const re = /^\/r\/[^/]+\//;
  assert.ok(re.test('/r/abcdefghijklmnopqrstuvwxyz012345/run_1.' + 'A'.repeat(22)));
  assert.ok(re.test('/r/abcdefghijklmnopqrstuvwxyz012345/quebrado'));
  assert.ok(!re.test('/r/abcdefghijklmnopqrstuvwxyz012345'));
  const cab = 'location ~ "^/r/[A-Za-z0-9_-]{16,64}/[A-Za-z0-9_-]{1,64}\\.[A-Za-z0-9_-]{22}$"';
  const abre = template.indexOf('" {', template.indexOf(cab)) + 3;
  assert.ok(diretivas(template.slice(abre, template.indexOf('}', abre))).includes('error_log /var/log/nginx/error.log crit;'));
});

// rev2 (R2.1): escolha de location como o nginx faz (sem nginx no ambiente de teste). Ordem do nginx:
// 1) "=" exato vence; 2) maior prefixo; se for "^~", vence; 3) senão, a 1ª regex (~ / ~*) na ordem do arquivo;
// 4) sem regex que case, o maior prefixo.
function locations() {
  const re = /^\s*location\s+(?:(=|\^~|~\*|~)\s+)?("([^"]*)"|(\S+))\s*\{/gm;
  const out = [];
  for (const m of template.matchAll(re)) {
    const mod = m[1] ?? '';
    const alvo = m[3] ?? m[4];
    const abre = template.indexOf('{', m.index + m[0].length - 1);
    let nivel = 0, fim = abre;
    for (let i = abre; i < template.length; i++) {
      if (template[i] === '{') nivel++;
      if (template[i] === '}' && --nivel === 0) { fim = i; break; }
    }
    out.push({ mod, alvo, cab: m[0].trim(), corpo: diretivas(template.slice(abre + 1, fim)) });
  }
  return out;
}

function escolher(uri) {
  const ls = locations().filter((l) => !l.alvo.startsWith('@'));
  const exata = ls.find((l) => l.mod === '=' && l.alvo === uri);
  if (exata) return exata;
  const prefixos = ls.filter((l) => (l.mod === '' || l.mod === '^~') && uri.startsWith(l.alvo)).sort((a, b) => b.alvo.length - a.alvo.length);
  if (prefixos[0]?.mod === '^~') return prefixos[0];
  const regex = ls.find((l) => (l.mod === '~' || l.mod === '~*') && new RegExp(l.alvo, l.mod === '~*' ? 'i' : '').test(uri));
  return regex ?? prefixos[0];
}

test('rev2 (R2.1): link malformado não chega à regex de arquivos nem ao SPA; /r/<token> do SPA segue igual', () => {
  const tok = 'abcdefghijklmnopqrstuvwxyz012345';
  const ref = `run_1734_abc1234.${'A'.repeat(22)}`;
  const link = escolher(`/r/${tok}/${ref}`);
  assert.match(link.cab, /^location ~ "\^\/r\/\[A-Za-z0-9_-\]\{16,64\}/);
  assert.ok(link.corpo.includes('proxy_pass $backend_upstream;'));
  assert.ok(link.corpo.includes('error_log /var/log/nginx/error.log crit;'));
  assert.ok(link.corpo.includes('error_page 500 502 503 504 = @r_erro;'), 'erro do proxy não vai ao /50x.html');

  for (const uri of [
    `/r/${tok}/${ref}/extra.png`, `/r/${tok}/x.png`, `/r/${tok}/quebrado`, `/r/${tok}/`, `/R/${tok}/${ref}`,
    `/r/${tok}/${ref}.ico`, `/r/curto/${ref}`, `/r/${tok}/a/b/c.woff2`,
  ]) {
    const l = escolher(uri);
    assert.equal(l.cab, 'location ~* "^/r/[^/]+/" {', `${uri} -> ${l.cab}`);
    assert.deepEqual(l.corpo, ['error_log /var/log/nginx/error.log crit;', 'log_not_found off;', 'return 404;']);
  }
  // Nenhuma das duas abre arquivo (o erro de abertura gravaria o caminho).
  for (const l of [link, escolher(`/r/${tok}/x.png`)]) assert.ok(!l.corpo.some((d) => /^(try_files|root|alias) /.test(d)), l.cab);
  const erro = locations().find((l) => l.alvo === '@r_erro');
  assert.deepEqual(erro?.corpo, ['error_log /var/log/nginx/error.log crit;', 'return 502;']);

  // O resto fica como estava.
  assert.equal(escolher(`/r/${tok}`).cab, 'location / {');
  assert.equal(escolher('/apple-touch-icon.png').cab, 'location ~* \\.(png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {');
  assert.equal(escolher('/assets/a.png').cab, 'location ^~ /assets/ {');
  assert.equal(escolher('/s/pixel.js').cab, 'location ^~ /s/ {');
  assert.equal(escolher('/rr/a/b.png').cab, 'location ~* \\.(png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {');
  assert.equal(escolher('/sw.js').cab, 'location = /sw.js {');
});
