/**
 * Confere a forma de docs/INCIDENTE_NUMERO_MESTRE.md (V3.9).
 *   cd backend && node --import tsx --test src/docs/incidenteMestre.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const arquivo = path.resolve(aqui, "../../../docs/INCIDENTE_NUMERO_MESTRE.md");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(arquivo);
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const texto = (semDocs ? "" : fs.readFileSync(arquivo, "utf8"));

const CENARIOS = [
  "Token vazado",
  "Número bloqueado ou com qualidade baixa",
  "App desativado pela Meta",
  "Envio errado em massa pelo mestre",
  "Dado pessoal exposto",
];
const CAMPOS = ["Sintoma", "Primeira ação", "Quem decide", "Como desfazer", "Quem avisar"];

/** Corpo de cada "## Cenário N: título". */
function secoes(): Map<string, string> {
  const out = new Map<string, string>();
  const partes = texto.split(/^## /m).slice(1);
  for (const p of partes) {
    const m = p.match(/^Cenário \d+: (.+)\n/);
    if (m) out.set(m[1].trim(), p);
  }
  return out;
}

test("há as 5 seções de cenário, uma para cada caso", () => {
  const s = secoes();
  assert.equal(s.size, 5);
  for (const c of CENARIOS) assert.ok(s.has(c), `falta o cenário: ${c}`);
});

test("cada cenário tem os 5 campos", () => {
  const s = secoes();
  for (const c of CENARIOS) {
    const corpo = s.get(c) ?? "";
    for (const campo of CAMPOS) {
      assert.match(corpo, new RegExp(`^\\*\\*${campo}:\\*\\* \\S`, "m"), `${c}: falta ${campo}`);
    }
  }
});

test("a primeira ação de cada cenário cita o freio", () => {
  const s = secoes();
  for (const c of CENARIOS) {
    const acao = (s.get(c) ?? "").match(/^\*\*Primeira ação:\*\*(.+)$/m)?.[1] ?? "";
    assert.match(acao, /`master\.send`|`sends\.all`/, `${c}: primeira ação sem o freio`);
    assert.match(acao, /freio geral por variável|`WHATSAPP_SENDS_DISABLED=1`/, `${c}: sem o freio geral por variável`);
  }
});

test("o sentido das chaves: `desligado: true` para o envio, em master.send e em sends.all", () => {
  const s = secoes();
  for (const c of CENARIOS) {
    const acao = (s.get(c) ?? "").match(/^\*\*Primeira ação:\*\*(.+)$/m)?.[1] ?? "";
    assert.doesNotMatch(acao, /(?<![a-z])ligar `master\.send`/, `${c}: ligar master.send libera o mestre`);
    assert.doesNotMatch(acao, /desligar `sends\.all`/, `${c}: desligar sends.all libera o envio`);
  }
  for (const c of ["Token vazado", "App desativado pela Meta", "Envio errado em massa pelo mestre", "Dado pessoal exposto"]) {
    const acao = (s.get(c) ?? "").match(/^\*\*Primeira ação:\*\*(.+)$/m)?.[1] ?? "";
    assert.match(acao, /`master\.send`( e `sends\.all`)? com `desligado: true`/, `${c}: falta gravar master.send com desligado: true`);
  }
  for (const c of ["Token vazado", "Envio errado em massa pelo mestre"]) {
    const acao = (s.get(c) ?? "").match(/^\*\*Primeira ação:\*\*(.+)$/m)?.[1] ?? "";
    assert.match(acao, /`sends\.all`( e `master\.send`)? com `desligado: true`/, `${c}: falta gravar sends.all com desligado: true`);
  }
  assert.doesNotMatch(texto, /soltar `master\.send`|master\.send` estiver ligada/);
});

test("os freios dizem o valor gravado e nenhuma frase manda ligar sends.all para parar", () => {
  assert.match(texto, /\{ desligado: boolean \}/);
  assert.match(texto, /`master\.send` com `desligado: true` para o envio pelo número mestre/);
  assert.match(texto, /`sends\.all` com `desligado: true` para todo envio/);
  assert.doesNotMatch(texto, /[Ll]igar `sends\.all`|[Ll]igue `sends\.all`|`sends\.all` ligada/);
  assert.doesNotMatch(texto, /[Ll]igar `master\.send`|religa `master\.send`|religar `master\.send`/);
});

test("cenários 2 e 3: aviso por e-mail ao incident_contact em até 2 h, sem condição; Comunicação cita a exceção", () => {
  const s = secoes();
  for (const c of ["Número bloqueado ou com qualidade baixa", "App desativado pela Meta"]) {
    const av = (s.get(c) ?? "").match(/^\*\*Quem avisar:\*\*(.+)$/m)?.[1] ?? "";
    assert.match(av, /e-mail/, `${c}: sem e-mail`);
    assert.match(av, /`incident_contact`/, `${c}: sem incident_contact`);
    assert.match(av, /até 2 h/, `${c}: sem o prazo de 2 h`);
    assert.match(av, /sem condição/, `${c}: sem "sem condição"`);
    assert.doesNotMatch(av, /mais de 30 minutos|só se/, `${c}: ainda condiciona o aviso`);
  }
  const com = texto.slice(texto.indexOf("### Cliente"), texto.indexOf("### ANPD"));
  assert.match(com, /Exceção/);
  assert.match(com, /sem condição/);
});

test("diz que o freio da EvoGo depende de DIRECT_SEND_BRAKE_ENABLED e cita 0.12 e 1B.14", () => {
  assert.match(texto, /sendEvoGoText/);
  assert.match(texto, /só passa pelo freio quando `DIRECT_SEND_BRAKE_ENABLED=1`/);
  assert.doesNotMatch(texto, /[Nn]ão segura o que sai pela EvoGo\. /);
  assert.doesNotMatch(texto, /fecham esse furo|Sem a V3\.1/);
  for (const t of ["0.12", "1B.14", "V3.8"]) assert.ok(texto.includes(t), `falta ${t}`);
  assert.doesNotMatch(texto, /Todo envio do WhatsApp/);
});

test("as duas variáveis dos freios são citadas e a primeira ação de cada cenário manda conferir", () => {
  assert.match(texto, /`SEND_SWITCHES_ENABLED=1`/);
  assert.match(texto, /`DIRECT_SEND_BRAKE_ENABLED=1`/);
  const s = secoes();
  for (const c of CENARIOS) {
    const acao = (s.get(c) ?? "").match(/^\*\*Primeira ação:\*\*(.+)$/m)?.[1] ?? "";
    assert.match(acao, /conferir `(SEND_SWITCHES_ENABLED|DIRECT_SEND_BRAKE_ENABLED)`/, `${c}: não manda conferir a variável`);
    assert.match(acao, /`WHATSAPP_SENDS_DISABLED=1`/, `${c}: sem o freio por variável quando a chave está desligada`);
  }
});

test("linha ausente de master.send não é tratada como parada", () => {
  assert.doesNotMatch(texto, /linha ausente`? *\|/);
  assert.doesNotMatch(texto, /ou sem linha nenhuma|ou linha ausente|\(ou sem linha\)/);
  assert.match(texto, /Grave sempre a linha com `desligado: true`/);
  assert.match(texto, /Não conte com linha ausente/);
});

test("não repete a contradição sobre a 0.12 e cita o freio de hoje do aviso de lead", () => {
  assert.doesNotMatch(texto, /nem a 0\.12/);
  assert.doesNotMatch(texto, /só vale com a V3\.1 no ar/);
  assert.ok(texto.includes("`LEAD_NOTIFY_DISABLED=1`"), "falta o freio de hoje do aviso de lead");
  assert.doesNotMatch(texto, /\bOWNER\b/, "use MASTER_AGENCY, não OWNER");
});

test("cita a reserva EvoGo, o incident_contact, o runbook e as tarefas da lista", () => {
  assert.match(texto, /EvoGo/);
  assert.match(texto, /D16/);
  assert.match(texto, /`incident_contact`/);
  assert.match(texto, /docs\/RUNBOOK\.md/);
  for (const t of ["V3.1", "0.44", "1.22", "V3.11a"]) assert.ok(texto.includes(t), `falta ${t}`);
});

test("o prazo da ANPD fica a conferir (N32), sem prazo em número", () => {
  const i = texto.indexOf("N32");
  assert.ok(i >= 0, "falta a menção a N32");
  assert.match(texto, /a conferir \(N32\)/);
  const anpd = texto.slice(texto.indexOf("### ANPD"), texto.indexOf("## Registro"));
  assert.ok(anpd.includes("N32"));
  assert.doesNotMatch(anpd, /\d+\s*(dias?|horas?|h)\b/i, "a seção da ANPD não pode ter prazo em número");
  assert.doesNotMatch(anpd, /dias? úteis/i);
});

test("sem travessão (U+2014) e sem emoji", () => {
  assert.ok(!texto.includes("\u2014"), "achou U+2014");
  assert.doesNotMatch(texto, /\p{Extended_Pictographic}/u, "achou emoji");
});
