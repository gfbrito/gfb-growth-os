/** IG.poll-ui: lista de posts para o seletor. node --import tsx --test src/modules/instagram/midiasRecentes.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { MidiasDeps } from "./midiasRecentes.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { GraphError } = await import("../organic/organic.graph.js");
const { listarMidiasRecentes } = await import("./midiasRecentes.js");

const cli = { clientId: "c1", organizationId: "o1" };
const deps = (d: Partial<MidiasDeps> = {}): MidiasDeps => ({
  contas: async () => ["178"],
  token: async () => "TOKEN-SECRETO",
  graphGet: async () => ({ data: [] }),
  ...d,
});

test("devolve só id, miniatura, legenda curta, data e permalink, do mais novo ao mais velho, sem token", async () => {
  const vistos: string[] = [];
  const r = await listarMidiasRecentes(deps({
    graphGet: async (path) => {
      vistos.push(path);
      return {
        data: [
          { id: "1", media_type: "IMAGE", media_url: "https://cdn/1.jpg", timestamp: "2026-12-20T10:00:00+0000", permalink: "https://instagram.com/p/1", caption: "a".repeat(300) },
          { id: "2", media_type: "VIDEO", media_url: "https://cdn/2.mp4", thumbnail_url: "https://cdn/2.jpg", timestamp: "2026-12-21T10:00:00+0000" },
          { id: "3", media_type: "VIDEO", media_url: "https://cdn/3.mp4", timestamp: "2026-12-19T10:00:00+0000" },
          { id: "lixo", timestamp: "2026-12-19T10:00:00+0000" },
          { id: "4" },
        ],
        paging: { next: "https://graph.facebook.com/x?access_token=TOKEN-SECRETO" },
      };
    },
  }), cli);
  assert.ok(r.ok);
  assert.deepEqual(vistos, ["178/media"]);
  assert.deepEqual(r.midias.map((m) => [m.id, m.miniatura]), [["2", "https://cdn/2.jpg"], ["1", "https://cdn/1.jpg"], ["3", null]]);
  assert.equal(r.midias[1]!.legenda, `${"a".repeat(100)}...`);
  assert.deepEqual(Object.keys(r.midias[0]!).sort(), ["data", "id", "legenda", "miniatura", "permalink"]);
  assert.doesNotMatch(JSON.stringify(r), /TOKEN-SECRETO|\.mp4/);
});

test("sem conta, sem token e erro da Meta viram códigos, sem a mensagem da Meta", async () => {
  const code = async (d: Partial<MidiasDeps>) => {
    const r = await listarMidiasRecentes(deps(d), cli);
    assert.ok(!r.ok);
    assert.doesNotMatch(r.error, /segredo/);
    return [r.status, r.code];
  };
  const falha = (kind: "token" | "rate_limit" | "transient") => ({ graphGet: async () => { throw new GraphError("segredo", kind); } });
  assert.deepEqual(await listarMidiasRecentes(deps({ contas: async () => [] }), cli), { ok: true, midias: [], semConta: true });
  assert.deepEqual(await code({ token: async () => null }), [409, "IG_TOKEN"]);
  assert.deepEqual(await code(falha("token")), [409, "IG_TOKEN"]);
  assert.deepEqual(await code(falha("rate_limit")), [429, "IG_LIMITE"]);
  assert.deepEqual(await code(falha("transient")), [502, "IG_INDISPONIVEL"]);
});
