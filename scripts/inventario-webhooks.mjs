#!/usr/bin/env node
// Inventário só de leitura: chip x sistema x webhook (EvoGo e Evolution). Tarefa 0.15, P6.
// Quem roda é o coordenador, com as variáveis no ambiente. Nada aqui troca webhook.
// Uso: node scripts/inventario-webhooks.mjs [--json]

const TEMPO_MS = 10_000;
const FINAL_COMPARTILHADO = "3763";

class ErroConfig extends Error {}

// Única chamada de rede do arquivo: GET fixo, sem seguir redirecionamento.
async function lerJson(url, chave) {
  try {
    const r = await fetch(url, {
      method: "GET",
      headers: { apikey: chave, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(TEMPO_MS),
    });
    if (!r.ok) return { ok: false, motivo: `HTTP ${r.status || "redirecionou"}` };
    return { ok: true, dados: await r.json() };
  } catch {
    return { ok: false, motivo: "sem resposta" };
  }
}

function urlBase(nome, valor) {
  if (!/^https?:\/\/[^\s/]+/i.test(valor)) throw new ErroConfig(`${nome} precisa começar com http:// ou https://`);
  return valor.replace(/\/+$/, "");
}

function listaHosts(nome, valor) {
  if (!valor) return [];
  const itens = valor.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const h of itens) if (/[\/\s?#@]/.test(h)) throw new ErroConfig(`${nome} deve ser lista de hosts separados por vírgula`);
  return itens;
}

// Esquema + host + caminho. Sem usuário, senha, query string ou fragmento.
export function urlReduzida(texto) {
  if (!texto || typeof texto !== "string") return "";
  try {
    const u = new URL(texto);
    return `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return "(url inválida)";
  }
}

export function sistemaDoHost(texto, gos, grupos) {
  if (!texto) return "nenhum";
  let host;
  try { host = new URL(texto).host.toLowerCase(); } catch { return "desconhecido"; }
  const g = gos.includes(host);
  const p = grupos.includes(host);
  if (g && p) return "os dois";
  if (g) return "growthos";
  if (p) return "grupos";
  return "desconhecido";
}

// Só os 4 últimos dígitos, nunca o número inteiro.
export function finalDoNumero(valor) {
  if (typeof valor !== "string") return "";
  const digitos = valor.split(/[:@]/)[0].replace(/\D/g, "");
  return digitos.length >= 4 ? digitos.slice(-4) : "";
}

function eventos(v) {
  if (Array.isArray(v)) return v.map(String).join(", ");
  return typeof v === "string" ? v : "";
}

function linha(servidor, nome, final, conectado, webhook, eventosTxt, gos, grupos, obs = "") {
  const marca = final === FINAL_COMPARTILHADO ? "compartilhado com o Grupos (D26)" : "";
  return {
    servidor,
    instancia: String(nome ?? ""),
    final,
    conectado,
    webhook: urlReduzida(webhook),
    sistema: sistemaDoHost(webhook, gos, grupos),
    eventos: eventosTxt,
    observacao: [marca, obs].filter(Boolean).join("; "),
  };
}

async function lerEvogo(base, chave, gos, grupos) {
  const r = await lerJson(`${base}/instance/all`, chave);
  if (!r.ok) return [linha("evogo", "(não lido)", "", "", "", "", gos, grupos, r.motivo)];
  const lista = Array.isArray(r.dados?.data) ? r.dados.data : [];
  return lista.map((i) => linha("evogo", i.name, finalDoNumero(i.jid), i.connected, i.webhook, eventos(i.events), gos, grupos));
}

async function lerEvolution(base, chave, gos, grupos) {
  const r = await lerJson(`${base}/instance/fetchInstances`, chave);
  if (!r.ok) return [linha("evolution", "(não lido)", "", "", "", "", gos, grupos, r.motivo)];
  const lista = Array.isArray(r.dados) ? r.dados : [];
  const saida = [];
  for (const i of lista) {
    const nome = i.name ?? i.instanceName ?? i.instance?.instanceName;
    const status = i.connectionStatus ?? i.instance?.status;
    const final = finalDoNumero(i.ownerJid ?? i.number ?? i.instance?.owner);
    const w = await lerJson(`${base}/webhook/find/${encodeURIComponent(nome ?? "")}`, chave);
    if (!w.ok) {
      saida.push(linha("evolution", nome, final, status === "open", "", "", gos, grupos, `webhook não lido (${w.motivo})`));
    } else {
      const d = w.dados || {};
      saida.push(linha("evolution", nome, final, status === "open", d.url, eventos(d.events), gos, grupos));
    }
  }
  return saida;
}

export async function inventario(env) {
  const gos = listaHosts("GOS_WEBHOOK_HOSTS", env.GOS_WEBHOOK_HOSTS);
  const grupos = listaHosts("GRUPOS_WEBHOOK_HOSTS", env.GRUPOS_WEBHOOK_HOSTS);
  const avisos = [];
  const linhas = [];

  let evogo = null;
  if (env.EVOGO_URL && env.EVOGO_ADMIN_KEY) evogo = urlBase("EVOGO_URL", env.EVOGO_URL);
  else if (env.EVOGO_URL || env.EVOGO_ADMIN_KEY) throw new ErroConfig("EVOGO_URL e EVOGO_ADMIN_KEY andam juntas");
  else avisos.push("EvoGo pulada: sem EVOGO_URL e EVOGO_ADMIN_KEY.");

  let evolution = null;
  if (env.EVOLUTION_URL && env.EVOLUTION_KEY) evolution = urlBase("EVOLUTION_URL", env.EVOLUTION_URL);
  else if (env.EVOLUTION_URL || env.EVOLUTION_KEY) throw new ErroConfig("EVOLUTION_URL e EVOLUTION_KEY andam juntas");
  else avisos.push("Evolution pulada: sem EVOLUTION_URL e EVOLUTION_KEY.");

  let global = null;
  if (env.EVOGO_GLOBAL_WEBHOOK) {
    urlBase("EVOGO_GLOBAL_WEBHOOK", env.EVOGO_GLOBAL_WEBHOOK);
    global = { url: urlReduzida(env.EVOGO_GLOBAL_WEBHOOK), sistema: sistemaDoHost(env.EVOGO_GLOBAL_WEBHOOK, gos, grupos) };
  } else {
    avisos.push("URL global da EvoGo não informada (EVOGO_GLOBAL_WEBHOOK): copie WEBHOOK_URL do serviço no Easypanel.");
  }
  if (!gos.length && !grupos.length) avisos.push("Sem GOS_WEBHOOK_HOSTS e GRUPOS_WEBHOOK_HOSTS: todo webhook sai como desconhecido.");

  if (evogo) linhas.push(...(await lerEvogo(evogo, env.EVOGO_ADMIN_KEY, gos, grupos)));
  if (evolution) linhas.push(...(await lerEvolution(evolution, env.EVOLUTION_KEY, gos, grupos)));
  return { avisos, global, linhas };
}

function celula(v) {
  return String(v ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
}

export function tabela(res) {
  const out = [];
  for (const a of res.avisos) out.push(`AVISO: ${a}`);
  if (res.avisos.length) out.push("");
  out.push("| servidor | instância | final | conectado | webhook da instância | sistema | eventos | observação |");
  out.push("|---|---|---|---|---|---|---|---|");
  for (const l of res.linhas) {
    const con = l.conectado === true ? "sim" : l.conectado === false ? "não" : "";
    out.push(`| ${[l.servidor, l.instancia, l.final, con, l.webhook, l.sistema, l.eventos, l.observacao].map(celula).join(" | ")} |`);
  }
  out.push("");
  out.push(res.global
    ? `URL global da EvoGo: ${res.global.url} | quem recebe: ${res.global.sistema}`
    : "URL global da EvoGo: não informada | quem recebe: desconhecido");
  return out.join("\n");
}

async function main() {
  try {
    const res = await inventario(process.env);
    console.log(process.argv.includes("--json") ? JSON.stringify(res, null, 2) : tabela(res));
    process.exit(0);
  } catch (e) {
    if (e instanceof ErroConfig) {
      console.error(`ERRO de configuração: ${e.message}`);
      process.exit(2);
    }
    console.error("ERRO inesperado ao montar o inventário.");
    process.exit(0);
  }
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
