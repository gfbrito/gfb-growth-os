/** 1.9/2: devolver adiados sem banco: opções do script e motivos aceitos. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_URL = new URL("../../../scripts/devolver-adiados.mjs", import.meta.url);

test("script: por padrão só conta; aplicar exige --esperado", async () => {
  const { lerArgs } = await import(SCRIPT_URL.href);
  assert.deepEqual(lerArgs([]), { modo: "contar", esperado: undefined });
  assert.deepEqual(lerArgs(["--aplicar", "--esperado", "3"]), { modo: "aplicar", esperado: 3 });
  assert.deepEqual(lerArgs(["--aplicar", "--esperado=0"]), { modo: "aplicar", esperado: 0 });
  assert.ok(lerArgs(["--aplicar"]).erro);
  assert.ok(lerArgs(["--esperado", "2"]).erro);
  assert.ok(lerArgs(["--esperado", "-1", "--aplicar"]).erro);
  assert.ok(lerArgs(["--tudo"]).erro);
  assert.deepEqual(lerArgs(["--help"]), { ajuda: true });
});

test("motivos devolvíveis: echo, status e optout (1.10b-1b); optout só com WHATSAPP_SUPPRESSIONS_ENABLED=1 (1.9-boot: direto ou com pergunta), senão recusado sem tocar no banco", async () => {
  const { MOTIVOS_DEVOLVIVEIS, motivosPadrao, motivosSemCorte, contarAdiados, devolverAdiados } = await import("./adiadosEntrada.js");
  // adiado:optout entra porque a 1.10b-1 já trata o SAIR; sem a chave ligada voltaria só para ser adiado de novo.
  assert.deepEqual([...MOTIVOS_DEVOLVIVEIS], ["adiado:echo", "adiado:status", "adiado:optout", "adiado:optout_mestre"]);
  const db = new Proxy({}, { get: () => { throw new Error("tocou no banco"); } }) as any;
  const k = ["WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_SUPPRESSION_REVOKE_ENABLED", "WHATSAPP_MASTER_REPLIES_ENABLED"] as const;
  const antes = k.map((x) => process.env[x]);
  try {
    for (const x of k) delete process.env[x];
    assert.deepEqual(motivosPadrao(), ["adiado:echo", "adiado:status"]);
    await assert.rejects(contarAdiados(db, ["adiado:optout"]), /sem tratamento pronto/);
    await assert.rejects(devolverAdiados(db, { esperado: 0, motivos: ["adiado:optout"] }), /sem tratamento pronto/);
    await assert.rejects(contarAdiados(db, ["adiado:optout_mestre"]), /sem tratamento pronto/);
    assert.deepEqual(motivosSemCorte(), []);
    await assert.rejects(contarAdiados(db, []), /nenhum motivo/);
    await assert.rejects(contarAdiados(db, ["adiado:outro"]), /sem tratamento pronto/);
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
    assert.deepEqual(motivosPadrao(), ["adiado:echo", "adiado:status"], "a confirmação sem o descadastro não basta");
    delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    assert.deepEqual(motivosPadrao(), ["adiado:echo", "adiado:status", "adiado:optout"], "1.9-boot: descadastro direto");
    assert.deepEqual(motivosSemCorte(), ["adiado:optout"], "direto: o SAIR volta sem o corte de 23 h");
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
    assert.deepEqual(motivosPadrao(), ["adiado:echo", "adiado:status", "adiado:optout"]);
    assert.deepEqual(motivosSemCorte(), [], "com a pergunta, o corte de 23 h vale");
    process.env.WHATSAPP_MASTER_REPLIES_ENABLED = "1";
    assert.deepEqual(motivosPadrao(), ["adiado:echo", "adiado:status", "adiado:optout", "adiado:optout_mestre"]);
    assert.deepEqual(motivosSemCorte(), ["adiado:optout_mestre"]);
  } finally {
    k.forEach((x, i) => (antes[i] === undefined ? delete process.env[x] : (process.env[x] = antes[i])));
  }
});

const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
const SCRIPT = fileURLToPath(SCRIPT_URL);
function rodar(args: string[], env: Record<string, string>) {
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: BACKEND, encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
// Porta 1: se o script tentasse conectar, falharia com 1, nunca 0 nem 2.
const INALCANCAVEL = { DATABASE_URL: "postgresql://ninguem:nada@127.0.0.1:1/nada_test" };

test("main do script: --help 0; opção inválida 2 sem conectar; sem DATABASE_URL 1; banco fora 1", () => {
  assert.equal(rodar(["--help"], INALCANCAVEL).code, 0);
  for (const ruim of [["--tudo"], ["--aplicar"], ["--esperado", "1"], ["--aplicar", "--esperado", "x"]]) {
    assert.equal(rodar(ruim, INALCANCAVEL).code, 2, ruim.join(" "));
  }
  const sem = rodar([], {});
  assert.equal(sem.code, 1);
  assert.match(sem.err, /DATABASE_URL não definida/);
  assert.equal(rodar([], { DATABASE_URL: "   " }).code, 1);
  const fora = rodar(["--aplicar", "--esperado", "0"], INALCANCAVEL);
  assert.equal(fora.code, 1);
  assert.ok(!fora.err.includes("ninguem:nada"), "não imprime a URL do banco");
});

test("mesmoContato: recipient com e sem 55, com e sem nono dígito; estrangeiro não ganha 55", async () => {
  process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
  process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
  process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
  process.env.COOKIE_SECRET ||= "z".repeat(20);
  const { mesmoContato } = await import("./entradaMensagem.js");
  assert.ok(mesmoContato("5511988887777", "5511988887777"));
  assert.ok(mesmoContato("11988887777", "5511988887777"));
  assert.ok(mesmoContato("1188887777", "5511988887777"));
  assert.ok(mesmoContato("551188887777", "5511988887777"));
  assert.ok(mesmoContato("1133334444", "551133334444"));
  assert.ok(mesmoContato("14155550123", "14155550123"), "EUA com DDI");
  assert.ok(!mesmoContato("11988880000", "5511988887777"));
});
