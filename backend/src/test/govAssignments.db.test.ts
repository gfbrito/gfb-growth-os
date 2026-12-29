/**
 * GT.7: gov_assignments (05 §4.2.1). CHECKs, modules NOT NULL, índice único parcial do titular aberto,
 * gatilho que só deixa encurtar a vigência e encerrar, DELETE/TRUNCATE recusados, TITULAR sem sobreposição
 * e dois inserts simultâneos de titular aberto (só um passa). Só SQL cru: não há escritor (a GT.8 escreve).
 * As linhas ficam no banco de teste (a tabela não deixa apagar e as FKs são RESTRICT): ids com prefixo único.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../services/db.js");
  await prisma.$disconnect();
});

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

type Exec = { $executeRawUnsafe: (sql: string, ...v: unknown[]) => Promise<number> };
type Linha = {
  id?: string;
  org: string;
  cli: string;
  user: string;
  role?: string;
  from: string;
  until?: string | null;
  modules?: string[] | null;
  motivo?: string;
  endedBy?: string | null;
  endedAt?: string | null;
  endMotivo?: string | null;
  adAccount?: string | null;
};

let seq = 0;
const PREFIXO = `gt7${Date.now().toString(36)}`;

/** INSERT cru; devolve o id. `modules: null` testa o NOT NULL. */
async function inserir(x: Exec, l: Linha): Promise<string> {
  const id = l.id ?? `${PREFIXO}-a${++seq}`;
  await x.$executeRawUnsafe(
    `INSERT INTO gov_assignments (id, organization_id, client_id, ad_account_id, user_id, role, valid_from, valid_until,
       modules, motivo, created_by, ended_by, ended_at, end_motivo)
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9::text[], $10, $5, $11, $12::timestamptz, $13)`,
    id, l.org, l.cli, l.adAccount ?? null, l.user, l.role ?? "TITULAR", l.from, l.until ?? null,
    l.modules === undefined ? ["traffic"] : l.modules, l.motivo ?? "teste GT.7", l.endedBy ?? null, l.endedAt ?? null,
    l.endMotivo ?? null,
  );
  return id;
}

/** Org, cliente e dois usuários novos (ficam no banco: as FKs são RESTRICT e a tabela não apaga). */
async function cenario() {
  const f = novaFabrica();
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const a = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: org.id });
  const b = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: org.id });
  return { f, org: org.id, cli: cli.id, a: a.id, b: b.id };
}

const SOBREPOE = /TITULAR com vigência sobreposta/;
// O Prisma não traz o nome do índice no erro cru: 23505 na chave client_id (a única chave única além do id).
const ABERTO_UQ = /23505[\s\S]*Key \(client_id\)=/;

test("estrutura: gatilhos, índice parcial e modules NOT NULL", { skip }, async () => {
  const p = await db();
  const gat = await p.$queryRaw<Array<{ tgname: string }>>`
    SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relname = 'gov_assignments' AND NOT t.tgisinternal ORDER BY t.tgname`;
  assert.deepEqual(gat.map((g) => g.tgname), [
    "gov_assignments_no_delete",
    "gov_assignments_no_truncate",
    "gov_assignments_titular_sem_sobreposicao",
    "gov_assignments_vigencia_so_encurta",
  ]);
  const [idx] = await p.$queryRaw<Array<{ indexdef: string }>>`
    SELECT indexdef FROM pg_indexes WHERE indexname = 'gov_assignments_um_titular_aberto_uq'`;
  assert.match(idx.indexdef, /UNIQUE INDEX .* \(client_id\) WHERE/);
  assert.match(idx.indexdef, /role = 'TITULAR'/);
  assert.match(idx.indexdef, /valid_until IS NULL/);
  const [col] = await p.$queryRaw<Array<{ is_nullable: string; data_type: string }>>`
    SELECT is_nullable, data_type FROM information_schema.columns
    WHERE table_name = 'gov_assignments' AND column_name = 'modules'`;
  assert.deepEqual(col, { is_nullable: "NO", data_type: "ARRAY" });
});

test("CHECKs e NOT NULL: cada um recusa o caso proibido; os casos válidos passam", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const base = { org: c.org, cli: c.cli, user: c.a, role: "APOIO", from: "2031-01-01T00:00:00Z" };

  // válidos: os três papéis, modules vazio, encerrada completa
  await inserir(p, { ...base, role: "APOIO", modules: [] });
  await inserir(p, { ...base, role: "SUBSTITUTO", until: "2031-02-01T00:00:00Z" });
  await inserir(p, { ...base, until: "2031-02-01T00:00:00Z", endedBy: c.b, endedAt: "2031-01-15T00:00:00Z", endMotivo: "fim" });

  await assert.rejects(inserir(p, { ...base, role: "GESTOR" }), /gov_assignments_role_chk/);
  await assert.rejects(inserir(p, { ...base, role: "titular" }), /gov_assignments_role_chk/);
  await assert.rejects(inserir(p, { ...base, until: base.from }), /gov_assignments_intervalo_chk/);
  await assert.rejects(inserir(p, { ...base, until: "2030-12-31T00:00:00Z" }), /gov_assignments_intervalo_chk/);
  // TITULAR com intervalo invertido: o erro é o CHECK, não o tstzrange do gatilho
  await assert.rejects(inserir(p, { ...base, role: "TITULAR", until: "2030-12-31T00:00:00Z" }), /gov_assignments_intervalo_chk/);
  await assert.rejects(inserir(p, { ...base, motivo: "" }), /gov_assignments_motivo_chk/);
  await assert.rejects(inserir(p, { ...base, motivo: "   " }), /gov_assignments_motivo_chk/);
  const fim = { until: "2031-02-01T00:00:00Z", endedAt: "2031-01-15T00:00:00Z" };
  await assert.rejects(inserir(p, { ...base, ...fim, endMotivo: "x" }), /gov_assignments_fim_chk/); // sem ended_by
  await assert.rejects(inserir(p, { ...base, until: fim.until, endedBy: c.b, endMotivo: "x" }), /gov_assignments_fim_chk/); // sem ended_at
  await assert.rejects(inserir(p, { ...base, ...fim, endedBy: c.b }), /gov_assignments_fim_chk/); // sem end_motivo
  await assert.rejects(inserir(p, { ...base, ...fim, endedBy: c.b, endMotivo: " " }), /gov_assignments_fim_chk/);
  // aberta com end_motivo (preenchido ou vazio) é recusada
  await assert.rejects(inserir(p, { ...base, endMotivo: "rascunho" }), /gov_assignments_fim_chk/);
  await assert.rejects(inserir(p, { ...base, endMotivo: "" }), /gov_assignments_fim_chk/);
  // NULL em valid_from num TITULAR: o erro é o NOT NULL, não a sobreposição do gatilho
  await assert.rejects(
    p.$executeRawUnsafe(
      `INSERT INTO gov_assignments (id, organization_id, client_id, user_id, role, valid_from, modules, motivo, created_by)
       VALUES ($1, $2, $3, $4, 'TITULAR', NULL, ARRAY['traffic'], 'x', $4)`,
      `${PREFIXO}-nulo-${++seq}`, c.org, c.cli, c.a,
    ),
    /valid_from|23502|null value/,
  );
  await assert.rejects(
    inserir(p, { ...base, endedBy: c.b, endedAt: fim.endedAt, endMotivo: "x" }),
    /gov_assignments_encerrada_com_fim_chk/,
  );
  await assert.rejects(inserir(p, { ...base, adAccount: "act_1" }), /gov_assignments_ad_account_mvp_chk/);
  await assert.rejects(inserir(p, { ...base, modules: null }), /modules|23502|null value/);
});

test("FKs: cliente de outra organização e usuário inexistente são recusados", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const outra = await c.f.organizacao();
  const base = { org: c.org, cli: c.cli, user: c.a, role: "APOIO", from: "2031-01-01T00:00:00Z" };
  await assert.rejects(inserir(p, { ...base, org: outra.id }), /gov_assignments_client_org_fkey/);
  await assert.rejects(inserir(p, { ...base, user: `${PREFIXO}-naoexiste` }), /gov_assignments_user_id_fkey/);
});

test("índice parcial: dois titulares abertos falham; encerrado + aberto passa (gatilho de sobreposição desligado na transação)", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const SENTINELA = new Error("rollback do teste");
  await assert.rejects(
    p.$transaction(async (tx) => {
      // Só nesta transação (DDL transacional; volta no ROLLBACK): prova o índice sozinho.
      await tx.$executeRawUnsafe(`ALTER TABLE gov_assignments DISABLE TRIGGER gov_assignments_titular_sem_sobreposicao`);
      const t = { org: c.org, cli: c.cli, user: c.a };
      await inserir(tx, { ...t, from: "2031-01-01T00:00:00Z", until: "2031-02-01T00:00:00Z" }); // encerrado (com fim)
      await inserir(tx, { ...t, user: c.b, from: "2031-02-01T00:00:00Z" }); // aberto: passa
      await inserir(tx, { ...t, role: "SUBSTITUTO", from: "2031-02-01T00:00:00Z" }); // SUBSTITUTO aberto não conta
      await inserir(tx, { ...t, role: "SUBSTITUTO", from: "2031-03-01T00:00:00Z" });
      await assert.rejects(inserir(tx, { ...t, from: "2031-04-01T00:00:00Z" }), ABERTO_UQ); // segundo aberto
      throw SENTINELA;
    }, { timeout: 20_000 }),
    (e) => e === SENTINELA,
  );
  const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM gov_assignments WHERE client_id = ${c.cli}`;
  assert.equal(n, 0n, "o ROLLBACK levou as linhas");
  const [{ ativo }] = await p.$queryRaw<Array<{ ativo: string }>>`
    SELECT t.tgenabled AS ativo FROM pg_trigger t WHERE t.tgname = 'gov_assignments_titular_sem_sobreposicao'`;
  assert.equal(ativo, "O", "o gatilho voltou ligado");
});

test("titular: dois abertos falham; encerrado + aberto passa; sobreposição de intervalos fechados falha; adjacente passa", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const t = { org: c.org, cli: c.cli, user: c.a };
  await inserir(p, { ...t, from: "2031-01-01T00:00:00Z", until: "2031-06-01T00:00:00Z" });
  await assert.rejects(inserir(p, { ...t, user: c.b, from: "2031-03-01T00:00:00Z", until: "2031-04-01T00:00:00Z" }), SOBREPOE);
  await assert.rejects(inserir(p, { ...t, user: c.b, from: "2030-12-01T00:00:00Z" }), SOBREPOE); // aberto que cobre o fechado
  await inserir(p, { ...t, user: c.b, from: "2031-06-01T00:00:00Z" }); // adjacente [) e aberto: passa
  await assert.rejects(inserir(p, { ...t, from: "2031-07-01T00:00:00Z" }), (e: Error) => SOBREPOE.test(e.message) || ABERTO_UQ.test(e.message));
  await assert.rejects(inserir(p, { ...t, from: "2032-01-01T00:00:00Z" }), SOBREPOE);
  // SUBSTITUTO e APOIO podem sobrepor o titular
  await inserir(p, { ...t, role: "SUBSTITUTO", from: "2031-07-01T00:00:00Z", until: "2031-08-01T00:00:00Z" });
  await inserir(p, { ...t, role: "APOIO", from: "2031-07-01T00:00:00Z" });
});

test("gatilho: encurtar passa; alongar, reabrir, ir ao passado e mudar origem falham; encerrada não muda; DELETE e TRUNCATE falham", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const id = await inserir(p, { org: c.org, cli: c.cli, user: c.a, from: "2020-01-01T00:00:00Z" });
  const upd = (set: string, ...v: unknown[]) => p.$executeRawUnsafe(`UPDATE gov_assignments SET ${set} WHERE id = $1`, id, ...v);

  // linha aberta: campos de encerramento só mudam juntos, no ato de encerrar
  const SO_JUNTOS = /só mudam juntos, no ato de encerrar/;
  await assert.rejects(upd(`end_motivo = 'rascunho'`), SO_JUNTOS);
  await assert.rejects(upd(`end_motivo = ''`), SO_JUNTOS);
  await assert.rejects(upd(`ended_by = $2`, c.b), SO_JUNTOS);
  await assert.rejects(upd(`valid_until = '2040-01-01T00:00:00Z', ended_at = now(), ended_by = $2`, c.b), SO_JUNTOS);
  assert.equal(await upd(`valid_until = '2040-01-01T00:00:00Z'`), 1); // aberto → com fim
  assert.equal(await upd(`valid_until = '2039-01-01T00:00:00Z'`), 1); // encurta
  assert.equal(await upd(`valid_until = '2039-01-01T00:00:00Z'`), 1); // igual: passa
  await assert.rejects(upd(`valid_until = '2039-06-01T00:00:00Z'`), /vigência só encurta/);
  await assert.rejects(upd(`valid_until = NULL`), /vigência não reabre/);
  await assert.rejects(upd(`valid_until = '2021-06-01T00:00:00Z'`), /não encurta para o passado/);
  for (const set of [
    `motivo = 'outro'`,
    `modules = ARRAY['crm']`,
    `role = 'APOIO'`,
    `user_id = '${c.b}'`,
    `valid_from = '2020-02-01T00:00:00Z'`,
    `created_at = now()`,
    `id = '${id}-x'`,
  ]) {
    await assert.rejects(upd(set), /só valid_until \(encurtar\) e o encerramento mudam/, set);
  }

  // encerrar: ended_* juntos, com fim
  assert.equal(await upd(`valid_until = now(), ended_at = now(), ended_by = $2, end_motivo = 'troca'`, c.b), 1);
  assert.equal(await upd(`end_motivo = 'troca'`), 1); // idêntico: passa
  await assert.rejects(upd(`end_motivo = 'outro motivo'`), /encerrada não muda nem reabre/);
  await assert.rejects(upd(`ended_at = NULL, ended_by = NULL, end_motivo = NULL`), /encerrada não muda nem reabre/);
  await assert.rejects(upd(`valid_until = NULL`), /encerrada não muda nem reabre/);
  await assert.rejects(upd(`valid_until = valid_until - interval '1 ms'`), /encerrada não muda nem reabre/);

  await assert.rejects(p.$executeRawUnsafe(`DELETE FROM gov_assignments WHERE id = $1`, id), /DELETE recusado/);
  // TRUNCATE: o teste abaixo prova o próprio gatilho, sem as FKs que apontam para cá (GT.19).
  await assert.rejects(p.$executeRawUnsafe(`TRUNCATE gov_assignments`));
  const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM gov_assignments WHERE id = ${id}`;
  assert.equal(n, 1n);
});

test("TRUNCATE: o próprio gatilho gov_assignments_no_truncate recusa (sem as FKs de fora) e o teste cai se ele estiver desligado", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  await inserir(p, { org: c.org, cli: c.cli, user: c.a, from: "2020-01-01T00:00:00Z" });
  const FIM = new Error("rollback de propósito");
  await assert.rejects(
    p.$transaction(async (tx) => {
      const emSavepoint = async (nome: string, fn: () => Promise<void>) => {
        await tx.$executeRawUnsafe(`SAVEPOINT ${nome}`);
        try {
          await fn();
        } finally {
          await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${nome}`);
        }
      };
      // A conferência: gatilhos da GT.7 ligados ('O') e o TRUNCATE recusado pela mensagem do gatilho desta tabela.
      const gatilhoRecusa = async () => {
        const estados = await tx.$queryRawUnsafe<Array<{ tgname: string; tgenabled: string }>>(
          `SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'gov_assignments'::regclass AND NOT tgisinternal
             AND tgname IN ('gov_assignments_no_delete', 'gov_assignments_no_truncate') ORDER BY tgname`,
        );
        assert.deepEqual(estados, [
          { tgname: "gov_assignments_no_delete", tgenabled: "O" },
          { tgname: "gov_assignments_no_truncate", tgenabled: "O" },
        ]);
        await emSavepoint("truncate", async () => {
          await assert.rejects(tx.$executeRawUnsafe(`TRUNCATE gov_assignments`), /TRUNCATE recusado/);
        });
      };

      // Sem as FKs de outras tabelas para gov_assignments (hoje, a da GT.19): só o gatilho pode recusar. Desfeito no fim.
      const fks = await tx.$queryRawUnsafe<Array<{ tabela: string; nome: string }>>(
        `SELECT conrelid::regclass::text AS tabela, conname AS nome FROM pg_constraint
         WHERE contype = 'f' AND confrelid = 'gov_assignments'::regclass AND conrelid <> 'gov_assignments'::regclass`,
      );
      for (const fk of fks) await tx.$executeRawUnsafe(`ALTER TABLE ${fk.tabela} DROP CONSTRAINT "${fk.nome}"`);

      await gatilhoRecusa();

      // Prova de que a conferência pega o gatilho desligado: falha na leitura do catálogo e o TRUNCATE passaria.
      await emSavepoint("desligado", async () => {
        await tx.$executeRawUnsafe(`ALTER TABLE gov_assignments DISABLE TRIGGER gov_assignments_no_truncate`);
        await assert.rejects(gatilhoRecusa(), assert.AssertionError);
        await tx.$executeRawUnsafe(`TRUNCATE gov_assignments`);
        const [{ n }] = await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM gov_assignments`);
        assert.equal(n, 0n);
      });
      const [{ n }] = await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM gov_assignments`);
      assert.ok(n > 0n);
      throw FIM;
    }, { timeout: 30_000, maxWait: 10_000 }),
    (e) => e === FIM,
  );
});

test("encerrar sem fim é recusado pelo CHECK; troca de titular na mesma transação passa e 'titular em D' responde", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const antigo = await inserir(p, { org: c.org, cli: c.cli, user: c.a, from: "2020-01-01T00:00:00Z" });
  await assert.rejects(
    p.$executeRawUnsafe(`UPDATE gov_assignments SET ended_at = now(), ended_by = $2, end_motivo = 'x' WHERE id = $1`, antigo, c.b),
    /gov_assignments_encerrada_com_fim_chk/,
  );
  const novo = `${PREFIXO}-troca-${++seq}`;
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `UPDATE gov_assignments SET valid_until = now(), ended_at = now(), ended_by = $2, end_motivo = 'troca' WHERE id = $1`,
      antigo, c.b,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO gov_assignments (id, organization_id, client_id, user_id, role, valid_from, modules, motivo, created_by)
       VALUES ($1, $2, $3, $4, 'TITULAR', now(), ARRAY['traffic'], 'troca', $4)`,
      novo, c.org, c.cli, c.b,
    );
  });
  const titularEm = async (d: string) =>
    (await p.$queryRawUnsafe<Array<{ user_id: string }>>(
      `SELECT user_id FROM gov_assignments WHERE client_id = $1 AND role = 'TITULAR'
         AND valid_from <= $2::timestamptz AND (valid_until IS NULL OR valid_until > $2::timestamptz)`,
      c.cli, d,
    )).map((r) => r.user_id);
  assert.deepEqual(await titularEm("2021-01-01T00:00:00Z"), [c.a]);
  assert.deepEqual(await titularEm(new Date(Date.now() + 60_000).toISOString()), [c.b]);
});

test("concorrência: dois inserts simultâneos de titular aberto no mesmo cliente, só um passa", { skip }, async () => {
  const p = await db();
  for (let rodada = 0; rodada < 5; rodada++) {
    const c = await cenario();
    let liberar!: () => void;
    const portao = new Promise<void>((r) => (liberar = r));
    const tentar = (user: string) =>
      p.$transaction(async (tx) => {
        await portao; // as duas transações já abertas, com conexões próprias
        await inserir(tx, { org: c.org, cli: c.cli, user, from: "2031-01-01T00:00:00Z" });
        await new Promise((r) => setTimeout(r, 150)); // segura a trava: a outra tem de esperar
      }, { timeout: 20_000, maxWait: 10_000 });
    const corrida = Promise.allSettled([tentar(c.a), tentar(c.b)]);
    await new Promise((r) => setTimeout(r, 100));
    liberar();
    const r = await corrida;
    const ok = r.filter((x) => x.status === "fulfilled");
    const erros = r.filter((x): x is PromiseRejectedResult => x.status === "rejected");
    assert.equal(ok.length, 1, `rodada ${rodada}: ${erros.map((e) => String(e.reason)).join(" | ")}`);
    assert.match(String(erros[0].reason?.message ?? erros[0].reason), new RegExp(`${SOBREPOE.source}|${ABERTO_UQ.source}`));
    const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM gov_assignments WHERE client_id = ${c.cli} AND role = 'TITULAR' AND valid_until IS NULL`;
    assert.equal(n, 1n);
  }
});

test("isolamento: INSERT de TITULAR fora de READ COMMITTED é recusado (cenário do revisor em REPEATABLE READ)", { skip }, async () => {
  const p = await db();
  const c = await cenario();
  const ISOLAMENTO = /INSERT de TITULAR só em READ COMMITTED/;
  let liberar!: () => void;
  const t1Commitou = new Promise<void>((r) => (liberar = r));
  // T2 em REPEATABLE READ fixa o snapshot com uma leitura; T1 (READ COMMITTED) insere [2027-01-01, 2027-06-01) e commita;
  // T2 tenta [2027-03-01, 2027-09-01). Sem a recusa, o EXISTS de T2 não veria T1 e a sobreposição passaria.
  const t2 = p.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT count(*) FROM gov_assignments WHERE client_id = $1`, c.cli);
    await t1Commitou;
    await inserir(tx, { org: c.org, cli: c.cli, user: c.b, from: "2027-03-01T00:00:00Z", until: "2027-09-01T00:00:00Z" });
  }, { isolationLevel: "RepeatableRead", timeout: 20_000 });
  const t2Resultado = t2.then(() => null, (e: Error) => e);
  await new Promise((r) => setTimeout(r, 100));
  await inserir(p, { org: c.org, cli: c.cli, user: c.a, from: "2027-01-01T00:00:00Z", until: "2027-06-01T00:00:00Z" });
  liberar();
  const erro = await t2Resultado;
  assert.ok(erro, "T2 em REPEATABLE READ deveria ser recusada");
  assert.match(erro!.message, ISOLAMENTO);
  const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM gov_assignments WHERE client_id = ${c.cli} AND role = 'TITULAR'`;
  assert.equal(n, 1n);

  // SERIALIZABLE também recusa; SUBSTITUTO/APOIO não passam pelo gatilho de sobreposição e seguem aceitos
  await assert.rejects(
    p.$transaction((tx) => inserir(tx, { org: c.org, cli: c.cli, user: c.b, from: "2028-01-01T00:00:00Z" }), { isolationLevel: "Serializable" }),
    ISOLAMENTO,
  );
  await p.$transaction(
    (tx) => inserir(tx, { org: c.org, cli: c.cli, user: c.b, role: "SUBSTITUTO", from: "2027-02-01T00:00:00Z", until: "2027-03-01T00:00:00Z" }),
    { isolationLevel: "RepeatableRead" },
  );
});
