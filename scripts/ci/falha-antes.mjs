// Job falha-antes: volta o produto do PR para a base e exige que algum teste novo falhe por asserção.
// Uso no CI: node scripts/ci/falha-antes.mjs (lê $GITHUB_EVENT_PATH; mexe na cópia de trabalho).
import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { arquivosDoDiff, ehDependabot, git, lerEvento, linha } from './pr.mjs';

const TESTE = /^((backend|frontend)\/src\/.*\.test\.ts|scripts\/.*\.test\.mjs)$/;

export function testesDoPr(arquivos) {
  return arquivos.filter((f) => TESTE.test(f));
}

// Mesmo jeito do npm test: backend com tsx de dentro de backend/; frontend e scripts com node --test.
export function comandoDoTeste(arq) {
  if (arq.startsWith('backend/')) return { cwd: 'backend', args: ['--import', 'tsx', '--test', arq.slice(8)] };
  if (arq.startsWith('frontend/')) return { cwd: 'frontend', args: ['--test', arq.slice(9)] };
  return { cwd: '.', args: ['--test', arq] };
}

export function classificarSaida(status, saida) {
  if (status === 0) return 'verde';
  if (/AssertionError|ERR_ASSERTION/.test(saida)) return 'assercao';
  if (/ERR_MODULE_NOT_FOUND|Cannot find module|does not provide an export named/.test(saida)) return 'import';
  return 'outro';
}

export function veredito(resultados) {
  if (!resultados.length) {
    return { estado: 'REPROVA', mensagem: 'PR sem teste novo ou alterado e sem a linha "Falha-antes: isento <motivo>"' };
  }
  const vermelho = resultados.find((r) => r.tipo === 'assercao');
  if (vermelho) return { estado: 'OK', mensagem: `${vermelho.arquivo} falha por asserção sem a mudança` };
  if (resultados.every((r) => r.tipo === 'verde')) {
    return { estado: 'REPROVA', mensagem: 'o teste novo não falha sem a mudança (passou com o produto da base)' };
  }
  return {
    estado: 'INCONCLUSIVO',
    mensagem: 'nenhum teste falhou por asserção; sem a mudança deu erro de import ou de execução. '
      + 'Faça o teste falhar por asserção ou peça a isenção ao coordenador.',
  };
}

function rodar() {
  const pr = lerEvento();
  if (ehDependabot(pr)) return console.log('FALHA-ANTES isento: PR do Dependabot');
  const isencao = linha(pr.corpo, 'Falha-antes');
  if (isencao && /^isento\s+\S/.test(isencao)) return console.log(`FALHA-ANTES ${isencao}`);

  const testes = testesDoPr(arquivosDoDiff(pr.base, { filtro: 'd' }));
  if (!testes.length) {
    console.log(`REPROVA: ${veredito([]).mensagem}`);
    process.exit(1);
  }
  // Produto volta ao ponto de partida do PR; o que o PR criou some.
  const partida = git(['merge-base', `origin/${pr.base}`, 'HEAD']).trim();
  const novos = new Set(arquivosDoDiff(pr.base, { filtro: 'A' }));
  const produto = arquivosDoDiff(pr.base).filter((f) => !TESTE.test(f));
  const voltar = produto.filter((f) => !novos.has(f));
  if (voltar.length) git(['checkout', partida, '--', ...voltar]);
  for (const f of produto.filter((f) => novos.has(f))) rmSync(f, { force: true });
  console.log(`produto voltado para ${partida.slice(0, 12)}: ${voltar.length} arquivo(s); apagados: ${produto.length - voltar.length}`);

  // Sem NODE_TEST_CONTEXT: herdado de um node --test, ele faz o filho sair com 0.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const resultados = testes.map((arquivo) => {
    const { cwd, args } = comandoDoTeste(arquivo);
    const r = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60 * 1000 });
    const saida = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    const tipo = classificarSaida(r.status, saida);
    console.log(`${arquivo}: ${tipo}`);
    if (tipo !== 'verde') console.log(saida.split('\n').slice(-40).join('\n'));
    return { arquivo, tipo };
  });
  const v = veredito(resultados);
  if (v.estado === 'OK') return console.log(`FALHA-ANTES OK: ${v.mensagem}`);
  console.log(`${v.estado}: ${v.mensagem}`);
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) rodar();
