// Lint de dinheiro no schema.prisma (HUB.4, PLANO_HUB H0-19). Uso: node scripts/ci/cents.mjs [schema.prisma]
// 1. Todo campo terminado em Cents é inteiro (Int ou BigInt, sem lista).
// 2. Campo novo (fora de cents-base.txt) diz a base: Net/Gross no nome, ou um campo *Basis no mesmo model.
// Código 1 = reprova.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const aqui = (p) => fileURLToPath(new URL(p, import.meta.url));

export function camposCents(schema) {
  const campos = [];
  for (const [, , model, corpo] of schema.matchAll(/^(model|type|view)\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const linhas = corpo.split('\n').map((l) => l.trim().match(/^(\w+)\s+(\S+)/)).filter(Boolean);
    const temBase = linhas.some(([, nome]) => /(^b|B)asis$/.test(nome));
    for (const [, nome, tipo] of linhas) {
      if (nome.endsWith('Cents')) campos.push({ campo: `${model}.${nome}`, nome, tipo, temBase });
    }
  }
  return campos;
}

export function conferirCents(schema, base = []) {
  const antigos = new Set(base);
  const erros = [];
  for (const { campo, nome, tipo, temBase } of camposCents(schema)) {
    if (!/^(Int|BigInt)\??$/.test(tipo)) erros.push(`${campo}: centavos têm de ser Int ou BigInt (é ${tipo})`);
    if (!antigos.has(campo) && !temBase && !/(^net|^gross|Net|Gross)/.test(nome)) {
      erros.push(`${campo}: coluna *Cents sem base (use Net/Gross no nome ou um campo *Basis no model)`);
    }
  }
  return erros;
}

export const lerBase = () =>
  readFileSync(aqui('./cents-base.txt'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arquivo = process.argv[2] ?? aqui('../../backend/prisma/schema.prisma');
  const erros = conferirCents(readFileSync(arquivo, 'utf8'), lerBase());
  for (const e of erros) console.error(`CENTS: ${e}`);
  console.log(erros.length ? 'CENTS REPROVADO' : 'CENTS OK');
  process.exit(erros.length ? 1 : 0);
}
