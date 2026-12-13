// Lógica do plano-tarefas.sh. Sem pacote externo; mesma entrada dá a mesma saída.
import fs from "node:fs";

const ID_OK = /^[A-Z0-9][A-Za-z0-9.-]*(\/[a-i])?$/;
// Dependência (prod) só nesta lista curta: tarefa -> dependência.
const PROD_OK = [
  [/^0\.12(\/[a-i])?$/, "0.20-min"],
  [/^IG\.10(\/[a-i])?$/, "IG.10a"],
];
const TETO_DIAS = 2;
// Tarefa sem agente de IA (L376 c: a 1.22 é humana) fica fora do teto.
const SEM_AGENTE = new Set(["", "-", "coordenador", "usuario"]);

function uso(msg) {
  console.error(`plano-tarefas: ${msg}`);
  console.error("uso: plano-tarefas.sh --csv F [--prontas id,id | --estado F] [--estimativas F] [--serie-por-pista]");
  process.exit(2);
}

const args = process.argv.slice(2);
const opt = { serie: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--serie-por-pista") { opt.serie = true; continue; }
  if (!["--csv", "--prontas", "--estado", "--estimativas"].includes(a)) uso(`argumento desconhecido: ${a}`);
  if (i + 1 >= args.length) uso(`falta valor em ${a}`);
  opt[a.slice(2)] = args[++i];
}
if (!opt.csv) uso("falta --csv");
if (opt.prontas !== undefined && opt.estado !== undefined) uso("--prontas e --estado juntos");
for (const f of [opt.csv, opt.estado, opt.estimativas]) {
  if (f && !fs.existsSync(f)) uso(`arquivo não encontrado: ${f}`);
}

// CSV com aspas duplas (campo com vírgula, como "0,5 a 0,75").
function parseCsv(txt) {
  const linhas = [];
  let campo = "", lin = [], aspas = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (aspas) {
      if (c === '"' && txt[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === ",") { lin.push(campo); campo = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && txt[i + 1] === "\n") i++;
      lin.push(campo); campo = "";
      if (lin.some((x) => x !== "")) linhas.push(lin);
      lin = [];
    } else campo += c;
  }
  lin.push(campo);
  if (lin.some((x) => x !== "")) linhas.push(lin);
  return linhas;
}

const fmt = (x) => String(Math.round(x * 1000) / 1000).replace(".", ",");

// "1", "0,5", "0,5 a 0,75" (usa o teto). null se vazio, NaN se inválido.
function parseEst(s) {
  s = (s ?? "").trim();
  if (!s) return null;
  const partes = s.split(/\s+a\s+/).map((p) => Number(p.trim().replace(",", ".")));
  if (partes.some((p) => !Number.isFinite(p) || p < 0)) return NaN;
  return Math.max(...partes);
}

const erros = [];
const [cab, ...corpo] = parseCsv(fs.readFileSync(opt.csv, "utf8"));
if (!cab) uso("CSV vazio");
const col = Object.fromEntries(cab.map((c, i) => [c.trim(), i]));
for (const c of ["id", "pista", "depende_de"]) if (!(c in col)) uso(`falta a coluna ${c}`);
const get = (r, c) => (c in col ? (r[col[c]] ?? "").trim() : "");

const tarefas = [];
const visto = new Set();
for (const r of corpo) {
  const id = get(r, "id");
  if (visto.has(id)) { erros.push(`id duplicado: ${id}`); continue; }
  visto.add(id);
  if (!ID_OK.test(id) || id.includes("--")) erros.push(`id inválido: ${id}`);
  const deps = get(r, "depende_de").split(";").map((d) => d.trim()).filter(Boolean);
  tarefas.push({ id, pista: get(r, "pista"), humana: SEM_AGENTE.has(get(r, "agente")), deps, est: parseEst(get(r, "estimativa")) });
}

// Estimativas do arquivo (id,valor por linha; # comenta) valem mais que a coluna.
const porId = new Map(tarefas.map((t) => [t.id, t]));
if (opt.estimativas) {
  for (const l of fs.readFileSync(opt.estimativas, "utf8").split("\n")) {
    const m = l.trim();
    if (!m || m.startsWith("#")) continue;
    const k = m.indexOf(",");
    const id = k < 0 ? m : m.slice(0, k).trim();
    const t = porId.get(id);
    if (!t) { erros.push(`${id}: estimativa para tarefa que não existe`); continue; }
    t.est = parseEst(k < 0 ? "" : m.slice(k + 1).replace(/^"|"$/g, ""));
  }
}
for (const t of tarefas) {
  if (Number.isNaN(t.est)) { erros.push(`${t.id}: estimativa inválida`); t.est = null; }
  else if (t.est !== null && t.est > TETO_DIAS && !t.humana) {
    erros.push(`${t.id}: estimativa ${fmt(t.est)} dias acima de ${TETO_DIAS} sem divisão`);
  }
}

// Dependências: X ou X(prod).
const dep = new Map(); // id -> [{ de, prod }]
for (const t of tarefas) {
  const lista = [];
  for (const d of t.deps) {
    const m = /^(.+)\(prod\)$/.exec(d);
    const de = m ? m[1] : d;
    if (m && !PROD_OK.some(([re, x]) => re.test(t.id) && x === de)) {
      erros.push(`${t.id}: dependência com (prod) não permitida: ${d}`);
    }
    if (!porId.has(de)) { erros.push(`${t.id}: dependência inexistente: ${de}`); continue; }
    lista.push({ de, prod: !!m });
  }
  dep.set(t.id, lista);
}

// Ciclo: primeira volta achada, na ordem do CSV.
function acharCiclo() {
  const cor = new Map();
  const pilha = [];
  const visita = (n) => {
    cor.set(n, 1); pilha.push(n);
    for (const { de } of dep.get(n)) {
      if (cor.get(de) === 1) return [...pilha.slice(pilha.indexOf(de)), de];
      if (!cor.has(de)) { const c = visita(de); if (c) return c; }
    }
    pilha.pop(); cor.set(n, 2);
    return null;
  };
  for (const t of tarefas) if (!cor.has(t.id)) { const c = visita(t.id); if (c) return c; }
  return null;
}
const ciclo = acharCiclo();
// O caminho segue a ordem de execução (quem espera vem depois).
if (ciclo) erros.push(`ciclo: ${ciclo.reverse().join(" -> ")}`);

// Ordem em série: cada tarefa depende da anterior da mesma pista, na ordem topológica
// estável (empate pela ordem do CSV). Só roda sem ciclo, então não cria volta nova.
if (opt.serie && !ciclo) {
  const falta = new Map(tarefas.map((t) => [t.id, new Set(dep.get(t.id).map((d) => d.de)).size]));
  const filhos = new Map(tarefas.map((t) => [t.id, []]));
  for (const t of tarefas) for (const de of new Set(dep.get(t.id).map((d) => d.de))) filhos.get(de).push(t.id);
  const idx = new Map(tarefas.map((t, i) => [t.id, i]));
  const prontos = tarefas.filter((t) => falta.get(t.id) === 0).map((t) => t.id);
  const ultima = new Map();
  while (prontos.length) {
    prontos.sort((x, y) => idx.get(x) - idx.get(y));
    const n = prontos.shift();
    const t = porId.get(n);
    const ant = ultima.get(t.pista);
    if (ant && !dep.get(n).some((d) => d.de === ant)) dep.get(n).push({ de: ant, prod: false });
    ultima.set(t.pista, n);
    for (const f of filhos.get(n)) {
      falta.set(f, falta.get(f) - 1);
      if (falta.get(f) === 0) prontos.push(f);
    }
  }
}

if (erros.length) {
  console.error(erros.join("\n"));
  process.exit(1);
}

// Prontas: lista de --prontas, ou NO-MAIN/PRONTA-CI/PRONTA-PROD do ESTADO.md.
const prontas = new Set();
const prod = new Set();
if (opt.estado) {
  let ic = -1, ie = -1;
  for (const l of fs.readFileSync(opt.estado, "utf8").split("\n")) {
    if (!l.trim().startsWith("|")) { ic = ie = -1; continue; }
    const c = l.trim().replace(/^\||\|$/g, "").split("|").map((x) => x.trim());
    if (c.includes("id") && c.includes("estado")) { ic = c.indexOf("id"); ie = c.indexOf("estado"); continue; }
    if (ic < 0 || /^-+$/.test(c[0])) continue;
    const e = (c[ie] ?? "").split(/[ \t,;(]+/)[0];
    if (["NO-MAIN", "PRONTA-CI", "PRONTA-PROD"].includes(e)) {
      prontas.add(c[ic]);
      if (e === "PRONTA-PROD") prod.add(c[ic]);
    }
  }
} else if (opt.prontas) {
  for (const p of opt.prontas.split(",").map((x) => x.trim()).filter(Boolean)) { prontas.add(p); prod.add(p); }
}
const ok = ({ de, prod: p }) => (p ? prod : prontas).has(de);

// Níveis.
const nivel = new Map();
const niv = (n) => {
  if (!nivel.has(n)) nivel.set(n, 1 + Math.max(-1, ...dep.get(n).map((d) => niv(d.de))));
  return nivel.get(n);
};
tarefas.forEach((t) => niv(t.id));

// Caminho crítico entre as não prontas: maior soma, empate pela ordem do CSV.
const abertas = tarefas.filter((t) => !prontas.has(t.id));
const peso = (t) => t.est ?? 1;
const melhor = new Map(); // id -> { soma, ant }
const calc = (t) => {
  if (melhor.has(t.id)) return melhor.get(t.id);
  let ant = null, base = 0;
  for (const d of dep.get(t.id)) {
    if (prontas.has(d.de)) continue;
    const m = calc(porId.get(d.de));
    if (m.soma > base) { base = m.soma; ant = d.de; }
  }
  const r = { soma: base + peso(t), ant };
  melhor.set(t.id, r);
  return r;
};
let fim = null;
for (const t of abertas) {
  const m = calc(t);
  if (!fim || m.soma > melhor.get(fim).soma) fim = t.id;
}
const semEst = abertas.filter((t) => t.est === null).length;

const saida = ["SEM CICLO"];
const pronta = tarefas.filter((t) => !prontas.has(t.id) && dep.get(t.id).every(ok)).map((t) => t.id);
saida.push(`PRONTA-PARA-ABRIR (com prontos = ${[...prontas].sort().join(", ") || "nenhum"}): ${pronta.join(", ") || "nenhuma"}`);
if (fim) {
  const cadeia = [];
  for (let n = fim; n; n = melhor.get(n).ant) cadeia.unshift(n);
  const s = melhor.get(fim).soma;
  saida.push(`CAMINHO CRITICO (soma ${fmt(s)} ${s === 1 ? "dia" : "dias"}; ${semEst} sem estimativa${semEst ? ", contadas como 1" : ""}): ${cadeia.join(" -> ")}`);
} else saida.push("CAMINHO CRITICO: nenhuma tarefa aberta");
const ordem = tarefas.map((t, i) => [t, i]).sort((a, b) => niv(a[0].id) - niv(b[0].id) || a[1] - b[1]);
for (const [t] of ordem) {
  saida.push(`nivel ${niv(t.id)}: ${t.id}  <- ${dep.get(t.id).map((d) => d.de + (d.prod ? "(prod)" : "")).join(";") || "-"}`);
}
console.log(saida.join("\n"));
