/**
 * Confere a forma de docs/POLITICA_GUARDA.md: aviso PROVISÓRIO, cinco seções, D17, 90 dias, 2.5, caminhos que existem e sem travessão.
 *   cd backend && node --import tsx --test src/docs/politicaGuarda.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, "../../..");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const arquivo = path.join(raiz, "docs/POLITICA_GUARDA.md");
const semDocs = !fs.existsSync(path.join(raiz, "docs"));
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const texto = semDocs ? "" : fs.readFileSync(arquivo, "utf8");
const linhas = texto.split("\n");

test("a primeira linha depois do título é o aviso PROVISÓRIO", () => {
  assert.ok(linhas[0].startsWith("# "));
  const prox = linhas.slice(1).find((l) => l.trim() !== "");
  assert.equal(prox, "PROVISÓRIO: rascunho para o dono revisar; vale a D17 provisória até a resposta dele.");
});

test("tem as cinco seções", () => {
  for (const t of ["## Prazos", "## O que já existe no código", "## Pedido LGPD", "## O que falta", "## Decisões provisórias"]) {
    assert.ok(linhas.includes(t), `falta a seção: ${t}`);
  }
});

test("a tabela de prazos cobre os seis dados pedidos", () => {
  assert.ok(texto.includes("| Dado | Prazo | O que acontece no fim | Tarefa que faz |"));
  for (const d of ["Texto das conversas", "Mídia das conversas", "Lead sem movimento", "Entregas de webhook", "Fila de WhatsApp finalizada", "Dados de rastreamento"]) {
    assert.ok(texto.includes(`| ${d}`), `falta a linha: ${d}`);
  }
});

test("cita D17, 90 dias e a tarefa 2.5", () => {
  for (const t of ["D17", "90 dias", "2.5"]) assert.ok(texto.includes(t), `falta citar ${t}`);
});

test("2.5-m: a fonte da verdade da mídia recebida velha está citada e a guarda e a limpeza a chamam", () => {
  assert.ok(texto.includes("`backend/src/modules/media/inboundMedia.expira.ts`") && texto.includes("2.5-m") && texto.includes("FONTE DA VERDADE"));
  const ler = (c: string) => fs.readFileSync(path.join(raiz, c), "utf8");
  assert.ok(ler("backend/src/modules/ops/guardaAutomatica.ts").includes("apagarMidiaRecebidaVencida"));
  assert.ok(ler("backend/src/modules/media/media.cleanup.ts").includes("apagarMidiaRecebidaVencida"));
});

test("marca FATO e PROPOSTA", () => {
  assert.ok(texto.includes("FATO") && texto.includes("PROPOSTA"));
});

test("cada caminho citado entre crases existe no repositório", () => {
  const caminhos = new Set<string>();
  for (const m of texto.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/:\d+(-\d+)?$/, "");
    if (t.includes("/") && /\.(ts|tsx|md|prisma|sh)$/.test(t)) caminhos.add(t);
  }
  for (const c of ["backend/src/modules/ops/dataRetention.ts", "backend/src/modules/media/media.cleanup.ts", "backend/src/modules/tracking/tracking.retention.ts", "backend/src/modules/crm/privacy.service.ts"]) {
    assert.ok(caminhos.has(c), `não cita ${c}`);
  }
  for (const c of caminhos) assert.ok(fs.existsSync(path.join(raiz, c)), `caminho não existe: ${c}`);
});

test("a linha citada existe e a constante citada está nela", () => {
  const dr = "backend/src/modules/ops/dataRetention.ts";
  const esperado: Array<[string, number, string]> = [
    [dr, 18, "WEBHOOK_DELIVERY_DAYS"],
    [dr, 19, "OUTBOX_FINAL_DAYS"],
    ["backend/src/modules/crm/privacy.service.ts", 334, "tx.lead.delete"],
  ];
  const citadas: Array<[string, string, string]> = [
    [dr, "77", "DATA_RETENTION_DELETE"],
    [dr, "131", "DATA_RETENTION_DISABLED"],
    ["backend/src/modules/tracking/tracking.retention.ts", "3-5", "checkout_intents"],
    ["backend/src/modules/tracking/tracking.retention.ts", "18", "RETENTION_DAYS"],
    ["backend/src/modules/tracking/tracking.retention.ts", "19", "INTENT_PII_DAYS"],
    ["backend/src/modules/tracking/tracking.retention.ts", "130", "TRACKING_RETENTION_DISABLED"],
    ["backend/src/modules/media/media.cleanup.ts", "30", "CLOSED_UPLOAD_RETENTION_MS"],
    ["backend/src/modules/media/media.cleanup.ts", "210", "MEDIA_CLEANUP_DISABLED"],
    ["backend/src/modules/crm/privacy.service.ts", "144-152", "chatMessage.deleteMany"],
    ["backend/src/modules/crm/privacy.service.ts", "296", "launchParticipant"],
    ["backend/src/modules/crm/privacy.service.ts", "315", "adsLead"],
    ["backend/src/modules/crm/privacy.service.ts", "345", "eraseSubject"],
    ["backend/src/modules/crm/privacy.service.ts", "435", "eraseSubjectByKey"],
    ["backend/src/modules/crm/privacy.service.ts", "511", "eraseClientData"],
    ["backend/src/routes/api.routes.ts", "307", "deleteLead"],
    ["backend/src/routes/api.routes.ts", "343", "exportLeadData"],
    ["backend/src/routes/api.routes.ts", "344", "offboardClientData"],
    ["frontend/src/components/crm/useLeads.ts", "79", "handleDeleteLead"],
    ["frontend/src/components/crm/CrmLeadsTab.tsx", "364", "handleDeleteLead"],
    ["frontend/src/components/crm/leadExport.ts", "4", "handleExportSubject"],
    ["frontend/src/components/crm/LeadProfileDrawer.tsx", "88", "handleExportSubject"],
  ];
  const trechoDe = (c: string, pos: string) => {
    const [i, f] = pos.split("-").map(Number);
    return fs.readFileSync(path.join(raiz, c), "utf8").split("\n").slice(i - 1, f ?? i).join("\n");
  };
  for (const [c, pos, trecho] of citadas) {
    assert.ok(trechoDe(c, pos).includes(trecho), `${c}:${pos} não contém ${trecho}`);
  }
  // Toda citação do documento tem que estar na lista conferida acima.
  const conferidas = new Set([...citadas.map(([c, p]) => `${c}:${p}`), ...esperado.map(([c, n]) => `${c}:${n}`)]);
  for (const m of texto.matchAll(/`([^`\s]+):(\d+(?:-\d+)?)`/g)) {
    assert.ok(conferidas.has(`${m[1]}:${m[2]}`), `citação sem conferência de conteúdo: ${m[0]}`);
  }
  for (const [c, n, trecho] of esperado) {
    assert.ok(texto.includes(`\`${c}:${n}\``), `o documento não cita ${c}:${n}`);
    const l = fs.readFileSync(path.join(raiz, c), "utf8").split("\n")[n - 1] ?? "";
    assert.ok(l.includes(trecho), `${c}:${n} não contém ${trecho}`);
  }
  for (const m of texto.matchAll(/`([^`\s]+\.tsx?):(\d+)(?:-(\d+))?`/g)) {
    const total = fs.readFileSync(path.join(raiz, m[1]), "utf8").split("\n").length;
    assert.ok(Number(m[3] ?? m[2]) <= total, `linha fora do arquivo: ${m[0]}`);
  }
});

test("não cita schema.prisma com número de linha", () => {
  assert.ok(!/schema\.prisma:\d/.test(texto), "a leva 19 muda as linhas do schema.prisma");
});

test("não diz que falta tela de exclusão ou de exportação", () => {
  const falta = (secao: string) => {
    const i = linhas.indexOf(secao);
    const fim = linhas.findIndex((l, k) => k > i && l.startsWith("## "));
    return linhas.slice(i, fim < 0 ? undefined : fim);
  };
  const pedido = falta("## Pedido LGPD");
  const j = pedido.findIndex((l) => l.startsWith("Falta"));
  const trechos = [...falta("## O que falta"), ...pedido.slice(j)];
  for (const l of trechos) {
    if (!/tela/i.test(l)) continue;
    assert.ok(!/pedido LGPD|excluir|exportar/i.test(l), `diz que falta tela que já existe: ${l}`);
  }
});

test("sem travessão (U+2014)", () => {
  assert.ok(!texto.includes("—"));
});
