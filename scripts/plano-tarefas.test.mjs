// Testes do scripts/plano-tarefas.sh com CSVs de exemplo (sem ler /root).
// Rodar: node --test scripts/plano-tarefas.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./plano-tarefas.sh", import.meta.url));
const CAB = "id,titulo,pista,depende_de,agente,modelo,revisor,estado";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "plano-tarefas-"));
let n = 0;

// Linhas de tarefa do coord/TAREFAS.csv até a leva 3 (34 tarefas), coladas como texto.
const CSV34 = `id,titulo,pista,depende_de,agente,modelo,revisor,estado
P0,Codigo no GitHub com CI (ou remoto local pelo plano B),H,,coordenador,-,-,ESPERA
DOC.0,Ensaio seco: tarefa de um comentario pelo fluxo completo,coord,P0,coordenador,-,-,PASSO0
0.43,Textos da Fase 0 em docs/TEXTOS_FASE0.md (inclui o aviso de lead),H,,engineering-technical-writer,claude-sonnet-5-5,usuario,FILA
0.38,Inventario dos envios por sendEvoGoText,A,DOC.0,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
V1a,synced_at guarda a primeira chegada do lead,A,0.38,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.37,Aviso de lead sem emoji com rotulo direto,A,V1a;0.43,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
IG.3a,Motor do Instagram so a logica (IG.3a/logica),I,DOC.0,engineering-backend-architect,claude-opus-5-5,engineering-code-reviewer,FILA
0.22a,deploy.sh com ref BUILD_SHA deploys.log tag e recusas,C,DOC.0;P0,engineering-devops-automator,claude-opus-5-5,engineering-code-reviewer,FILA
0.41b,status-resumo.sh,C,DOC.0;0.22a,engineering-devops-automator,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.14,Teste que impede abrir a rota antiga de recebidas sem segredo,B,DOC.0,security-appsec-engineer,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.3,Corpo cru e limite de 2 MB nas rotas de webhook,B,0.14,security-appsec-engineer,claude-opus-5-5,engineering-code-reviewer,FILA
0.4,Assinatura conferida antes do banco e limite por IP folgado,B,0.3,security-appsec-engineer,claude-opus-5-5,engineering-code-reviewer,FILA
0.31,Cliente de API comum no frontend e teste da regra de fetch,D,,engineering-frontend-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.32,Teste das politicas de seguranca do nginx,D,0.31,security-appsec-engineer,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.33,Balao do atendente legivel na conversa,D,0.32,engineering-frontend-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
V2a-a,upsertLeadRows e kickLeadNotify atras da chave LEAD_NOTIFY_KICK,A,V1a,engineering-senior-developer,claude-opus-5-5,engineering-code-reviewer,FILA
0.13a-1,Consumidores do motivo de nao enviado leem codigo e nao texto,A,V2a-a,engineering-senior-developer,claude-opus-5-5,engineering-code-reviewer,FILA
0.13a-2,Textos de motivo e de alerta sem travessao e sem emoji,A,0.13a-1;0.7,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.36a,Lista fechada das flags de desligamento e dos agendadores,F,,engineering-backend-architect,claude-opus-5-5,engineering-code-reviewer,FILA
0.6-b,runTick waitInFlight e wake no heartbeat,F,0.36a,engineering-backend-architect,claude-opus-5-5,engineering-code-reviewer,FILA
0.5a,Teste de isolamento por rota (parte sem banco),G,,security-appsec-engineer,claude-opus-5-5,engineering-code-reviewer,FILA
0.36c,Titulos de push sem emoji,G,0.5a,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.26-pre,Teste de caracterizacao do processOutboxRow com Prisma falso,A,0.38,engineering-senior-developer,claude-opus-5-5,engineering-code-reviewer,FILA
0.9,Quarentena: zerar consecutiveFailures e fechar a tarefa ao liberar o chip,A,0.26-pre,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.7,Erro passageiro ao carregar o gateway vira nova tentativa,A,0.26-pre;0.13a-1,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
V3.1,Interruptor sem deploy parte do servidor (sendAllowed) atras da chave,A,0.26-pre;0.13a-2;0.6-b,engineering-backend-architect,claude-opus-5-5,engineering-code-reviewer,FILA
0.3-pre,Extrair buildApp() para app.ts,B,0.36a,engineering-backend-architect,claude-sonnet-5-5,engineering-code-reviewer,FILA
0.36b,Registro de modulos registerModules com ganchos de privacidade,B,0.3-pre,engineering-backend-architect,claude-opus-5-5,engineering-code-reviewer,FILA
0.16,Regras de automacao antigas: validar delayMinutes e triggerType,D,,engineering-senior-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
1.17-r,Rota da aba Automacoes (recorte 1.17/r),D,0.31,engineering-frontend-developer,claude-sonnet-5-5,engineering-code-reviewer,FILA
1.20-a,Rascunho do DESIGN.md mapa do menu glossario e 4 estados,D,1.17-r,engineering-frontend-developer,claude-opus-5-5,engineering-code-reviewer,FILA
0.42c,docs/DECISOES.md com valor_assumido,H,,engineering-technical-writer,claude-sonnet-5-5,engineering-code-reviewer,FILA
IG.0,Especificacao do motor unico com IG.0a (f a j),H,0.42c,engineering-technical-writer,claude-opus-5-5,engineering-code-reviewer,FILA
V3.9,Plano de incidente do numero mestre (L11),H,,engineering-technical-writer,claude-sonnet-5-5,engineering-code-reviewer,FILA
`;

function csv(linhas, cab = CAB) {
  const f = path.join(TMP, `t${n++}.csv`);
  fs.writeFileSync(f, [cab, ...linhas].join("\n") + "\n");
  return f;
}
function roda(...args) {
  const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr, tudo: r.stdout + r.stderr };
}
const linha = (id, pista, dep = "", extra = "") => `${id},t ${id},${pista},${dep},a,m,r,FILA${extra}`;

test("ciclo A->B->C->A: código 1 e o caminho", () => {
  const f = csv([linha("A", "X", "C"), linha("B", "X", "A"), linha("C", "X", "B")]);
  const r = roda("--csv", f);
  assert.equal(r.code, 1);
  assert.match(r.tudo, /ciclo: (A -> B -> C -> A|B -> C -> A -> B|C -> A -> B -> C)/);
});

test("dependência inexistente, id duplicado e id com espaço: uma linha cada", () => {
  const f = csv([linha("A", "X"), linha("A", "X"), linha("B", "X", "Z"), linha("0.6 b", "X")]);
  const r = roda("--csv", f);
  assert.equal(r.code, 1);
  const erros = r.err.trim().split("\n");
  assert.equal(erros.length, 3, r.err);
  assert.ok(erros.some((l) => /id duplicado: A/.test(l)));
  assert.ok(erros.some((l) => /B: dependência inexistente: Z/.test(l)));
  assert.ok(erros.some((l) => /id inválido: 0\.6 b/.test(l)));
});

test("id com -- ou parênteses é reprovado; 0.6/a e IG.3a passam", () => {
  const f = csv([linha("A--b", "X"), linha("C(1)", "X"), linha("0.6/a", "X"), linha("IG.3a", "Y")]);
  const r = roda("--csv", f);
  assert.equal(r.code, 1);
  assert.equal(r.err.trim().split("\n").length, 2, r.err);
});

test("X(prod): só 0.12 de 0.20-min e IG.10 de IG.10a", () => {
  const ok = csv([linha("0.20-min", "H"), linha("0.12", "A", "0.20-min(prod)"), linha("IG.10a", "I"), linha("IG.10", "I", "IG.10a(prod)")]);
  assert.equal(roda("--csv", ok).code, 0);
  const ruim = csv([linha("A", "X"), linha("B", "X", "A(prod)")]);
  const r = roda("--csv", ruim);
  assert.equal(r.code, 1);
  assert.match(r.err, /B: dependência com \(prod\) não permitida: A\(prod\)/);
});

test("X(prod) só libera com X em PRONTA-PROD", () => {
  const f = csv([linha("0.20-min", "H"), linha("0.12", "A", "0.20-min(prod)")]);
  const est = path.join(TMP, "estado1.md");
  fs.writeFileSync(est, "| id | pista | estado |\n|---|---|---|\n| 0.20-min | H | PRONTA-CI |\n");
  assert.doesNotMatch(roda("--csv", f, "--estado", est).out, /PRONTA-PARA-ABRIR.*: 0\.12/);
  fs.writeFileSync(est, "| id | pista | estado |\n|---|---|---|\n| 0.20-min | H | PRONTA-PROD |\n");
  const r = roda("--csv", f, "--estado", est);
  assert.match(r.out, /PRONTA-PARA-ABRIR.*: 0\.12/);
});

test("--prontas P0,DOC.0 sobre as 34 tarefas: mesma saída do checa-grafo.py", () => {
  const f = path.join(TMP, "t34.csv");
  fs.writeFileSync(f, CSV34);
  const r = roda("--csv", f, "--prontas", "P0,DOC.0");
  assert.equal(r.code, 0, r.err);
  const l = r.out.split("\n").find((x) => x.startsWith("PRONTA-PARA-ABRIR"));
  assert.equal(
    l.split(": ")[1],
    "0.43, 0.38, IG.3a, 0.22a, 0.14, 0.31, 0.36a, 0.5a, 0.16, 0.42c, V3.9",
  );
  assert.match(r.out, /^SEM CICLO$/m);
  assert.match(r.out, /^nivel 0: P0 {2}<- -$/m);
  assert.match(r.out, /^nivel 1: DOC\.0 {2}<- P0$/m);
});

test("--estado lê NO-MAIN, PRONTA-CI e PRONTA-PROD do ESTADO.md", () => {
  const f = csv([linha("A", "X"), linha("B", "X", "A"), linha("C", "X", "B"), linha("D", "X", "C")]);
  const est = path.join(TMP, "estado2.md");
  fs.writeFileSync(est, "# x\n\n| id | pista | estado | tentativa |\n|---|---|---|---|\n| A | X | NO-MAIN (squash) | 1 |\n| B | X | PRONTA-CI | 1 |\n| C | X | DEV | 1 |\n");
  const r = roda("--csv", f, "--estado", est);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^PRONTA-PARA-ABRIR.*: C$/m);
});

test("caminho crítico: a cadeia mais pesada sai primeiro e a soma bate", () => {
  const cab = CAB + ",estimativa";
  const f = csv(
    [
      linha("A", "X", "", ",0.5"),
      linha("B", "X", "A", ",1"),
      linha("C", "X", "B", ',"0,5 a 0,75"'),
      linha("D", "Y", "A", ",1.5"),
      linha("E", "Z", "", ",0.25"),
    ],
    cab,
  );
  const r = roda("--csv", f);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^CAMINHO CRITICO \(soma 2,25 dias; 0 sem estimativa\): A -> B -> C$/m);
});

test("caminho crítico: tarefa sem estimativa vale 1 e a saída conta quantas", () => {
  const cab = CAB + ",estimativa";
  const f = csv([linha("A", "X", "", ",0.5"), linha("B", "X", "A", ","), linha("C", "X", "B", ",")], cab);
  const r = roda("--csv", f);
  assert.match(r.out, /^CAMINHO CRITICO \(soma 2,5 dias; 2 sem estimativa, contadas como 1\): A -> B -> C$/m);
});

test("caminho crítico ignora tarefas prontas", () => {
  const f = csv([linha("A", "X"), linha("B", "X", "A"), linha("C", "X", "B")]);
  const r = roda("--csv", f, "--prontas", "A");
  assert.match(r.out, /^CAMINHO CRITICO \(soma 2 dias; 2 sem estimativa, contadas como 1\): B -> C$/m);
});

test("--estimativas sobrepõe a coluna", () => {
  const f = csv([linha("A", "X"), linha("B", "X", "A")]);
  const e = path.join(TMP, "est.txt");
  fs.writeFileSync(e, "# comentário\nA,0.5\nB,1 a 1,5\n");
  const r = roda("--csv", f, "--estimativas", e);
  assert.match(r.out, /^CAMINHO CRITICO \(soma 2 dias; 0 sem estimativa\): A -> B$/m);
});

test("estimativa acima de 2 dias reprova; tarefa humana fica fora", () => {
  const cab = CAB + ",estimativa";
  const f = csv([linha("A", "X", "", ",2.5"), linha("B", "X", "", ",2"), linha("1.22", "H", "", ",3").replace(",a,m,r,", ",coordenador,-,-,"), linha("H2", "H", "", ",3")], cab);
  const r = roda("--csv", f);
  assert.equal(r.code, 1);
  assert.equal(r.err.trim().split("\n").length, 2, r.err);
  assert.match(r.err, /A: estimativa 2,5 dias acima de 2 sem divisão/);
  assert.match(r.err, /H2: estimativa 3 dias/);
});

test("--serie-por-pista: duas tarefas da mesma pista sem dependência ficam em série", () => {
  const f = csv([linha("A", "X"), linha("B", "X"), linha("C", "Y")]);
  const sem = roda("--csv", f);
  assert.match(sem.out, /^PRONTA-PARA-ABRIR.*: A, B, C$/m);
  const com = roda("--csv", f, "--serie-por-pista");
  assert.match(com.out, /^PRONTA-PARA-ABRIR.*: A, C$/m);
  assert.match(com.out, /^nivel 1: B {2}<- A$/m);
});

test("--serie-por-pista segue a dependência explícita, não a ordem das linhas", () => {
  const f = csv([linha("A", "X", "B"), linha("B", "X")]);
  const r = roda("--csv", f, "--serie-por-pista");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^nivel 0: B {2}<- -$/m);
  assert.match(r.out, /^nivel 1: A {2}<- B$/m);
});

test("--serie-por-pista só acusa ciclo das dependências explícitas", () => {
  const f = csv([linha("A", "X", "B"), linha("B", "Y", "A")]);
  const r = roda("--csv", f, "--serie-por-pista");
  assert.equal(r.code, 1);
  assert.match(r.err, /ciclo:/);
});

test("(prod) não vale para ids sem relação com a lista curta", () => {
  const f = csv([linha("0.20-min", "H"), linha("0.12-x", "A", "0.20-min(prod)")]);
  assert.match(roda("--csv", f).err, /0\.12-x: dependência com \(prod\) não permitida/);
});

test("uso errado: código 2", () => {
  assert.equal(roda().code, 2);
  assert.equal(roda("--csv", "/nao/existe.csv").code, 2);
  assert.equal(roda("--csv", csv([linha("A", "X")]), "--prontas", "A", "--estado", "x").code, 2);
});

test("mesma entrada, mesma saída", () => {
  const f = path.join(TMP, "t34b.csv");
  fs.writeFileSync(f, CSV34);
  for (const extra of [[], ["--serie-por-pista"]]) {
    const a = roda("--csv", f, "--prontas", "P0,DOC.0", ...extra);
    const b = roda("--csv", f, "--prontas", "P0,DOC.0", ...extra);
    assert.equal(a.code, b.code);
    assert.equal(a.out, b.out);
    assert.equal(a.err, b.err);
  }
  // No CSV real a série por pista não inventa ciclo.
  assert.equal(roda("--csv", f, "--prontas", "P0,DOC.0", "--serie-por-pista").code, 0);
});
