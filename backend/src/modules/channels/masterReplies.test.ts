/**
 * V3.17 (1B.11): respostas ao número mestre sem banco.
 * Prova: texto fixo aprovado, extração da fixture da Meta, descadastro D28 provisória,
 * chave desligada = nada muda, zero telefone ou texto em log.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

import { webhookInboundText, webhookInboundMedia } from "../../test-fixtures/meta/webhookInbound.js";
import { contactHash } from "./suppressions.js";

const {
  MASTER_NO_REPLY_TEXT,
  MASTER_REPLY_TASK_TITLE,
  MASTER_OPTOUT_TASK_TITLE,
  masterRepliesEnabled,
  extractMetaMessageText,
  classifyMasterReply,
  handleMasterInboundReply,
} = await import("./masterReplies.js");

const comChave = async (valor: string | undefined, fn: () => unknown) => {
  const antes = process.env.WHATSAPP_MASTER_REPLIES_ENABLED;
  if (valor === undefined) delete process.env.WHATSAPP_MASTER_REPLIES_ENABLED;
  else process.env.WHATSAPP_MASTER_REPLIES_ENABLED = valor;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.WHATSAPP_MASTER_REPLIES_ENABLED;
    else process.env.WHATSAPP_MASTER_REPLIES_ENABLED = antes;
  }
};

test("texto do rodapé aprovado é exatamente o de docs/MODELOS_MESTRE.md", () => {
  assert.equal(MASTER_NO_REPLY_TEXT, "Este número não lê respostas. Fale com a agência.");
});

test("chave WHATSAPP_MASTER_REPLIES_ENABLED só liga com '1'", async () => {
  assert.equal(await comChave("1", masterRepliesEnabled), true);
  for (const v of [undefined, "", "0", "true"]) {
    assert.equal(await comChave(v, masterRepliesEnabled), false, String(v));
  }
});

test("extractMetaMessageText lê texto da fixture da Meta e ignora mídia sem texto", () => {
  assert.equal(
    extractMetaMessageText(webhookInboundText, "message:wamid.example-inbound-text-001"),
    "Oi, quero saber mais",
  );
  assert.equal(
    extractMetaMessageText(webhookInboundMedia, "message:wamid.example-inbound-media-001"),
    null,
  );
  // Botão / resposta rápida
  const botao = {
    entry: [{ changes: [{ value: { messages: [{ id: "wamid.btn1", type: "button", button: { text: "SAIR" } }] } }] }],
  };
  assert.equal(extractMetaMessageText(botao, "message:wamid.btn1"), "SAIR");
  assert.equal(extractMetaMessageText(null, "message:x"), null);
});

test("classifyMasterReply aplica D27/D28: só palavra exata de saída descadastra", () => {
  assert.deepEqual(classifyMasterReply({ text: "SAIR.", optoutCandidate: false }), {
    isOptout: true,
    autoReplyText: MASTER_NO_REPLY_TEXT,
  });
  assert.deepEqual(classifyMasterReply({ text: "parar", optoutCandidate: false }), {
    isOptout: true,
    autoReplyText: MASTER_NO_REPLY_TEXT,
  });
  assert.deepEqual(classifyMasterReply({ text: "quero sair do grupo", optoutCandidate: false }), {
    isOptout: false,
    autoReplyText: MASTER_NO_REPLY_TEXT,
  });
  assert.deepEqual(classifyMasterReply({ text: null, optoutCandidate: true }), {
    isOptout: true,
    autoReplyText: MASTER_NO_REPLY_TEXT,
  });
  assert.deepEqual(classifyMasterReply({ text: null, optoutCandidate: false }), {
    isOptout: false,
    autoReplyText: MASTER_NO_REPLY_TEXT,
  });
});

test("chave desligada: não consulta banco, não cria tarefa, não grava supressão e devolve ignorado", async () => {
  let sql = 0;
  let tasks = 0;
  const db = {
    $queryRaw: async () => (sql++, []),
    $executeRaw: async () => (sql++, 1),
  };
  const r = await comChave(undefined, () =>
    handleMasterInboundReply(
      db as any,
      {
        id: 10n,
        organizationId: "org-1",
        externalAccountId: "100000000000002",
        senderExternalId: "5511999990001",
        dedupeKey: "message:wamid.example-inbound-text-001",
        optoutCandidate: false,
        eventId: 1n,
      },
      { ensure: (async () => (tasks++, {} as any)) },
    ),
  );
  assert.equal((r as any).handled, false);
  assert.equal((r as any).outcome, "ignorado");
  assert.equal(sql, 0);
  assert.equal(tasks, 0);
});

test("chave ligada + resposta normal: abre tarefa interna fixa à agência, sem supressão e sem telefone/texto em log", async () => {
  const { logger } = await import("../../utils/logger.js");
  const logs: unknown[] = [];
  const infoMock = mock.method(logger, "info", (...args: unknown[]) => { logs.push(args); });
  const warnMock = mock.method(logger, "warn", (...args: unknown[]) => { logs.push(args); });
  const errMock = mock.method(logger, "error", (...args: unknown[]) => { logs.push(args); });

  const bodySecreto = {
    entry: [{
      changes: [{
        value: {
          messages: [{ id: "wamid.sigilo1", type: "text", text: { body: "Texto secreto CPF 12345678900" } }],
        },
      }],
    }],
  };
  const tarefas: any[] = [];
  let insertsSupressao = 0;
  const db = {
    $queryRaw: async () => [{ body: bodySecreto }],
    $executeRaw: async () => (insertsSupressao++, 1),
  };

  try {
    const res = await comChave("1", () =>
      handleMasterInboundReply(
        db as any,
        {
          id: 42n,
          organizationId: "org-1",
          externalAccountId: "100000000000002",
          senderExternalId: "5511988887777",
          dedupeKey: "message:wamid.sigilo1",
          optoutCandidate: false,
          eventId: 99n,
        },
        { ensure: async (p) => (tarefas.push(p), {} as any) },
      ),
    ) as any;

    assert.equal(res.handled, true);
    assert.equal(res.outcome, "feito");
    assert.equal(res.optout, false);
    assert.equal(res.supressaoGravada, false);
    assert.equal(res.tarefaCriada, true);
    assert.equal(res.autoReplyText, MASTER_NO_REPLY_TEXT);
    assert.equal(insertsSupressao, 0);
    assert.equal(tarefas.length, 1);
    assert.equal(tarefas[0].clientId, null);
    assert.equal(tarefas[0].organizationId, "org-1");
    assert.equal(tarefas[0].area, "WHATSAPP");
    assert.equal(tarefas[0].title, MASTER_REPLY_TASK_TITLE);
    assert.equal(tarefas[0].sourceRef, "master-reply:org-1");
    assert.ok(tarefas[0].descriptionMarkdown.includes(MASTER_NO_REPLY_TEXT));

    const tudo = JSON.stringify({ logs, tarefas });
    assert.ok(!tudo.includes("988887777"), "telefone não pode aparecer em log ou tarefa");
    assert.ok(!tudo.includes("12345678900"), "texto da mensagem não pode aparecer em log ou tarefa");
    assert.ok(!tudo.includes("Texto secreto"), "texto da mensagem não pode vazar");
  } finally {
    infoMock.mock.restore();
    warnMock.mock.restore();
    errMock.mock.restore();
  }
});

test("chave ligada + SAIR no mestre: grava supressão organizacional (D28 provisória) e abre tarefa HIGH", async () => {
  process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
  const bodySair = {
    entry: [{
      changes: [{
        value: {
          messages: [{ id: "wamid.sair1", type: "text", text: { body: "SAIR" } }],
        },
      }],
    }],
  };
  const sqlValues: unknown[][] = [];
  const tarefas: any[] = [];
  const travas: unknown[][] = [];
  const db: any = {
    $queryRaw: async () => [{ body: bodySair }],
    $executeRaw: async (q: TemplateStringsArray, ...v: unknown[]) => {
      // FIX-cloud-sair: a trava org:<id> do contato vem antes, na mesma transação
      if (q.join("?").includes("pg_advisory_xact_lock")) travas.push(v);
      else sqlValues.push(v);
      return 1;
    },
  };
  db.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);

  const res = await comChave("1", () =>
    handleMasterInboundReply(
      db as any,
      {
        id: 77n,
        organizationId: "org-d28",
        externalAccountId: "100000000000002",
        senderExternalId: "5511977776666",
        dedupeKey: "message:wamid.sair1",
        optoutCandidate: false,
        eventId: 5n,
      },
      { ensure: async (p) => (tarefas.push(p), {} as any) },
    ),
  ) as any;

  assert.equal(res.handled, true);
  assert.equal(res.outcome, "feito");
  assert.equal(res.optout, true);
  assert.equal(res.supressaoGravada, true);
  assert.equal(sqlValues.length, 1);
  assert.deepEqual(travas, [[`optout_wa:org:org-d28:${contactHash("whatsapp", "5511977776666")}`]]);
  const vals = sqlValues[0];
  assert.ok(vals.includes("whatsapp"));
  assert.ok(vals.includes("organization"), "D28 provisória mais conservadora: escopo organization");
  assert.ok(vals.includes("org-d28"));
  assert.ok(vals.includes(null), "client_id deve ser null no escopo organization");
  assert.ok(vals.includes(contactHash("whatsapp", "5511977776666")));
  assert.ok(!vals.some((v) => typeof v === "string" && v.includes("977776666")), "telefone puro nunca vai ao banco");

  assert.equal(tarefas.length, 1);
  assert.equal(tarefas[0].title, MASTER_OPTOUT_TASK_TITLE);
  assert.equal(tarefas[0].priority, "HIGH");
  assert.equal(tarefas[0].sourceRef, "master-optout:org-d28");
  assert.equal(tarefas[0].clientId, null);
});

test("item sem organizationId devolve ignorado e não cria tarefa", async () => {
  let tasks = 0;
  const db = { $queryRaw: async () => [], $executeRaw: async () => 0 };
  const res = await comChave("1", () =>
    handleMasterInboundReply(
      db as any,
      {
        id: 88n,
        organizationId: null,
        externalAccountId: "100000000000002",
        senderExternalId: "5511911112222",
        dedupeKey: "message:wamid.no-org",
        optoutCandidate: false,
        eventId: null,
      },
      { ensure: async () => (tasks++, {} as any) },
    ),
  ) as any;
  assert.equal(res.handled, false);
  assert.equal(res.outcome, "ignorado");
  assert.equal(tasks, 0);
});
