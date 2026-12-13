// Job rastreio: título, branch, Tarefa e Origem do PR pelas regex de scripts/rastreio.regex.
// Uso no CI: node scripts/ci/rastreio.mjs (lê $GITHUB_EVENT_PATH). Código 1 = reprova.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ehDependabot, idDoTitulo, lerEvento, linha } from './pr.mjs';

const ARQ_REGEX = fileURLToPath(new URL('../rastreio.regex', import.meta.url));

export function lerRegex(caminho = ARQ_REGEX) {
  const r = {};
  for (const l of readFileSync(caminho, 'utf8').split('\n')) {
    const m = l.match(/^([a-z]+) (\S.*)$/);
    if (m) r[m[1]] = new RegExp(m[2]);
  }
  for (const nome of ['titulo', 'branch', 'reservado']) {
    if (!r[nome]) throw new Error(`falta a regex "${nome}" em ${caminho}`);
  }
  return r;
}

export function slugDoId(id) {
  return id.toLowerCase().replaceAll('/', '_');
}

// Entre o tipo e o primeiro "--" do branch.
export function slugDoBranch(branch) {
  const m = branch.match(/^[a-z]+\/(.*?)--/);
  return m ? m[1] : null;
}

export function conferirRastreio(pr, regex) {
  const erros = [];
  const avisos = [];
  if (ehDependabot(pr)) return { erros, avisos: ['PR do Dependabot: título e corpo não são conferidos'] };

  const id = idDoTitulo(pr.titulo);
  if (!regex.titulo.test(pr.titulo) || !id) {
    erros.push(`título fora do padrão "[<id>] descrição": ${pr.titulo}`);
  }
  if (!regex.branch.test(pr.head)) {
    erros.push(`branch fora do padrão "<tipo>/<id>--<descrição>": ${pr.head}`);
  } else if (id && slugDoBranch(pr.head) !== slugDoId(id)) {
    erros.push(`o id do branch (${slugDoBranch(pr.head)}) não bate com o do título (${slugDoId(id)})`);
  }
  if (id) {
    const tarefa = linha(pr.corpo, 'Tarefa');
    if (tarefa !== id) erros.push(`o corpo precisa da linha "Tarefa: ${id}" (achei: ${tarefa ?? 'nada'})`);
    if (regex.reservado.test(id) && !linha(pr.corpo, 'Origem')) {
      erros.push(`id reservado ${id}: o corpo precisa da linha "Origem: <chamado, alerta, id original ou dependência>"`);
    }
    avisos.push('id não conferido no CSV (docs/TAREFAS.csv não existe no repositório)');
  }
  return { erros, avisos };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { erros, avisos } = conferirRastreio(lerEvento(), lerRegex());
  for (const a of avisos) console.log(`aviso: ${a}`);
  for (const e of erros) console.log(`REPROVA: ${e}`);
  if (erros.length) process.exit(1);
  console.log('RASTREIO OK');
}
