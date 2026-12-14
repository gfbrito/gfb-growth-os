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
