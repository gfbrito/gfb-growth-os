/**
 * 1.12: destino em disco da mídia recebida (pasta por cliente da biblioteca de mídia). Sem banco.
 *   cd backend && node --import tsx --test src/modules/media/inboundMedia.disk.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { destinoEmDisco } from "./inboundMedia.disk.js";
import { detectMediaType } from "./media.validation.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
const tipo = detectMediaType(PNG)!;

test("grava em media/<clientId>/<assetId>.<ext> e não deixa parcial", async () => {
  const raiz = await mkdtemp(path.join(os.tmpdir(), "in-media-"));
  try {
    const d = destinoEmDisco(raiz, "cliA", "asset1");
    await d.escrever(PNG.subarray(0, 50));
    await d.escrever(PNG.subarray(50));
    assert.equal(d.caminho(), null);
    await d.concluir(tipo);
    assert.equal(d.caminho(), "media/cliA/asset1.png");
    assert.deepEqual(await readFile(path.join(raiz, "media/cliA/asset1.png")), PNG);
    assert.deepEqual(await readdir(path.join(raiz, "media/.tmp")), []);
    assert.equal((await stat(path.join(raiz, "media/cliA/asset1.png"))).mode & 0o077, 0);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("abortar apaga o parcial e nada vai para a pasta do cliente", async () => {
  const raiz = await mkdtemp(path.join(os.tmpdir(), "in-media-"));
  try {
    const d = destinoEmDisco(raiz, "cliB", "asset2");
    await d.escrever(PNG);
    await d.abortar();
    assert.deepEqual(await readdir(path.join(raiz, "media/.tmp")), []);
    await assert.rejects(stat(path.join(raiz, "media/cliB")));
    assert.equal(d.caminho(), null);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("isolamento: id de cliente ou de arquivo com caminho é recusado", () => {
  assert.throws(() => destinoEmDisco("/tmp/x", "../outro", "a"));
  assert.throws(() => destinoEmDisco("/tmp/x", "cli", "../../etc/passwd"));
  assert.throws(() => destinoEmDisco("/tmp/x", "cli/sub", "a"));
});

test("parcial abre com O_NOFOLLOW e O_EXCL: link ou .part existente não é seguido nem apagado", async () => {
  const { symlink, writeFile } = await import("node:fs/promises");
  const raiz = await mkdtemp(path.join(os.tmpdir(), "inmedia-nofollow-"));
  try {
    await import("node:fs/promises").then((f) => f.mkdir(path.join(raiz, "media", ".tmp"), { recursive: true }));
    const alvo = path.join(raiz, "alvo.txt");
    await writeFile(alvo, "original");
    await symlink(alvo, path.join(raiz, "media", ".tmp", "inj_1_1.part"));
    const d = destinoEmDisco(raiz, "cli1", "asset1", "inj_1_1");
    await assert.rejects(d.escrever(Buffer.from("x")));
    await d.abortar();
    assert.equal(await readFile(alvo, "utf8"), "original");
    assert.ok((await readdir(path.join(raiz, "media", ".tmp"))).includes("inj_1_1.part"), "o link de outro não é apagado");
    await writeFile(path.join(raiz, "media", ".tmp", "inj_2_1.part"), "em uso");
    const d2 = destinoEmDisco(raiz, "cli1", "asset2", "inj_2_1");
    await assert.rejects(d2.escrever(Buffer.from("x")));
    await d2.abortar();
    assert.equal(await readFile(path.join(raiz, "media", ".tmp", "inj_2_1.part"), "utf8"), "em uso");
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});
