/**
 * HUB.20 com banco: registro, casamento com o retro, confirmação semanal, isolamento entre clientes e organizações,
 * CHECKs, desligamento (LGPD) e a volta do SQL_MANUAL.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/hub/baseline/episodeLedger.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertTestDatabase } from "../../../test/dbGuard.js";
import { novaFabrica } from "../../../test/factory.js";
import { normalizarEpisodio, type EpisodeInput } from "./episodeLedger.js";
import * as livro from "./episodeLedger.store.js";
import { eraseHubEpisodesClient } from "./episodeLedger.erase.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../../services/db.js")).prisma;
}

const fabricas: Array<ReturnType<typeof novaFabrica>> = [];
const clientes: string[] = [];
const orgs: string[] = [];

after(async () => {
  if (!enabled) return;
  const p = await db();
  await p.hubEpisodeLedger.deleteMany({ where: { clientId: { in: clientes } } });
  await p.hubEpisodeWeekly.deleteMany({ where: { organizationId: { in: orgs } } });
  for (const f of fabricas) await f.limpar();
  await p.$disconnect();
});

/** Org com dois clientes (A e B) e outra org com um (C). */
async function cenario() {
  const f = novaFabrica();
  fabricas.push(f);
  const org = await f.organizacao();
  const outra = await f.organizacao();
  const [ca, cb, cc] = [await f.cliente(org), await f.cliente(org), await f.cliente(outra)];
  clientes.push(ca.id, cb.id, cc.id);
  orgs.push(org.id, outra.id);
  return {
    p: await db(),
    a: { organizationId: org.id, clientId: ca.id },
    b: { organizationId: org.id, clientId: cb.id },
    c: { organizationId: outra.id, clientId: cc.id },
  };
}

const AGORA = new Date("2026-12-29T15:00:00.000Z"); // terça, 12:00 em São Paulo
const h = (iso: string) => new Date(iso);

function entrada(extra: object = {}): EpisodeInput {
  const v = normalizarEpisodio({ categoria: "SALDO_PAGAMENTO", comoDescobri: "GERENCIADOR", corrigido: false, ...extra }, AGORA);
  if (!v.ok) assert.fail(v.code);
  return v.valor;
}

type Escopo = livro.EpisodeScope;
const registrar = async (s: Escopo, extra: object = {}, userId = "gestor-1") => {
  const r = await livro.registrarEpisodio(await db(), s, userId, entrada(extra));
  if (!r.ok) assert.fail(r.code);
  return r;
};

async function retro(s: Escopo, category: string, startedAt: string, endedAt: string | null, extra: object = {}) {
  return (await db()).hubEpisodeLedger.create({
    data: {
      ...s, category, source: "RETRO", confidence: "ALTA", startedAt: h(startedAt), startedAtPrecision: "HORA",
      endedAt: endedAt ? h(endedAt) : null, phase: "H0", ...extra,
    },
  });
}

test("registro: grava o relato do gestor com fonte, confiança e fase fixas, sem gravidade nem reais", { skip }, async () => {
  const { p, a } = await cenario();
  const { episode: e, repetido } = await registrar(a, { quando: "HOJE", hora: "09:00", faixaValor: "DE_50_A_200", tempoMs: 21_000, adAccountId: "act_1", corrigido: true });
  assert.equal(repetido, false);
  const lido = await p.hubEpisodeLedger.findUniqueOrThrow({ where: { id: e.id } });
  assert.equal(lido.organizationId, a.organizationId);
  assert.equal(lido.clientId, a.clientId);
  assert.deepEqual(
    [lido.source, lido.confidence, lido.phase, lido.reportedBy, lido.category, lido.formCategory, lido.severity, lido.b1NetCents, lido.matchGroupId, lido.atypical],
    ["GESTOR", "MEDIA", "H0", "gestor-1", "SALDO", "SALDO_PAGAMENTO", null, null, null, false],
  );
  assert.equal(lido.startedAt?.toISOString(), "2026-12-29T12:00:00.000Z");
  assert.equal(lido.endedAt?.toISOString(), AGORA.toISOString());
  assert.equal(lido.moneyBandByManager, "DE_50_A_200");
  assert.equal(lido.formMs, 21_000);
  assert.deepEqual(lido.evidence, { quando: "HOJE" });
});

test("mesma chave de envio não duplica, nem em paralelo; outro cliente com a mesma chave é recusado", { skip }, async () => {
  const { p, a, b } = await cenario();
  const chaveEnvio = "envio-0001";
  const juntos = await Promise.all([1, 2, 3].map(() => registrar(a, { chaveEnvio })));
  assert.equal(new Set(juntos.map((r) => r.episode.id)).size, 1);
  assert.equal(juntos.filter((r) => !r.repetido).length, 1);
  assert.deepEqual(await livro.registrarEpisodio(p, b, "gestor-1", entrada({ chaveEnvio })), { ok: false, code: "CHAVE_REPETIDA" });
  await registrar(a, { chaveEnvio }, "gestor-2"); // outra pessoa: outro envio
  await registrar(a);
  await registrar(a); // sem chave, cada toque é um registro
  assert.equal((await livro.listarEpisodios(p, a)).length, 4);
});

test("isolamento: par cliente e organização trocado não grava; leitura de um não vê o outro; escopo vazio é recusado", { skip }, async () => {
  const { p, a, b, c } = await cenario();
  await registrar(a);
  await registrar(c);
  for (const s of [{ organizationId: c.organizationId, clientId: a.clientId }, { organizationId: a.organizationId, clientId: c.clientId }]) {
    assert.deepEqual(await livro.registrarEpisodio(p, s, "x", entrada()), { ok: false, code: "CLIENTE" });
    assert.deepEqual(await livro.listarEpisodios(p, s), []);
  }
  assert.deepEqual(await livro.listarEpisodios(p, b), []);
  for (const s of [a, c]) assert.deepEqual((await livro.listarEpisodios(p, s)).map((e) => e.clientId), [s.clientId]);
  await assert.rejects(livro.listarEpisodios(p, { organizationId: a.organizationId, clientId: undefined as unknown as string }), /escopo/);
  // no banco também: a FK composta recusa o par trocado
  await assert.rejects(
    retro({ organizationId: c.organizationId, clientId: a.clientId }, "SALDO", "2026-12-29T10:00:00Z", null),
    (e) => (e as { code?: string }).code === "P2003",
  );
});

test("cliente cancelado não recebe episódio", { skip }, async () => {
  const { p, a } = await cenario();
  await p.client.update({ where: { id: a.clientId }, data: { status: "CANCELADO" } });
  assert.deepEqual(await livro.registrarEpisodio(p, a, "gestor-1", entrada()), { ok: false, code: "CANCELADO" });
  assert.deepEqual(await livro.listarEpisodios(p, a), []);
});

test("casamento com o retro: o começo da plataforma vence a memória e as duas linhas ficam no mesmo grupo", { skip }, async () => {
  const { p, a } = await cenario();
  const r = await retro(a, "CARTAO", "2026-12-28T22:40:00Z", "2026-12-29T11:00:00Z");
  const { episode: e } = await registrar(a, { quando: "HOJE" });
  assert.equal(e.startedAt?.toISOString(), "2026-12-28T22:40:00.000Z");
  assert.equal(e.startedAtPrecision, "HORA");
  assert.equal(e.matchGroupId, r.id);
  assert.equal((await p.hubEpisodeLedger.findUniqueOrThrow({ where: { id: r.id } })).matchGroupId, r.id);
  assert.deepEqual(e.evidence, { quando: "HOJE", casamento: { retroId: r.id, comecoInformado: "2026-12-29T03:00:00.000Z", precisaoInformada: "DIA" } });
  // chamar de novo (HUB.21) não muda nada
  assert.deepEqual(await p.$transaction((tx) => livro.casarComRetro(tx, a, e.id)), e);
  // um segundo relato do mesmo episódio entra no mesmo grupo
  assert.equal((await registrar(a, { quando: "HOJE" }, "gestor-2")).episode.matchGroupId, r.id);
});

test("casamento: retro gravado depois casa pela chamada; outra conta, classe, cliente ou janela não casam", { skip }, async () => {
  const { p, a, b } = await cenario();
  const { episode: e } = await registrar(a, { quando: "HOJE", hora: "09:00", adAccountId: "act_1" });
  assert.equal(e.matchGroupId, null);
  await retro(a, "SALDO", "2026-12-29T11:00:00Z", null, { adAccountId: "act_2" });
  await retro(a, "ORCAMENTO", "2026-12-29T11:00:00Z", null);
  await retro(b, "SALDO", "2026-12-29T11:00:00Z", null);
  await retro(a, "SALDO", "2026-12-25T11:00:00Z", "2026-12-25T12:00:00Z"); // antes da janela
  await retro(a, "SALDO", "2027-01-02T11:00:00Z", null); // depois
  const casar = () => p.$transaction((tx) => livro.casarComRetro(tx, a, e.id));
  assert.equal((await casar())?.matchGroupId, null);
  const certo = await retro(a, "TETO", "2026-12-29T11:30:00Z", null, { adAccountId: "act_1" });
  const casado = await casar();
  assert.equal(casado?.matchGroupId, certo.id);
  assert.equal(casado?.startedAt?.toISOString(), "2026-12-29T11:30:00.000Z");
});

test("casamento: dois candidatos ficam para revisão; o que começou depois da correção é outro episódio", { skip }, async () => {
  const { a } = await cenario();
  const um = await retro(a, "SALDO", "2026-12-29T08:00:00Z", "2026-12-29T09:00:00Z");
  const dois = await retro(a, "CARTAO", "2026-12-29T10:00:00Z", null);
  const { episode: e } = await registrar(a, { quando: "HOJE" });
  assert.equal(e.matchGroupId, null);
  assert.equal(e.startedAtPrecision, "DIA");
  assert.deepEqual((e.evidence as { casamento: unknown }).casamento, { ambiguo: [um.id, dois.id] });
  const corrigido = await registrar(a, { quando: "HOJE", corrigido: true, corrigidoEm: "2026-12-29T09:30:00Z" });
  assert.equal(corrigido.episode.matchGroupId, um.id);
});

test("confirmação semanal: uma linha por usuário e semana; NADA pode virar REGISTREI, o contrário não", { skip }, async () => {
  const { p, a, c } = await cenario();
  const eu = { organizationId: a.organizationId, userId: "gestor-1" };
  assert.deepEqual(await livro.lerSemana(p, eu, AGORA), { weekStart: h("2026-12-28T00:00:00.000Z"), answer: null, at: null });
  const primeira = await livro.confirmarSemana(p, eu, "NADA", AGORA);
  assert.deepEqual(primeira, { weekStart: h("2026-12-28T00:00:00.000Z"), answer: "NADA", at: AGORA });
  const depois = new Date(AGORA.getTime() + 3_600_000);
  assert.deepEqual(await livro.confirmarSemana(p, eu, "NADA", depois), primeira, "repetir não muda a hora");
  assert.deepEqual((await livro.confirmarSemana(p, eu, "REGISTREI", depois)).at, depois);
  assert.equal((await livro.confirmarSemana(p, eu, "NADA", depois)).answer, "REGISTREI");
  await Promise.all(["NADA", "REGISTREI", "NADA"].map((r) => livro.confirmarSemana(p, { ...eu, userId: "gestor-2" }, r as "NADA", AGORA)));
  assert.equal((await livro.lerSemana(p, { ...eu, userId: "gestor-2" }, AGORA)).answer, "REGISTREI");

  const semanaQueVem = new Date("2027-01-05T15:00:00.000Z");
  assert.equal((await livro.lerSemana(p, eu, semanaQueVem)).answer, null);
  await livro.confirmarSemana(p, eu, "NADA", semanaQueVem);
  // outra organização, mesmo id de usuário: não se mistura
  const fora = { organizationId: c.organizationId, userId: "gestor-1" };
  assert.equal((await livro.lerSemana(p, fora, AGORA)).answer, null);
  await livro.confirmarSemana(p, fora, "NADA", AGORA);
  assert.equal(await p.hubEpisodeWeekly.count({ where: { organizationId: a.organizationId, userId: "gestor-1" } }), 2);
  await assert.rejects(livro.lerSemana(p, { organizationId: "", userId: "x" }, AGORA), /escopo/);
});

test("CHECKs: opção, categoria, fonte, precisão sem data, valor negativo, resposta e semana que não é segunda", { skip }, async () => {
  const { p, a } = await cenario();
  const linha = { ...a, category: "OUTRO", source: "GESTOR", confidence: "MEDIA", startedAtPrecision: "DESCONHECIDO", phase: "H0" };
  const ruim = (extra: object, nome: RegExp) => assert.rejects(p.hubEpisodeLedger.create({ data: { ...linha, ...extra } }), nome);
  await ruim({ formCategory: "SALDO" }, /hub_episode_ledger_form_category_chk/);
  await ruim({ category: "CONTA" }, /hub_episode_ledger_category_chk/);
  await ruim({ severity: "ALTA" }, /hub_episode_ledger_severity_chk/);
  await ruim({ source: "OUTRA" }, /hub_episode_ledger_source_chk/);
  await ruim({ confidence: "X" }, /hub_episode_ledger_confidence_chk/);
  await ruim({ startedAtPrecision: "HORA" }, /hub_episode_ledger_precision_chk/);
  await ruim({ startedAt: AGORA }, /hub_episode_ledger_precision_chk/);
  await ruim({ discoveredVia: "X" }, /hub_episode_ledger_via_chk/);
  await ruim({ moneyBandByManager: "X" }, /hub_episode_ledger_money_band_chk/);
  await ruim({ phase: "H4" }, /hub_episode_ledger_phase_chk/);
  await ruim({ b1NetCents: -1n }, /hub_episode_ledger_valores_chk/);
  await ruim({ formMs: -1 }, /hub_episode_ledger_valores_chk/);
  const semana = { organizationId: a.organizationId, userId: "u", weekStart: h("2026-12-28T00:00:00Z"), answer: "NADA" };
  await assert.rejects(p.hubEpisodeWeekly.create({ data: { ...semana, answer: "SIM" } }), /hub_episode_weekly_answer_chk/);
  await assert.rejects(p.hubEpisodeWeekly.create({ data: { ...semana, weekStart: h("2026-12-29T00:00:00Z") } }), /hub_episode_weekly_segunda_chk/);
});

test("desligamento: apaga o livro do cliente e mantém os vizinhos", { skip }, async () => {
  const { p, a, b } = await cenario();
  await registrar(a);
  await registrar(a);
  await registrar(b);
  assert.equal(await p.$transaction((tx) => eraseHubEpisodesClient(tx, a.clientId)), 2);
  assert.deepEqual(await livro.listarEpisodios(p, a), []);
  assert.equal((await livro.listarEpisodios(p, b)).length, 1);
});

// ---------------------------------------------------------------- volta

const PASTA = "20261229120000_hub_20_episodios";
const MIGRACAO = fileURLToPath(new URL(`../../../../prisma/migrations/${PASTA}/migration.sql`, import.meta.url));
const MANUAL = fileURLToPath(new URL("../../../../../docs/SQL_MANUAL.md", import.meta.url));

/** Comandos de um script sem comentários; o bloco DO $$ ... $$ conta como um comando só. */
function comandos(sql: string): string[] {
  const out: string[] = [];
  let atual = "";
  let dentro = false;
  for (const parte of sql.replace(/--.*$/gm, "").split(/(\$\$|;)/)) {
    if (parte === "$$") dentro = !dentro;
    if (parte === ";" && !dentro) {
      if (atual.trim()) out.push(atual.trim());
      atual = "";
    } else atual += parte;
  }
  if (atual.trim()) out.push(atual.trim());
  return out;
}

test("volta do SQL_MANUAL, num schema descartável: recusa com dado, desfaz vazia e a migração reaplica", { skip }, async () => {
  const texto = readFileSync(MANUAL, "utf8");
  const ini = texto.indexOf("## HUB.20:");
  assert.ok(ini >= 0, "SQL_MANUAL.md sem a seção HUB.20");
  const bloco = /```sql\n([\s\S]*?)```/.exec(texto.slice(ini))?.[1];
  assert.ok(bloco, "seção HUB.20 sem o bloco de volta");
  // BEGIN e COMMIT ficam de fora: o teste inteiro é uma transação que termina em ROLLBACK.
  const volta = comandos(bloco).filter((c) => !/^(BEGIN|COMMIT)$/i.test(c));
  const migracao = comandos(readFileSync(MIGRACAO, "utf8"));
  const schema = `hub20_volta_${randomBytes(4).toString("hex")}`;
  const FIM = new Error("rollback de propósito");
  const p = await db();

  await assert.rejects(
    p.$transaction(
      async (tx) => {
        const run = async (sqls: string[]) => {
          for (const s of sqls) await tx.$executeRawUnsafe(s);
        };
        const tabelas = async () =>
          (await tx.$queryRawUnsafe<Array<{ tablename: string }>>(
            `SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'hub_episode%' ORDER BY 1`,
            schema,
          )).map((t) => t.tablename);
        const marcas = async () => (await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "_prisma_migrations"`))[0].n;

        await run([
          `CREATE SCHEMA "${schema}"`,
          `SET LOCAL search_path TO "${schema}"`,
          `CREATE TABLE "_prisma_migrations" ("migration_name" text NOT NULL)`,
          `CREATE TABLE "organizations" ("id" text PRIMARY KEY)`,
          `CREATE TABLE "clients" ("id" text PRIMARY KEY, "organization_id" text NOT NULL, UNIQUE ("id", "organization_id"))`,
          `INSERT INTO "organizations" VALUES ('o')`,
        ]);
        await run(migracao);
        await tx.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" VALUES ($1)`, PASTA);

        await run([`SAVEPOINT com_dado`, `INSERT INTO hub_episode_weekly (id, organization_id, user_id, week_start, answer) VALUES ('w', 'o', 'u', '2026-12-28', 'NADA')`]);
        await assert.rejects(run(volta), /20261229120000_hub_20_episodios: volta recusada/);
        await run([`ROLLBACK TO SAVEPOINT com_dado`]);
        assert.deepEqual(await tabelas(), ["hub_episode_ledger", "hub_episode_weekly"]);

        await run(volta);
        assert.deepEqual(await tabelas(), []);
        assert.equal(await marcas(), 0);
        await run(migracao);
        assert.deepEqual(await tabelas(), ["hub_episode_ledger", "hub_episode_weekly"]);
        throw FIM;
      },
      { timeout: 60_000 },
    ),
    (e) => e === FIM,
  );
});
