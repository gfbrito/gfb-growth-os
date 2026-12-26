/**
 * Testes unitários da IG.6/a (sem banco e sem rede real; fetch simulado):
 * - caracterização de organic.graph.ts (parseUsageHeaders, classifyGraphError, retryDelayMs, redact);
 * - classifyIgSendError: um teste por erro da tabela 5.7 e seção 7;
 * - sendPrivateReply via graphWrite("dm"): payload documentado, Bearer, 1 tentativa sem sleep,
 *   isolamento do throttle global do Orgânico;
 * - createAccountThrottle: pausa por conta sem bloquear outra conta nem dormir.
 *
 *   cd backend && node --import tsx --test src/modules/instagram/instagram.send.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(32);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const organic = await import("../organic/organic.graph.js");
const ig = await import("./instagram.send.js");

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

// ---------------------------------------------------------------------------
// 1. Caracterização de organic.graph.ts (L904 rodada 1 e 4)
// ---------------------------------------------------------------------------
test("organic.graph: parseUsageHeaders lê x-app-usage, BUC e ignora malformados", () => {
  assert.deepEqual(
    organic.parseUsageHeaders(JSON.stringify({ call_count: 42, total_time: 81, total_cputime: 10 }), null),
    { pct: 81, regainMin: 0 },
  );
  assert.deepEqual(
    organic.parseUsageHeaders(
      JSON.stringify({ call_count: 50 }),
      JSON.stringify({ "123": [{ call_count: 95, estimated_time_to_regain_access: 4 }] }),
    ),
    { pct: 95, regainMin: 4 },
  );
  assert.deepEqual(organic.parseUsageHeaders("{quebrado", "nao-json"), { pct: null, regainMin: 0 });
  assert.deepEqual(organic.parseUsageHeaders(null, undefined), { pct: null, regainMin: 0 });
});

test("organic.graph: classifyGraphError e retryDelayMs", () => {
  assert.equal(organic.classifyGraphError(190, undefined, "Invalid OAuth", 400), "token");
  assert.equal(organic.classifyGraphError(102, undefined, "Session expired", 400), "token");
  for (const c of [4, 17, 32, 613, 80001, 80002, 80006]) {
    assert.equal(organic.classifyGraphError(c, undefined, "limit", 400), "rate_limit", `code ${c}`);
  }
  assert.equal(organic.classifyGraphError(undefined, undefined, "too many", 429), "rate_limit");
  assert.equal(organic.classifyGraphError(10, 2018278, "window", 400), "permission");
  assert.equal(organic.classifyGraphError(200, undefined, "perm", 403), "permission");
  assert.equal(organic.classifyGraphError(100, undefined, "Object does not exist", 400), "not_found");
  assert.equal(organic.classifyGraphError(1, undefined, "unknown", 500), "transient");
  assert.equal(organic.classifyGraphError(2, undefined, "temp", 500), "transient");
  assert.equal(organic.classifyGraphError(undefined, undefined, "err", 502), "transient");

  const tr = new organic.GraphError("x", "transient");
  assert.deepEqual([0, 1, 2].map((a) => organic.retryDelayMs(tr, "GET", a)), [2000, 6000, null]);
  assert.equal(organic.retryDelayMs(tr, "POST", 0), null);
  const rl = new organic.GraphError("x", "rate_limit");
  assert.deepEqual([0, 1, 2, 3].map((a) => organic.retryDelayMs(rl, "POST", a)), [5000, 20000, 60000, null]);
});

test("organic.graph: redact oculta Bearer, access_token, EAA e IGQV", () => {
  const s = "Authorization: Bearer EAA12345678901234567890123 access_token=segredo123 IGQV_abcd12345678901234567890";
  const r = organic.redact(s);
  assert.doesNotMatch(r, /EAA12345678901234567890123/);
  assert.doesNotMatch(r, /segredo123/);
  assert.doesNotMatch(r, /IGQV_abcd/);
  assert.match(r, /Bearer \[redacted\]/);
});

// ---------------------------------------------------------------------------
// 2. classifyIgSendError: um teste por erro do mapa 5.7 e L577
// ---------------------------------------------------------------------------
test("classifyIgSendError: janela de 24 h fechada (code 10 / subcode 2018278)", () => {
  const r = ig.classifyIgSendError(10, 2018278, "This message is sent outside of allowed window.", 400);
  assert.equal(r.acao, "JANELA_FECHADA");
  assert.equal(r.motivo, "pulado, janela fechada");
});

test("classifyIgSendError: pessoa indisponível ou bloqueou (code 551)", () => {
  const r = ig.classifyIgSendError(551, 1545041, "This person isn't available right now.", 400);
  assert.equal(r.acao, "PESSOA_INDISPONIVEL");
});

test("classifyIgSendError: limite de uso (4, 32, 613, 80002, 429) com espera crescente 1/2/5/10 min", () => {
  for (const [code, http] of [[4, 400], [32, 400], [613, 400], [80002, 400], [undefined, 429]] as const) {
    const waits = [1, 2, 3, 4, 5].map((att) => {
      const c = ig.classifyIgSendError(code, undefined, "Rate limit reached", http, att);
      assert.equal(c.acao, "ESPERA");
      return c.esperaMin;
    });
    assert.deepEqual(waits, [1, 2, 5, 10, 10], `code=${code} http=${http}`);
  }
});

test("classifyIgSendError: token inválido (code 190 e 102)", () => {
  assert.equal(ig.classifyIgSendError(190, 463, "Error validating access token", 401).acao, "TOKEN");
  assert.equal(ig.classifyIgSendError(102, undefined, "Session invalid", 401).acao, "TOKEN");
});

test("classifyIgSendError: falta permissão (code 200 e code 10 fora de 2018278)", () => {
  assert.equal(ig.classifyIgSendError(200, undefined, "Requires instagram_manage_messages", 403).acao, "PERMISSAO");
  assert.equal(ig.classifyIgSendError(10, undefined, "Application does not have permission", 403).acao, "PERMISSAO");
});

test("classifyIgSendError: timeout 30 s, falha de rede, 5xx, code 1/2 e 200 sem id são AMBIGUO", () => {
  assert.equal(ig.classifyIgSendError(undefined, undefined, "Tempo esgotado ao chamar a Meta (30 s)", undefined).acao, "AMBIGUO");
  assert.equal(ig.classifyIgSendError(undefined, undefined, "Falha de rede ao chamar a Meta: fetch failed", undefined).acao, "AMBIGUO");
  assert.equal(ig.classifyIgSendError(undefined, undefined, "Bad Gateway", 502).acao, "AMBIGUO");
  assert.equal(ig.classifyIgSendError(undefined, undefined, "Internal Error", 500).acao, "AMBIGUO");
  assert.equal(ig.classifyIgSendError(1, undefined, "An unknown error occurred", 500).acao, "AMBIGUO");
  assert.equal(ig.classifyIgSendError(2, undefined, "Service temporarily unavailable", 503).acao, "AMBIGUO");
  assert.equal(ig.classifyIgSendError(undefined, undefined, "Resposta da Meta sem message_id", 200).acao, "AMBIGUO");
});

test("classifyIgSendError: já respondido, comentário > 7 dias e comentário apagado", () => {
  const dup1 = ig.classifyIgSendError(100, 2534022, "Private reply already sent", 400);
  assert.equal(dup1.acao, "OUTRO");
  assert.equal(dup1.subtipo, "JA_RESPONDIDO");

  const dup2 = ig.classifyIgSendError(10, 2018336, "Already sent a private reply to this comment", 400);
  assert.equal(dup2.acao, "OUTRO");
  assert.equal(dup2.subtipo, "JA_RESPONDIDO");

  const exp = ig.classifyIgSendError(100, 2534023, "Comment is older than 7 days", 400);
  assert.equal(exp.acao, "OUTRO");
  assert.equal(exp.subtipo, "COMENTARIO_EXPIRADO");

  const del = ig.classifyIgSendError(100, 33, "Unsupported post request. Object does not exist", 400);
  assert.equal(del.acao, "OUTRO");
  assert.equal(del.subtipo, "COMENTARIO_APAGADO");
});

test("classifyIgSendError: erro desconhecido 400 vira OUTRO sem vazar texto da Meta", () => {
  const r = ig.classifyIgSendError(100, undefined, "Invalid parameter for @joao 1784140000123", 400);
  assert.equal(r.acao, "OUTRO");
  assert.equal(r.subtipo, undefined);
  assert.doesNotMatch(r.motivo, /@joao|1784140000123/);
});

// ---------------------------------------------------------------------------
// 3. sendPrivateReply via graphWrite (fetch falso, sem rede)
// ---------------------------------------------------------------------------
test("sendPrivateReply: envia POST /{page-id}/messages JSON com Authorization Bearer e 1 tentativa", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return jsonRes(
      { recipient_id: "17841400000001", message_id: "mid.abc123" },
      200,
      { "x-app-usage": JSON.stringify({ call_count: 95, total_time: 10, total_cputime: 5 }) },
    );
  };

  let observedUsage: { pct: number | null; regainMin: number } | null = null;
  const beforeOrganicUsage = organic.currentUsagePct();

  const res = await ig.sendPrivateReply({
    pageId: "100200300",
    pageToken: "EAA_PAGE_SECRET_TOKEN_1234567890",
    commentId: "179900112233",
    text: "Oi! Segue o link pedido.",
    fetchFn: fakeFetch,
    onUsage: (u) => {
      observedUsage = u;
    },
  });

  assert.deepEqual(res, { messageId: "mid.abc123", recipientId: "17841400000001" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://graph.facebook.com/${organic.GRAPH_API_VERSION}/100200300/messages`);
  assert.doesNotMatch(calls[0].url, /access_token|EAA_PAGE_SECRET/);
  assert.equal(calls[0].init?.method, "POST");
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["authorization"], "Bearer EAA_PAGE_SECRET_TOKEN_1234567890");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    recipient: { comment_id: "179900112233" },
    message: { text: "Oi! Segue o link pedido." },
  });
  // Uso repassado para a conta, sem poluir o throttle global do Orgânico.
  assert.deepEqual(observedUsage, { pct: 95, regainMin: 0 });
  assert.equal(organic.currentUsagePct(), beforeOrganicUsage);
});

test("sendPrivateReply: 1 tentativa em 429, 500 e timeout (sem retry nem sleep interno)", async () => {
  for (const scenario of ["rate_limit", "server_500", "timeout"] as const) {
    let attempts = 0;
    const fakeFetch: typeof fetch = async () => {
      attempts++;
      if (scenario === "rate_limit") {
        return jsonRes({ error: { code: 613, message: "Calls to this api have exceeded the rate limit." } }, 429);
      }
      if (scenario === "server_500") {
        return jsonRes({ error: { code: 2, message: "Service unavailable" } }, 503);
      }
      const err = new Error("aborted");
      err.name = "TimeoutError";
      throw err;
    };

    const t0 = Date.now();
    await assert.rejects(
      ig.sendPrivateReply({
        pageId: "100200300",
        pageToken: "EAA_SECRET_TOKEN_123456789012345",
        commentId: "179900112233",
        text: "Oi",
        fetchFn: fakeFetch,
      }),
      (err: unknown) => {
        assert.ok(err instanceof organic.GraphError);
        assert.doesNotMatch(err.message, /EAA_SECRET_TOKEN/);
        return true;
      },
    );
    assert.equal(attempts, 1, `${scenario}: deve fazer exatamente 1 tentativa`);
    assert.ok(Date.now() - t0 < 2000, `${scenario}: não pode dormir dentro da chamada`);
  }
});

test("sendPrivateReply: recusa pageId ou commentId inválido sem chamar fetch", async () => {
  let called = 0;
  const fakeFetch: typeof fetch = async () => {
    called++;
    return jsonRes({ message_id: "mid.1" });
  };
  await assert.rejects(
    ig.sendPrivateReply({ pageId: "../me", pageToken: "tok", commentId: "123", text: "oi", fetchFn: fakeFetch }),
  );
  await assert.rejects(
    ig.sendPrivateReply({ pageId: "123", pageToken: "tok", commentId: "123/replies", text: "oi", fetchFn: fakeFetch }),
  );
  assert.equal(called, 0);
});

// ---------------------------------------------------------------------------
// 4. createAccountThrottle: isolamento por conta
// ---------------------------------------------------------------------------
test("createAccountThrottle: uso alto pausa só a conta afetada e libera depois do prazo", () => {
  const th = ig.createAccountThrottle();
  const t0 = Date.parse("2026-12-15T12:00:00Z");

  th.recordUsage("conta-a", { pct: 92, regainMin: 2 }, t0);
  const untilA = th.blockedUntil("conta-a", t0 + 1000);
  assert.ok(untilA);
  assert.equal(untilA.getTime(), t0 + 2 * 60_000);
  // Conta B não é afetada pela pausa da conta A.
  assert.equal(th.blockedUntil("conta-b", t0 + 1000), null);
  // Depois do prazo, conta A volta a ficar livre.
  assert.equal(th.blockedUntil("conta-a", t0 + 2 * 60_000), null);

  // Teto de pausa de 5 min mesmo com regainMin maior.
  th.recordUsage("conta-c", { pct: 100, regainMin: 30 }, t0);
  assert.equal(th.blockedUntil("conta-c", t0)?.getTime(), t0 + 5 * 60_000);
});

test("rev2 R2-P1-03: idade máxima da fila: padrão 60 min, inteiro de 1 em diante e nunca além de 7 dias", async () => {
  const { idadeMaxFilaMs } = await import("./instagram.send.js");
  const MIN = 60_000;
  assert.equal(idadeMaxFilaMs({}), 60 * MIN);
  assert.equal(idadeMaxFilaMs({ IG_OUTBOX_MAX_AGE_MIN: "15" }), 15 * MIN);
  assert.equal(idadeMaxFilaMs({ IG_OUTBOX_MAX_AGE_MIN: "99999" }), 7 * 24 * 60 * MIN);
  for (const v of ["0", "-5", "2.5", "abc", " "]) assert.equal(idadeMaxFilaMs({ IG_OUTBOX_MAX_AGE_MIN: v }), 60 * MIN, v);
});
