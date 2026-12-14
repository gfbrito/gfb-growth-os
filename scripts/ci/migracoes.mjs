// Job migracoes: nome e data das pastas de backend/prisma/migrations (regras em docs/MIGRACOES.md).
// Uso, a partir da raiz do repositório:
//   node scripts/ci/migracoes.mjs <pasta> [--base <ref>] [--id <id>]
//   node scripts/ci/migracoes.mjs filtrar-diff <saida-do-migrate-diff.sql> <docs/SQL_MANUAL.md>
// Código 1 = reprova.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './pr.mjs';

const LOCK = 'migration_lock.toml';
const PADRAO = /^[0-9]{14}_[a-z0-9_]+$/;

// Plano L416: / e . viram _. O - também, porque o nome da pasta não aceita hífen.
export function idf(id) {
  return id.toLowerCase().replace(/[/.-]/g, '_');
}

const data = (nome) => nome.slice(0, 14);

// base = nomes da pasta na base (null sem --base); só as pastas que não estão nela são "novas".
export function conferirPastas(nomes, { base = null, id = null } = {}) {
  const erros = [];
  const pastas = nomes.filter((n) => n !== LOCK);
  for (const n of pastas) {
    if (!PADRAO.test(n)) erros.push(`nome fora do padrão <AAAAMMDDHHMMSS>_<minúsculas, dígitos e _>: ${n}`);
  }
  const porData = new Map();
  for (const n of pastas.filter((p) => PADRAO.test(p))) {
    porData.set(data(n), [...(porData.get(data(n)) ?? []), n]);
  }
  for (const [d, lista] of porData) {
    if (lista.length > 1) erros.push(`mesma data ${d}: ${lista.sort().join(', ')}`);
  }
  if (base) {
    const naBase = new Set(base);
    const ultima = base.filter((n) => PADRAO.test(n)).map(data).sort().at(-1) ?? '';
    for (const n of pastas.filter((p) => !naBase.has(p) && PADRAO.test(p))) {
      if (data(n) <= ultima) erros.push(`${n}: data menor ou igual à última da base (${ultima})`);
      if (id && !n.startsWith(`${data(n)}_${idf(id)}_`)) {
        erros.push(`${n}: falta o id no nome (esperado ${data(n)}_${idf(id)}_<descrição>)`);
      }
    }
  }
  return { erros };
}

const MARCA = /^[ \t]*--[ \t]*segunda-versao:[ \t]*(\S+)[ \t]*$/gim;

// Tira comentários (`--` e `/* */`, com aninhamento). Texto, "id" e $$...$$ ficam: um DROP dentro de DO $$ ou EXECUTE '...' conta.
// Com so_blocos, `--` fica (a marca de segunda versão é uma linha `--`).
function tirarComentarios(sql, so_blocos = false) {
  let fora = '';
  for (let i = 0; i < sql.length; ) {
    const resto = sql.slice(i);
    const txt = resto.match(/^(?:[eE]?'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"]|"")*"|\$([A-Za-z_]*)\$)/);
    if (txt && txt[1] !== undefined) {
      // $tag$...$tag$: copia o bloco inteiro, comentários dentro dele também contam como SQL
      const fim = sql.indexOf(txt[0], i + txt[0].length);
      const f = fim < 0 ? sql.length : fim + txt[0].length;
      fora += sql.slice(i, f);
      i = f;
    } else if (txt) {
      fora += txt[0];
      i += txt[0].length;
    } else if (resto.startsWith('/*')) {
      let n = 0;
      let j = i;
      do {
        if (sql.startsWith('/*', j)) { n++; j += 2; } else if (sql.startsWith('*/', j)) { n--; j += 2; } else j++;
      } while (n > 0 && j < sql.length);
      fora += ' ';
      i = j;
    } else if (!so_blocos && resto.startsWith('--')) {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? sql.length : nl;
    } else fora += sql[i++];
  }
  return fora;
}

// O que apaga ou aperta: DROP, ALTER TABLE ... DROP (menos DEFAULT e NOT NULL) e SET NOT NULL.
// Cada comando começa depois de ; ou $$ ou BEGIN/THEN/ELSE/LOOP ou aspas simples, para pegar DO $$ e EXECUTE '...'.
function achados(sql) {
  const limpo = tirarComentarios(sql);
  const achou = [];
  const cmds = limpo.split(/;|\$[A-Za-z_]*\$|'|\b(?:BEGIN|THEN|ELSE|LOOP)\b/i);
  for (const cmd of cmds.map((c) => c.trim().replace(/\s+/g, ' '))) {
    if (/^DROP\b/i.test(cmd)) achou.push(cmd.split(' ').slice(0, 2).join(' ').toUpperCase());
    else if (/^ALTER TABLE\b/i.test(cmd)) {
      for (const m of cmd.matchAll(/\bDROP\s+(?!DEFAULT\b|NOT\s+NULL\b)(\w+|")/gi)) {
        achou.push(`DROP ${m[1] === '"' ? '(coluna)' : m[1].toUpperCase()}`);
      }
    }
  }
  if (/\bSET\s+NOT\s+NULL\b/i.test(limpo)) achou.push('SET NOT NULL');
  return [...new Set(achou)];
}

// Pasta nova que apaga ou aperta precisa de "-- segunda-versao: <pasta já na base>". Pasta da base nunca é lida.
export function conferirLimpeza(novas, ler, base) {
  const erros = [];
  const naBase = new Set(base);
  for (const pasta of novas.filter((n) => n !== LOCK && !naBase.has(n))) {
    const sql = ler(pasta);
    if (sql == null) continue;
    const alvos = [...tirarComentarios(sql, true).matchAll(MARCA)].map((m) => m[1]);
    const valida = alvos.some((a) => a !== pasta && naBase.has(a));
    for (const a of alvos) {
      if (a === pasta) erros.push(`${pasta}: a marca de segunda versão cita a própria pasta`);
      else if (!naBase.has(a)) erros.push(`${pasta}: a primeira versão ainda não está no main (marca cita ${a})`);
    }
    const achou = achados(sql);
    if (achou.length && !valida) {
      erros.push(`${pasta}: ${achou.join(', ')} sem marca de segunda versão. Acrescentar e depois limpar: ver docs/MIGRACOES.md`);
    }
  }
  return { erros };
}

export function lerPastas(dir) {
  return readdirSync(dir);
}

export function pastasNaBase(ref, dirRel, cwd) {
  return git(['ls-tree', '--name-only', `${ref}:${dirRel}`], { cwd }).split('\n').filter(Boolean);
}

// Versão principal e linhas da tabela "| tabela | nome | tipo | motivo | migração |".
export function lerManual(texto) {
  const v = texto.match(/^Versão principal do Postgres de produção: (\d+)\s*$/m);
  const objetos = [];
  for (const l of texto.split('\n')) {
    const c = l.split('|').slice(1, -1).map((x) => x.trim());
    if (c.length !== 5 || c[0] === 'tabela' || /^-+$/.test(c[0])) continue;
    const [tabela, nome, tipo, motivo, migracao] = c;
    objetos.push({ tabela, nome, tipo, motivo, migracao });
  }
  return { versao: v ? Number(v[1]) : null, objetos };
}

// Linhas do migrate diff que sobram: tira vazias, comentários e as que citam um objeto do manual.
export function filtrarDiff(sql, objetos) {
  const citam = objetos.map((o) => new RegExp(`(^|[^a-z0-9_])${o.nome}([^a-z0-9_]|$)`));
  return sql
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('--'))
    .filter((l) => !citam.some((r) => r.test(l)));
}

function opcao(args, nome) {
  const i = args.indexOf(nome);
  return i > -1 ? args[i + 1] : null;
}

function principal(args) {
  if (args[0] === 'filtrar-diff') {
    const sobra = filtrarDiff(readFileSync(args[1], 'utf8'), lerManual(readFileSync(args[2], 'utf8')).objetos);
    for (const l of sobra) console.log(`SOBRA: ${l}`);
    if (sobra.length) {
      console.log('REPROVA: as migrações não batem com o schema.prisma (fora o que está no SQL_MANUAL.md)');
      return 1;
    }
    console.log('DIFF OK');
    return 0;
  }
  const dir = args[0];
  if (!dir) {
    console.log('uso: node scripts/ci/migracoes.mjs <pasta> [--base <ref>] [--id <id>]');
    return 2;
  }
  const ref = opcao(args, '--base');
  const id = opcao(args, '--id') || null;
  if (id && !ref) {
    console.log('REPROVA: --id só vale com --base (é a base que diz quais pastas são novas)');
    return 2;
  }
  const base = ref ? pastasNaBase(ref, 'backend/prisma/migrations') : null;
  const pastas = lerPastas(dir);
  const { erros } = conferirPastas(pastas, { base, id });
  if (base) {
    const ler = (n) => {
      try {
        return readFileSync(join(dir, n, 'migration.sql'), 'utf8');
      } catch {
        return null;
      }
    };
    erros.push(...conferirLimpeza(pastas, ler, base).erros);
  }
  for (const e of erros) console.log(`REPROVA: ${e}`);
  if (erros.length) return 1;
  console.log('MIGRACOES OK');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(principal(process.argv.slice(2)));
