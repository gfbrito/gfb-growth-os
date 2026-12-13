// Leitura comum do PR para os jobs rastreio, check-lane e falha-antes.
// Lê só o JSON do evento ($GITHUB_EVENT_PATH) e o git local; nada de API nem token.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export function lerEvento(caminho = process.env.GITHUB_EVENT_PATH) {
  if (!caminho) throw new Error('GITHUB_EVENT_PATH não definido');
  const pr = JSON.parse(readFileSync(caminho, 'utf8')).pull_request;
  if (!pr) throw new Error('o evento não é de pull request');
  return {
    titulo: pr.title ?? '',
    corpo: pr.body ?? '',
    head: pr.head?.ref ?? '',
    base: pr.base?.ref ?? '',
    autor: pr.user?.login ?? '',
  };
}

// Corpo sem comentários HTML: o que está comentado no modelo de PR não conta.
export function corpoLimpo(corpo) {
  return (corpo ?? '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
}

// Valor da linha "Rotulo: valor" (a primeira), ou null.
export function linha(corpo, rotulo) {
  const m = corpoLimpo(corpo).match(new RegExp(`^${rotulo}:[ \\t]*(\\S.*?)[ \\t]*$`, 'm'));
  return m ? m[1] : null;
}

// Id entre colchetes no começo do título, ou null.
export function idDoTitulo(titulo) {
  const m = (titulo ?? '').match(/^\[([^\]\s]+)\]/);
  return m ? m[1] : null;
}

export function ehDependabot(pr) {
  return pr.autor === 'dependabot[bot]' && pr.head.startsWith('dependabot/');
}

export function git(args, opts = {}) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} falhou: ${r.stderr}`);
  return r.stdout;
}

// Arquivos do diff origin/<base>...HEAD. filtro = --diff-filter do git (ex.: 'd' tira os apagados).
export function arquivosDoDiff(base, { cwd, filtro } = {}) {
  const args = ['diff', '--name-only', '--no-renames', ...(filtro ? [`--diff-filter=${filtro}`] : []), `origin/${base}...HEAD`];
  return git(args, { cwd }).split('\n').filter(Boolean);
}
