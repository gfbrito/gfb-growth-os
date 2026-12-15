/**
 * Confere docs/OPERACAO.md, docs/VENCIMENTOS.md e docs/operacao-log.md.
 *   cd backend && node --import tsx --test src/docs/operacao.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, "../../..");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(path.join(raiz, "docs"));
const test = (nome: string, fn: () => void) => nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const caminho = (rel: string) => path.join(raiz, rel);
const ler = (rel: string) => (semDocs || !fs.existsSync(caminho(rel)) ? "" : fs.readFileSync(caminho(rel), "utf8"));

const operacao = ler("docs/OPERACAO.md");
const vencimentos = ler("docs/VENCIMENTOS.md");
const log = ler("docs/operacao-log.md");
const runbook = ler("docs/RUNBOOK.md");
const linhasOp = operacao.split("\n");

test("os três arquivos existem", () => {
  for (const f of ["docs/OPERACAO.md", "docs/VENCIMENTOS.md", "docs/operacao-log.md"]) assert.ok(fs.existsSync(caminho(f)), `falta ${f}`);
});

test("aviso PROVISÓRIO logo depois do título, citando D43", () => {
  assert.ok(linhasOp[0]?.startsWith("# "), "a primeira linha tem que ser o título");
  const prox = linhasOp.slice(1).find((l) => l.trim() !== "");
  assert.equal(prox, "PROVISÓRIO: D43 sem substituto; rotina só do dono até a resposta.");
});

test("as seis seções, na ordem", () => {
  const esperadas = ["## Diária (5 min)", "## Semanal (30 min)", "## Mensal (1 h)", "## A cada 3 meses", "## Ausência", "## Horas por semana"];
  const achadas = linhasOp.filter((l) => l.startsWith("## "));
  assert.deepEqual(achadas, esperadas);
});

test("todo título de página do runbook citado existe como ### no RUNBOOK.md", () => {
  const titulos = new Set(runbook.split("\n").filter((l) => l.startsWith("### ")).map((l) => l.slice(4)));
  const citados = [...operacao.matchAll(/página "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(citados.length >= 8, `só ${citados.length} páginas do runbook citadas`);
  for (const c of citados) assert.ok(titulos.has(c), `RUNBOOK.md não tem a página "${c}"`);
});

test("vencimentos: tabela com as 8 linhas e datas válidas", () => {
  const ls = vencimentos.split("\n");
  const i = ls.findIndex((l) => l.trim() === "| Item | Vence em | Dono | Aviso em | Onde conferir |");
  assert.ok(i >= 0, "falta o cabeçalho da tabela");
  const linhas = ls.slice(i + 2).filter((l) => l.startsWith("|"));
  const itens = ["Tokens da Meta", "Verificação da empresa", "Revisão do app", "Domínio", "Certificado", "Conta do vigia", "Versão da Graph API", "Tabela de preços"];
  assert.equal(linhas.length, itens.length);
  itens.forEach((nome, k) => assert.ok(linhas[k].split("|")[1].trim().startsWith(nome), `linha ${k + 1} devia ser "${nome}"`));
  for (const l of linhas) {
    const c = l.split("|").map((x) => x.trim());
    for (const v of [c[2], c[4]]) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(v) || v === "a conferir", `data inválida (${v}): ${l}`);
    assert.ok(c[3].length > 0 && c[5].length > 0, `dono ou local vazio: ${l}`);
  }
});

test("molde do log tem o cabeçalho certo", () => {
  assert.ok(log.split("\n").includes("| Data | Rotina | Quem | Tudo verde? | Observação |"));
});

test("sem segredo, sem travessão, substituto só como a definir", () => {
  const re = /\b([A-Z0-9_]*(?:_KEY|_SECRET|_TOKEN|_PASS|DATABASE_URL))\s*[=:]\s*(\S+)/;
  for (const [nome, t] of [["OPERACAO", operacao], ["VENCIMENTOS", vencimentos], ["operacao-log", log]]) {
    assert.ok(!/[—–]/.test(t), `${nome}: travessão`);
    for (const l of t.split("\n")) {
      const m = re.exec(l);
      assert.ok(!m, `${nome}: parece valor de segredo (${m?.[1]}): ${l}`);
      if (/substituto/i.test(l)) {
        assert.ok(!/substituto\s*:/i.test(l) || /^Substituto: (a definir|nenhum)/.test(l), `${nome}: substituto com valor depois de dois-pontos: ${l}`);
        assert.ok(!/substituto\s+(é|:)\s*[A-Z][a-zà-ú]+/.test(l), `${nome}: nome de pessoa no lugar do substituto: ${l}`);
        const ok = /a definir \(D43\)|Hoje não há substituto|[Ss]em substituto|o substituto (faz|também)|ao substituto|do substituto/.test(l);
        assert.ok(ok, `${nome}: substituto sem "a definir": ${l}`);
        if (/^(Quem faz|Dono)/.test(l) || /\|\s*o dono\s*\|/.test(l)) assert.ok(/substituto a definir \(D43\)|[Ss]em substituto/.test(l), `${nome}: linha de dono sem "substituto a definir (D43)": ${l}`);
      }
    }
  }
  assert.ok(operacao.includes("substituto a definir (D43)"));
  const pg = /docs\/RUNBOOK\.md/;
  assert.ok(pg.test(operacao) && /^## Modelos de aviso/m.test(runbook), "seção Modelos de aviso citada no OPERACAO tem que existir no RUNBOOK");
  const cit = /página "([^"]+)"/.exec(vencimentos);
  if (cit) assert.ok(runbook.includes(`### ${cit[1]}`), `VENCIMENTOS cita página inexistente: ${cit[1]}`);
});

test("OPERACAO traz a trava do teto da D99 e a ausência longa", () => {
  assert.match(operacao, /Passou do teto da D99 \(hoje na D109\) por 2 semanas seguidas: não entra cliente novo/);
  assert.match(operacao, /Suporte e montagem por cliente \| o dono \| substituto a definir \(D43\) \| pendente da 1C\.10b/);
  assert.match(operacao, /só com a S e com revisão de leitura/);
  assert.match(operacao, /horas medidas do cliente anterior \(C9\) couberem no teto da D99 \(hoje na D109\)/);
});

test("a trava do substituto recusa nome de pessoa", () => {
  const ruim = (l: string) => /substituto\s*:/i.test(l) && !/^Substituto: (a definir|nenhum)/.test(l);
  assert.ok(ruim("Substituto: Maria; o alerta vai ao substituto"));
  assert.ok(!ruim("Quem faz: o dono; substituto a definir (D43)."));
});

test("semanal 3, 6 e 7 dizem onde olhar; horas por semana é tabela", () => {
  assert.match(operacao, /3\. PRs de segurança\. No GitHub/);
  assert.match(operacao, /6\. Bugs abertos\. No GitHub/);
  assert.match(operacao, /7\. `governance_events` da semana \(5 min\)\. Hoje não há tela/);
  assert.match(operacao, /Pendente da 0\.41b: marcar "lido" no resumo de sexta/);
  assert.match(operacao, /\| Linha \| Dono \| Reserva \| Horas por semana \|/);
  assert.ok(linhasOp.every((l) => l === l.trimEnd()), "linha com espaço no fim");
});

test("troca do segredo da Meta usa os nomes reais, ordem segura, reinício e avisa do leadgen", () => {
  for (const nome of [
    "META_APP_SECRET_WHATSAPP",
    "META_APP_SECRET_WHATSAPP_PREV",
    "META_APP_SECRET_INSTAGRAM",
    "META_APP_SECRET_INSTAGRAM_PREV",
    "META_APP_SECRET_LEADGEN",
  ]) {
    assert.ok(operacao.includes(nome), `falta o nome real da variável ${nome}`);
  }
  assert.ok(!operacao.includes("META_APP_SECRET_<APP>"), "não usar o marcador <APP>");
  assert.ok(!operacao.includes("a IG.2r não entrou"), "linha velha sobre IG.2r");
  assert.match(operacao, /exige reiniciar o `growthos-backend`/);
  assert.match(operacao, /META_APP_SECRET_LEADGEN` e não tem `_PREV`.*ainda não tem troca sem interrupção/);
  const p1 = operacao.indexOf("1. Copie o valor atual");
  const p2 = operacao.indexOf("2. Gere o segredo novo");
  const p3 = operacao.indexOf("3. Ponha o segredo novo");
  const p4 = operacao.indexOf("4. Confira um POST assinado");
  const p5 = operacao.indexOf("5. Em até 24 h, apague");
  assert.ok(p1 > 0 && p1 < p2 && p2 < p3 && p3 < p4 && p4 < p5, "ordem da troca do segredo fora do padrão seguro");
});

test("mensal 5 explica efeito do sends.all, janela, variáveis e leitura da fila parada", () => {
  assert.match(operacao, /`sends\.all` \(organização `_system`\) para todo envio de todos os clientes/);
  assert.match(operacao, /sem disparo agendado \(horário a definir pelo dono\)/);
  assert.match(operacao, /`SEND_SWITCHES_ENABLED=1` e `DIRECT_SEND_BRAKE_ENABLED=1`/);
  assert.match(operacao, /`fila\.whatsapp\.sending` em `0` e `fila\.whatsapp\.oldestQueuedAgeS` subindo/);
});

test("o filtro de segredo pega valor e deixa passar só o nome", () => {
  const re = /\b([A-Z0-9_]*(?:_KEY|_SECRET|_TOKEN|_PASS|DATABASE_URL))\s*[=:]\s*(\S+)/;
  assert.ok(re.test("META_APP_SECRET=abc"));
  assert.ok(!re.test("troque `META_APP_SECRET_WHATSAPP` e apague `META_APP_SECRET_WHATSAPP_PREV`"));
});
