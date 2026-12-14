/**
 * Troca de chave (V3.8-b): recifra todo segredo do banco em v3 com a chave atual e o seu kid.
 * Colunas: SECRET_COLUMNS, SECRET_JSON_PROPS e ROW_BOUND_COLUMNS de services/prisma.secrets (nunca à mão).
 *
 * Uso (dentro do container do backend):
 *   node scripts/rotate-encryption-key.mjs            # só conta (padrão; não grava)
 *   node scripts/rotate-encryption-key.mjs --aplicar  # grava
 *   node scripts/rotate-encryption-key.mjs --verify   # confere que tudo abre com as chaves configuradas
 * Fora do container (dev): node --import tsx scripts/rotate-encryption-key.mjs ...
 *
 * Saída: só contagens por coluna. Código 0 = ok, 1 = configuração ou erro, 2 = há valor que não abre.
 * Valor que não abre nunca é tocado. Texto puro, v1 ou v2 em coluna presa à linha conta como falha.
 * Cada UPDATE só vale se o valor ainda for o lido; o que mudou no meio conta em "corrida": rode de novo.
 *
 * Roteiro do coordenador:
 *   1. pg_dump do banco, guardado fora do VPS.
 *   2. Gerar a chave nova: openssl rand -base64 32 (cópia fora do VPS).
 *   3. A chave atual vira a anterior: APP_ENCRYPTION_KEY_PREVIOUS + APP_ENCRYPTION_KEY_PREVIOUS_ID.
 *   4. A nova vira a atual: APP_ENCRYPTION_KEY + APP_ENCRYPTION_KEY_ID com kid novo.
 *   5. Deploy.
 *   6. --verify (tudo tem que abrir; código 0).
 *   7. Rodar sem opção (contagem) e depois --aplicar.
 *   8. --verify de novo: "pendentes" e "falhas" em zero.
 *   9. Tirar a anterior só depois de 7 dias e de um backup novo feito já com tudo em v3.
 */
import { PrismaClient, Prisma } from "@prisma/client";
import { pathToFileURL } from "node:url";

// Mesma implementação da aplicação: dist/ na imagem; src/ com tsx no dev. Os dois do mesmo lugar.
async function carregar() {
  try {
    return [await import("../dist/utils/crypto.js"), await import("../dist/services/prisma.secrets.js")];
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    return [await import("../src/utils/crypto.ts"), await import("../src/services/prisma.secrets.ts")];
  }
}
const [cripto, segredos] = await carregar();
const { decryptSecret, encryptSecret, isEncrypted, parseKeyRing, secretHeader, SecretKeyError } = cripto;

export const LOTE = 100;

/** Lê o chaveiro do ambiente. Sem chave atual ou sem kid → lança com mensagem curta. */
export function chaveiro(env) {
  if (!(env.APP_ENCRYPTION_KEY ?? "").trim()) throw new SecretKeyError("APP_ENCRYPTION_KEY não definida");
  if (!(env.APP_ENCRYPTION_KEY_ID ?? "").trim()) throw new SecretKeyError("APP_ENCRYPTION_KEY_ID não definida: a troca grava v3 e precisa do kid da chave atual");
  return parseKeyRing(env);
}

/** Abre o valor para o rótulo esperado. Rótulo diferente, formato ruim ou chave errada → lança. */
function abrir(valor, rotulo, ring, presaALinha) {
  const h = secretHeader(valor);
  if (presaALinha && h.version !== 3) throw new SecretKeyError("coluna presa à linha só aceita v3");
  if (h.label !== null && h.label !== rotulo) throw new SecretKeyError("rótulo de outra coluna ou linha");
  return decryptSecret(valor, ring, rotulo);
}

/**
 * Decide o que fazer com um valor. Devolve { acao: "vazio" | "jaAtual" | "recifrar" | "falha", novo? }.
 * `abrirAtual`: decifra também o que já está na chave atual (--verify).
 */
export function avaliar(valor, rotulo, ring, { presaALinha = false, abrirAtual = false } = {}) {
  if (typeof valor !== "string" || valor === "") return { acao: "vazio" };
  const kid = ring.current.kid;
  let plano;
  try {
    if (!isEncrypted(valor)) {
      if (presaALinha) return { acao: "falha" };
      plano = valor;
    } else {
      const h = secretHeader(valor);
      if (h.version === 3 && h.kid === kid && h.label === rotulo) {
        if (abrirAtual) abrir(valor, rotulo, ring, presaALinha);
        return { acao: "jaAtual" };
      }
      plano = abrir(valor, rotulo, ring, presaALinha);
    }
    const novo = encryptSecret(plano, ring, rotulo);
    // Texto que já parece cifrado volta igual do encryptSecret: nunca gravar sem cifrar.
    if (!novo.startsWith(`enc:v3:${kid}:`) || decryptSecret(novo, ring, rotulo) !== plano) return { acao: "falha" };
    return { acao: "recifrar", novo };
  } catch {
    return { acao: "falha" };
  }
}

const q = (nome) => `"${String(nome).replace(/"/g, '""')}"`;

/** Tabela, chave primária e colunas de cada segredo, pelo DMMF do cliente gerado. */
export function alvos(dmmf = Prisma.dmmf) {
  const modelos = new Map(dmmf.datamodel.models.map((m) => [m.name, m]));
  const campo = (m, nome) => {
    const f = m.fields.find((x) => x.name === nome && x.kind === "scalar");
    if (!f) throw new Error(`Campo ${m.name}.${nome} não existe no cliente gerado`);
    return f.dbName ?? f.name;
  };
  const alvo = (modelo, col) => {
    const m = modelos.get(modelo);
    if (!m) throw new Error(`Modelo ${modelo} não existe no cliente gerado`);
    const pk = m.primaryKey?.fields ?? m.fields.filter((f) => f.isId).map((f) => f.name);
    if (!pk.length) throw new Error(`Modelo ${modelo} sem chave primária`);
    return { modelo, tabela: m.dbName ?? m.name, pk: pk.map((p) => campo(m, p)), campo: col, coluna: campo(m, col) };
  };
  const out = [];
  for (const [modelo, cols] of Object.entries(segredos.SECRET_COLUMNS)) {
    for (const c of cols) out.push({ ...alvo(modelo, c), tipo: "texto" });
  }
  for (const [modelo, cols] of Object.entries(segredos.ROW_BOUND_COLUMNS)) {
    for (const c of cols) {
      const a = alvo(modelo, c);
      if (a.pk.length !== 1 || !modelos.get(modelo).fields.some((f) => f.name === "id" && f.isId)) {
        throw new Error(`${modelo}.${c} é presa à linha e o modelo não tem id simples`);
      }
      out.push({ ...a, tipo: "linha" });
    }
  }
  for (const [modelo, cols] of Object.entries(segredos.SECRET_JSON_PROPS)) {
    for (const [c, props] of Object.entries(cols)) out.push({ ...alvo(modelo, c), tipo: "json", props });
  }
  return out;
}

/** Lê o alvo em lotes pela chave primária e chama `porLinha` em cada linha. */
async function percorrer(db, a, porLinha) {
  const pk = a.pk.map(q).join(", ");
  const filtro = a.tipo === "json" ? `${q(a.coluna)} IS NOT NULL` : `${q(a.coluna)} IS NOT NULL AND ${q(a.coluna)} <> ''`;
  let cursor = null;
  for (;;) {
    const depois = cursor ? ` AND (${pk}) > (${cursor.map((_, i) => `$${i + 1}`).join(", ")})` : "";
    const sql = `SELECT ${a.pk.map((p, i) => `${q(p)} AS "k${i}"`).join(", ")}, ${q(a.coluna)} AS "v" FROM ${q(a.tabela)} WHERE ${filtro}${depois} ORDER BY ${pk} LIMIT ${LOTE}`;
    const linhas = await db.$queryRawUnsafe(sql, ...(cursor ?? []));
    for (const l of linhas) await porLinha(a.pk.map((_, i) => l[`k${i}`]), l.v);
    if (linhas.length < LOTE) return;
    const ult = linhas[linhas.length - 1];
    cursor = a.pk.map((_, i) => ult[`k${i}`]);
  }
}

/** UPDATE só se o valor ainda for o lido. Devolve true se gravou. */
async function gravar(db, a, chave, antigo, novo) {
  const json = a.tipo === "json";
  const cast = json ? "::jsonb" : "";
  const onde = a.pk.map((p, i) => `${q(p)} = $${i + 3}`).join(" AND ");
  const sql = `UPDATE ${q(a.tabela)} SET ${q(a.coluna)} = $1${cast} WHERE ${onde} AND ${q(a.coluna)} = $2${cast}`;
  const n = await db.$executeRawUnsafe(sql, json ? JSON.stringify(novo) : novo, json ? JSON.stringify(antigo) : antigo, ...chave);
  return n === 1;
}

const zerado = (modo) =>
  modo === "verify" ? { jaAtuais: 0, pendentes: 0, falhas: 0 } : { [modo === "aplicar" ? "recifrados" : "aRecifrar"]: 0, jaAtuais: 0, falhas: 0, corrida: 0 };

/** Roda a troca. modo: "contar" | "aplicar" | "verify". Devolve só contagens por coluna. */
export async function rotacionar(db, ring, modo = "contar") {
  const colunas = {};
  const conta = (nome, acao) => {
    const c = (colunas[nome] ??= zerado(modo));
    if (acao === "jaAtual") c.jaAtuais++;
    else if (acao === "falha") c.falhas++;
    else if (acao === "recifrar") c[modo === "verify" ? "pendentes" : modo === "aplicar" ? "recifrados" : "aRecifrar"]++;
    else if (acao === "corrida") c.corrida++;
  };
  const opts = { abrirAtual: modo === "verify" };

  for (const a of alvos()) {
    if (a.tipo === "json") {
      for (const p of a.props) colunas[`${a.tabela}.${a.coluna}.${p}`] ??= zerado(modo);
      await percorrer(db, a, async (chave, v) => {
        if (!v || typeof v !== "object" || Array.isArray(v)) return;
        const novo = { ...v };
        const mudou = [];
        for (const p of a.props) {
          const r = avaliar(v[p], `${a.modelo}.${a.campo}.${p}`, ring, opts);
          if (r.acao === "vazio") continue;
          if (r.acao === "recifrar") {
            novo[p] = r.novo;
            mudou.push(p);
          } else conta(`${a.tabela}.${a.coluna}.${p}`, r.acao);
        }
        if (!mudou.length) return;
        const ok = modo === "aplicar" ? await gravar(db, a, chave, v, novo) : true;
        for (const p of mudou) conta(`${a.tabela}.${a.coluna}.${p}`, ok ? "recifrar" : "corrida");
      });
      continue;
    }
    const nome = `${a.tabela}.${a.coluna}`;
    colunas[nome] ??= zerado(modo);
    await percorrer(db, a, async (chave, v) => {
      const rotulo = a.tipo === "linha" ? `${a.modelo}.${a.campo}#${chave[0]}` : `${a.modelo}.${a.campo}`;
      const r = avaliar(v, rotulo, ring, { ...opts, presaALinha: a.tipo === "linha" });
      if (r.acao === "vazio") return;
      if (r.acao !== "recifrar" || modo !== "aplicar") return conta(nome, r.acao);
      conta(nome, (await gravar(db, a, chave, v, r.novo)) ? "recifrar" : "corrida");
    });
  }

  const total = zerado(modo);
  for (const c of Object.values(colunas)) for (const k of Object.keys(total)) total[k] += c[k];
  return { modo, kidAtual: ring.current.kid, colunas, total };
}

async function main() {
  const args = process.argv.slice(2);
  const conhecidas = new Set(["--aplicar", "--verify"]);
  const outra = args.find((x) => !conhecidas.has(x));
  if (outra || (args.includes("--aplicar") && args.includes("--verify"))) {
    console.error("Uso: rotate-encryption-key.mjs [--aplicar | --verify]");
    return 1;
  }
  const modo = args.includes("--aplicar") ? "aplicar" : args.includes("--verify") ? "verify" : "contar";
  let ring;
  try {
    ring = chaveiro(process.env);
  } catch (err) {
    console.error(err instanceof SecretKeyError ? err.message : "Chaves em formato inválido");
    return 1;
  }
  const db = new PrismaClient();
  try {
    const r = await rotacionar(db, ring, modo);
    console.log(JSON.stringify(r, null, 2));
    if (modo === "contar") console.log("Só contagem: nada foi gravado. Para gravar, rode com --aplicar.");
    if (r.total.corrida) console.log("Algumas linhas mudaram durante a execução: rode de novo.");
    if (r.total.falhas) console.error("Há valores que não abrem com as chaves configuradas: nada foi mexido neles.");
    return r.total.falhas ? 2 : 0;
  } catch (err) {
    // Mensagem do banco pode trazer o valor: só o código do erro.
    console.error(`Falhou: ${err instanceof SecretKeyError ? err.message : (err?.code ?? err?.name ?? "erro")}`);
    return 1;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
