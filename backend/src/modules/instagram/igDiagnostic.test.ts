/**
 * IG.1b (puro, sem banco e sem env): pré-requisitos, etapas, tradução de erros da Meta,
 * último evento, métrica de dias até a primeira automação e canal de suporte.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  traduzirErroConexaoIg,
  calcularMetricasConexaoIg,
  resolverCanalSuporte,
  montarDiagnosticoConexaoIg,
  redactTokenText,
  type IgDiagnosticoSnapshot,
} from "./igDiagnostic.logic.js";

function baseSnap(over: Partial<IgDiagnosticoSnapshot> = {}): IgDiagnosticoSnapshot {
  return {
    clientId: "cli-1",
    clientName: "Loja Teste",
    hasMetaToken: false,
    metaTokenValid: false,
    metaPageId: null,
    metaPageName: null,
    selectedInstagramAccounts: [],
    channelAccounts: [],
    organicStores: [],
    ultimoInbound: null,
    temMensagemDirectInbound: false,
    conflitoOutroPainel: null,
    ultimoErroOutbox: null,
    primeiraAutomacaoPublicadaEm: null,
    totalFluxosAtivos: 0,
    totalFluxosPausadosPorConexao: 0,
    ...over,
  };
}

test("teste unitário não importa services/db.js nem config/env.ts", () => {
  const src = readFileSync(new URL("./igDiagnostic.logic.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /services\/db|services\/prisma|config\/env/);
});

test("redactTokenText nunca deixa vazar token EAA, IGQV, Bearer ou access_token", () => {
  const sujo = "Erro access_token=EAAABCDEF12345678901234567890 e Bearer IGQVJXYZ12345678901234567890";
  const limpo = redactTokenText(sujo);
  assert.ok(!limpo.includes("EAAABCDEF"));
  assert.ok(!limpo.includes("IGQVJXYZ"));
  assert.ok(limpo.includes("[oculto]"));
});

test("traduzirErroConexaoIg traduz códigos da Meta para português simples sem travessão nem emoji", () => {
  const e190 = traduzirErroConexaoIg("Error validating access token (code 190): Session has expired, EAA1234567890123456789012345");
  assert.ok(e190);
  assert.equal(e190.codigo, 190);
  assert.match(e190.resumo, /Autorização expirada ou revogada/i);
  assert.ok(!JSON.stringify(e190).includes("EAA12345"));
  assert.ok(!JSON.stringify(e190).includes("—"));

  const e200 = traduzirErroConexaoIg("Permissions error (#200) requires instagram_manage_messages");
  assert.ok(e200);
  assert.equal(e200.codigo, 200);
  assert.match(e200.resumo, /Falta permissão/i);

  const eRate = traduzirErroConexaoIg("Application request limit reached (code 4)");
  assert.ok(eRate);
  assert.equal(eRate.codigo, 4);
  assert.match(eRate.resumo, /Limite temporário/i);

  const eOutroApp = traduzirErroConexaoIg("comentário já respondido por outro app (subcode 2534022)");
  assert.ok(eOutroApp);
  assert.match(eOutroApp.resumo, /Outro painel/i);

  assert.equal(traduzirErroConexaoIg(null), null);
  assert.equal(traduzirErroConexaoIg("   "), null);
});

test("calcularMetricasConexaoIg calcula dias da conexão até a primeira automação publicada", () => {
  const conn = new Date("2026-12-01T10:00:00Z");
  const pub = new Date("2026-12-06T12:00:00Z");
  const agora = new Date("2026-12-10T10:00:00Z");

  const m1 = calcularMetricasConexaoIg(conn, pub, agora);
  assert.equal(m1.diasAtePrimeiraAutomacao, 5);
  assert.equal(m1.diasDesdeConexao, 9);
  assert.equal(m1.conectadoEm, conn.toISOString());
  assert.equal(m1.primeiraAutomacaoEm, pub.toISOString());

  const m2 = calcularMetricasConexaoIg(conn, null, agora);
  assert.equal(m2.diasAtePrimeiraAutomacao, null);
  assert.equal(m2.diasDesdeConexao, 9);

  const m3 = calcularMetricasConexaoIg(null, null, agora);
  assert.equal(m3.diasAtePrimeiraAutomacao, null);
  assert.equal(m3.diasDesdeConexao, null);
});

test("montarDiagnosticoConexaoIg: cliente sem conexão para na primeira etapa e lista todos os pré-requisitos", () => {
  const d = montarDiagnosticoConexaoIg(baseSnap(), {}, new Date("2026-12-16T12:00:00Z"));
  assert.equal(d.estadoGeral, "nao_conectado");
  assert.equal(d.etapaParou?.id, "credencial_meta");
  assert.equal(d.prerequisitos.length, 6);
  for (const p of d.prerequisitos) {
    assert.ok(p.id && p.titulo && p.detalhe);
    if (p.status !== "ok") assert.ok(p.proximoPasso && p.proximoPasso.length > 10, `falta próximo passo em ${p.id}`);
  }
  assert.equal(d.ultimoEvento, null);
  assert.equal(d.suporte.configurado, false);
});

test("montarDiagnosticoConexaoIg: cliente com token inválido para em permissoes_validadas com erro traduzido", () => {
  const d = montarDiagnosticoConexaoIg(
    baseSnap({
      hasMetaToken: true,
      metaTokenValid: true,
      metaPageId: "12345",
      metaPageName: "Página Loja",
      selectedInstagramAccounts: [{ id: "17841", username: "lojinha", pageId: "12345", pageName: "Página Loja" }],
      channelAccounts: [
        {
          id: "ca-1",
          externalId: "17841",
          pageId: "12345",
          activeSince: new Date("2026-12-01T10:00:00Z"),
          subscribedAt: new Date("2026-12-01T10:05:00Z"),
        },
      ],
      organicStores: [
        {
          igUserId: "17841",
          tokenCheckedAt: new Date("2026-12-15T10:00:00Z"),
          tokenIsValid: false,
          tokenNeverExpires: false,
          tokenExpiresAt: null,
          tokenDataAccessExpiresAt: null,
          tokenScopes: ["instagram_basic"],
          tokenError: "Error (#190) Invalid OAuth access token EAA1234567890123456789012345",
          lastSyncedAt: null,
          lastError: null,
        },
      ],
    }),
    { email: "suporte@agencia.invalid", sla: "4 horas úteis" },
    new Date("2026-12-16T12:00:00Z"),
  );

  assert.equal(d.estadoGeral, "acao_necessaria");
  assert.equal(d.etapaParou?.id, "permissoes_validadas");
  assert.ok(d.erroTraduzido);
  assert.equal(d.erroTraduzido.codigo, 190);
  assert.ok(!JSON.stringify(d).includes("EAA12345"));
  assert.equal(d.suporte.configurado, true);
  assert.equal(d.suporte.email, "suporte@agencia.invalid");
});

test("montarDiagnosticoConexaoIg: conexão completa com evento e automação publicada fica pronto", () => {
  const conn = new Date("2026-12-10T10:00:00Z");
  const pub = new Date("2026-12-12T10:00:00Z");
  const d = montarDiagnosticoConexaoIg(
    baseSnap({
      hasMetaToken: true,
      metaTokenValid: true,
      metaPageId: "999",
      metaPageName: "Página Oficial",
      selectedInstagramAccounts: [{ id: "17841", username: "loja_oficial", pageId: "999", pageName: "Página Oficial" }],
      channelAccounts: [{ id: "ca-1", externalId: "17841", pageId: "999", activeSince: conn, subscribedAt: conn }],
      organicStores: [
        {
          igUserId: "17841",
          tokenCheckedAt: new Date("2026-12-16T08:00:00Z"),
          tokenIsValid: true,
          tokenNeverExpires: true,
          tokenExpiresAt: null,
          tokenDataAccessExpiresAt: null,
          tokenScopes: [
            "instagram_basic",
            "instagram_manage_insights",
            "instagram_manage_comments",
            "instagram_manage_messages",
            "pages_manage_metadata",
            "pages_show_list",
          ],
          tokenError: null,
          lastSyncedAt: new Date("2026-12-16T08:05:00Z"),
          lastError: null,
        },
      ],
      ultimoInbound: {
        kind: "comment",
        via: "webhook",
        state: "feito",
        providerAt: new Date("2026-12-16T11:30:00Z"),
        createdAt: new Date("2026-12-16T11:30:02Z"),
        lastError: null,
      },
      temMensagemDirectInbound: true,
      conflitoOutroPainel: false,
      primeiraAutomacaoPublicadaEm: pub,
      totalFluxosAtivos: 1,
    }),
    {},
    new Date("2026-12-16T12:00:00Z"),
  );

  assert.equal(d.estadoGeral, "pronto");
  assert.equal(d.etapaParou, null);
  assert.ok(d.prerequisitos.every((p) => p.status === "ok"));
  assert.equal(d.metricaConexao.diasAtePrimeiraAutomacao, 2);
  assert.equal(d.ultimoEvento?.tipo, "Comentário");
  assert.equal(d.ultimoEvento?.origem, "aviso_meta");
});

test("resolverCanalSuporte não inventa contato quando env está vazio", () => {
  const s = resolverCanalSuporte({});
  assert.equal(s.configurado, false);
  assert.equal(s.email, null);
  assert.equal((s as any).telefone, undefined);
  assert.match(s.aviso, /D74/);
});

test("a rota fica atrás da chave (404 antes de tudo), só agência e dentro da organização", () => {
  const src = readFileSync(new URL("../clients/clients.routes.ts", import.meta.url), "utf8");
  const i = src.indexOf('"/api/clients/:id/instagram-diagnostic"');
  assert.ok(i > 0);
  const bloco = src.slice(i, i + 900);
  assert.ok(bloco.indexOf("igDiagnosticLigado") < bloco.indexOf("requireAgency"));
  assert.match(bloco, /requireOrganization/);
  assert.match(bloco, /scopedClient/);
  const loader = readFileSync(new URL("./igDiagnostic.ts", import.meta.url), "utf8");
  assert.match(loader, /IG_CONNECTION_DIAGNOSTIC_ENABLED/);
  assert.doesNotMatch(loader, /logger|console\./);
});

test("erro desconhecido não mostra o texto bruto (telefone, mensagem)", () => {
  const e = traduzirErroConexaoIg("Falha ao enviar para 5511999998888: oi, quero comprar");
  assert.ok(e);
  assert.ok(!JSON.stringify(e).includes("5511999998888"));
  assert.ok(!JSON.stringify(e).includes("quero comprar"));
});

test("outro painel sem como verificar não aparece como pronto nem como 'nenhum conflito'", () => {
  const d = montarDiagnosticoConexaoIg(baseSnap({ conflitoOutroPainel: null, channelAccounts: [{ id: "c", externalId: "1", pageId: "p", activeSince: new Date(), subscribedAt: new Date() }] }));
  const p = d.prerequisitos.find((x) => x.id === "outro_painel");
  assert.equal(p?.status, "atencao");
  assert.doesNotMatch(JSON.stringify(p), /Nenhum conflito/);
  assert.equal(montarDiagnosticoConexaoIg(baseSnap({ conflitoOutroPainel: true })).prerequisitos.find((x) => x.id === "outro_painel")?.status, "falta");
});
