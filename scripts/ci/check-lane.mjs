// Job check-lane: o diff do PR fica no bloco ```escopo do corpo; protegido exige APROVADO <id> <patch-id>.
// Mesma regra do check-lane.sh local. Uso no CI: node scripts/ci/check-lane.mjs (lê $GITHUB_EVENT_PATH).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { arquivosDoDiff, corpoLimpo, ehDependabot, git, idDoTitulo, lerEvento } from './pr.mjs';

export const PROTEGIDOS = ['.github/*', 'scripts/deploy.sh', 'CLAUDE.md', 'backend/prisma/schema.prisma', 'backend/prisma/migrations/*'];
// Pathspec do patch-id: cobre todos os PROTEGIDOS.
const PATHSPEC = ['.github', 'scripts/deploy.sh', 'CLAUDE.md', 'backend/prisma/schema.prisma', 'backend/prisma/migrations'];

// Como o [[ arq == glob ]] do bash: * pega qualquer coisa (inclusive /), ? um caractere, [..] uma classe.
export function globCasa(glob, arq) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[' && glob.indexOf(']', i + 2) > 0) {
      const fim = glob.indexOf(']', i + 2);
      let classe = glob.slice(i + 1, fim).replace(/\\/g, '\\\\');
      if (classe[0] === '!') classe = '^' + classe.slice(1);
      re += `[${classe}]`;
      i = fim;
    } else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 's').test(arq);
}

// Globs do bloco ```escopo do corpo, ou null se não houver bloco.
export function blocoEscopo(corpo) {
  const m = corpoLimpo(corpo).match(/^```escopo[ \t]*\n([\s\S]*?)^```/m);
  if (!m) return null;
  return m[1].split('\n').map((l) => l.trim()).filter(Boolean);
}

export const ehProtegido = (arq) => PROTEGIDOS.some((g) => globCasa(g, arq));

function aprovado(corpo, id, patchId) {
  if (!id || !patchId) return false;
  return [...corpoLimpo(corpo).matchAll(/^APROVADO (\S+) ([0-9a-f]{40})[ \t]*$/gm)].some((m) => m[1] === id && m[2] === patchId);
}

export function conferirLane({ pr, arquivos, patchId }) {
  const erros = [];
  if (ehDependabot(pr)) {
    for (const f of arquivos) {
      if (!/(^|\/)package(-lock)?\.json$/.test(f)) erros.push(`REPROVA (Dependabot só mexe em package.json e package-lock.json): ${f}`);
    }
    return { erros };
  }
  const escopo = blocoEscopo(pr.corpo);
  if (!escopo) {
    erros.push('REPROVA: o PR não tem bloco escopo; cole o bloco ```escopo da ficha no corpo do PR');
    return { erros };
  }
  const id = idDoTitulo(pr.titulo);
  for (const f of arquivos) {
    if (/(^|\/)\.claude\//.test(f)) erros.push(`REPROVA (.claude): ${f}`);
    else if (ehProtegido(f)) {
      if (!aprovado(pr.corpo, id, patchId)) {
        erros.push(`PROTEGIDO sem aprovação: ${f} (o coordenador põe no corpo: APROVADO ${id ?? '<id>'} ${patchId ?? '<patch-id>'})`);
      }
    } else if (!escopo.some((g) => globCasa(g, f))) erros.push(`FORA DA PISTA: ${f}`);
  }
  return { erros };
}

// git diff origin/<base>...HEAD -- <protegidos> | git patch-id --stable
export function calcularPatchId(base, cwd) {
  const diff = git(['diff', `origin/${base}...HEAD`, '--', ...PATHSPEC], { cwd });
  const r = spawnSync('git', ['patch-id', '--stable'], { cwd, input: diff, encoding: 'utf8' });
  return r.stdout.split(' ')[0] || null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pr = lerEvento();
  const arquivos = arquivosDoDiff(pr.base);
  const patchId = arquivos.some(ehProtegido) ? calcularPatchId(pr.base) : null;
  const { erros } = conferirLane({ pr, arquivos, patchId });
  for (const e of erros) console.log(e);
  if (erros.length) process.exit(1);
  console.log(`LANE OK (${arquivos.length} arquivos)`);
}
