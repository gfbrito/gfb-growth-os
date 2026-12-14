/**
 * V3.2-b: liga cada chip de cliente a uma conta `channel_accounts` do WhatsApp e a fila à conta do chip.
 * Só SQL cru (o cliente Prisma gerado ainda não tem as colunas da V3.2). Não chama EvoGo nem Evolution.
 * Idempotente: só lê e grava linha com channel_account_id nulo (chip) ou scope nulo (chip sem cliente).
 * D111 provisória (b): chip sem cliente fica AGENCY_SHARED, sem conta.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient, Prisma } from "@prisma/client";
import { GATEWAY_KEY, resolveGatewayConfig } from "./gateway.js";

export const MIGRACAO_V32 = "20261215140000_v3_2_canal_do_chip";
export const LOTE_PADRAO = 1000;

type Sql = PrismaClient | Prisma.TransactionClient;
type EnvGateway = { url?: string; key?: string };
export type Provedor = "evogo" | "evolution";

/** Provedor do chip pela configuração da organização (ou a Evolution do ambiente). Nunca cloud_api. */
export function provedorDoChip(cfg: unknown, instanceKey: string, envCfg?: EnvGateway): Provedor | null {
  const temCfg = !!cfg && typeof cfg === "object" && Object.keys(cfg).length > 0;
  // parseGatewayConfig trata provider desconhecido como evogo; aqui ele não vira provedor.
  if (temCfg) {
    const bruto = (cfg as Record<string, unknown>).provider;
    if (bruto !== undefined && bruto !== "evogo" && bruto !== "evolution") return null;
  }
  const c = envCfg ? resolveGatewayConfig(temCfg ? cfg : null, envCfg) : resolveGatewayConfig(temCfg ? cfg : null);
  if (!c) return null;
  if (c.provider === "evolution") return "evolution";
  return c.instanceKey && c.instanceKey === instanceKey ? "evogo" : null;
}

const final4 = (phone: string | null) => (phone ? phone.replace(/\D/g, "").slice(-4) : "");

async function configsPorOrg(db: Sql): Promise<Map<string, unknown>> {
  const linhas = await db.$queryRaw<Array<{ organization_id: string; value: unknown }>>`
    SELECT organization_id, value FROM app_settings WHERE key = ${GATEWAY_KEY}`;
  return new Map(linhas.map((l) => [l.organization_id, l.value]));
}

/** Organização única do banco; com zero ou mais de uma, null. */
async function orgUnica(db: Sql): Promise<string | null> {
  const orgs = await db.$queryRaw<Array<{ id: string }>>`SELECT id FROM organizations ORDER BY id LIMIT 2`;
  return orgs.length === 1 ? orgs[0].id : null;
}

export interface RelatorioChips {
  total: number;
  comCliente: number;
  semCliente: number;
  jaLigado: number;
  provedorDesconhecido: number;
  /** Organização que o chip sem cliente recebe; null quando há mais de uma no banco */
  organizacaoDosSemCliente: string | null;
  chipsSemCliente: Array<{ id: string; instanceKey: string; final: string }>;
}

/** Só leitura. Sem telefone, nome ou token: no máximo os 4 últimos dígitos. */
export async function relatorioChips(db: Sql, envCfg?: EnvGateway): Promise<RelatorioChips> {
  const chips = await db.$queryRaw<
    Array<{ id: string; instance_key: string; phone: string | null; client_id: string | null; channel_account_id: string | null; org: string | null }>
  >`SELECT i.id, i.instance_key, i.phone, i.client_id, i.channel_account_id, c.organization_id AS org
    FROM whatsapp_instances i LEFT JOIN clients c ON c.id = i.client_id ORDER BY i.id`;
  const cfgs = await configsPorOrg(db);
  const r: RelatorioChips = {
    total: chips.length,
    comCliente: 0,
    semCliente: 0,
    jaLigado: 0,
    provedorDesconhecido: 0,
    organizacaoDosSemCliente: await orgUnica(db),
    chipsSemCliente: [],
  };
  for (const c of chips) {
    if (c.channel_account_id) r.jaLigado++;
    if (!c.client_id) {
      r.semCliente++;
      r.chipsSemCliente.push({ id: c.id, instanceKey: c.instance_key, final: final4(c.phone) });
      continue;
    }
    r.comCliente++;
    if (!c.org || !provedorDoChip(cfgs.get(c.org), c.instance_key, envCfg)) r.provedorDesconhecido++;
  }
  return r;
}

export interface OpcoesLote {
  dryRun?: boolean;
  lote?: number;
  envCfg?: EnvGateway;
}

class Desfazer extends Error {}
type Passo = <R>(f: (tx: Sql) => Promise<R>) => Promise<R>;

/** dryRun: tudo numa transação desfeita no fim. Sem dryRun, cada passo pequeno na sua transação. */
async function rodar<T>(db: PrismaClient, dryRun: boolean, fn: (sql: Sql, passo: Passo) => Promise<T>): Promise<T> {
  if (!dryRun) return fn(db, (f) => db.$transaction((tx) => f(tx)));
  let res!: T;
  try {
    await db.$transaction(
      async (tx) => {
        res = await fn(tx, (f) => f(tx));
        throw new Desfazer();
      },
      { timeout: 10 * 60_000, maxWait: 30_000 },
    );
  } catch (e) {
    if (!(e instanceof Desfazer)) throw e;
  }
  return res;
}

const tamanho = (lote?: number) => (lote && Number.isInteger(lote) && lote > 0 ? lote : LOTE_PADRAO);

export interface ResultadoChips {
  ligados: number;
  contasCriadas: number;
  contasReaproveitadas: number;
  colisoes: number;
  colisoesNovas: number;
  provedorDesconhecido: number;
  clienteInexistente: number;
  corrida: number;
  semClienteMarcados: number;
  semClienteSemOrganizacao: number;
  lotes: number;
}

type Desfecho = "ligado-novo" | "ligado-reaproveitado" | "colisao" | "colisao-nova" | "corrida";

class Corrida extends Error {}

async function gravarColisao(tx: Sql, instanceKey: string, ids: string[]): Promise<boolean> {
  const n = await tx.$executeRaw`
    INSERT INTO migration_conflicts (migracao, tabela, chave, ids)
    SELECT ${MIGRACAO_V32}, 'whatsapp_instances', ${instanceKey}, ${ids}::text[]
    WHERE NOT EXISTS (
      SELECT 1 FROM migration_conflicts
      WHERE migracao = ${MIGRACAO_V32} AND tabela = 'whatsapp_instances' AND chave = ${instanceKey} AND resolved_at IS NULL)`;
  return n > 0;
}

async function ligarUm(
  tx: Sql,
  chip: { id: string; instance_key: string; client_id: string; org: string },
  provedor: Provedor | null,
  dryRun: boolean,
): Promise<Desfecho> {
  const contas = await tx.$queryRaw<Array<{ id: string; client_id: string | null; chip_id: string | null }>>`
    SELECT a.id, a.client_id, (SELECT i.id FROM whatsapp_instances i WHERE i.channel_account_id = a.id LIMIT 1) AS chip_id
    FROM channel_accounts a
    WHERE a.channel = 'whatsapp' AND a.external_id = ${chip.instance_key} AND a.status = 'active'
    FOR UPDATE OF a`;
  let contaId: string;
  let nova = false;
  if (contas.length) {
    const a = contas[0];
    if (a.client_id !== chip.client_id || (a.chip_id && a.chip_id !== chip.id)) {
      const ids = [chip.id, a.id, ...(a.chip_id ? [a.chip_id] : [])];
      return (await gravarColisao(tx, chip.instance_key, ids)) ? "colisao-nova" : "colisao";
    }
    contaId = a.id;
  } else {
    contaId = randomUUID();
    nova = true;
    await tx.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${contaId}, 'whatsapp', ${chip.instance_key}, ${chip.client_id}, ${chip.org}, 'CLIENT', 'nenhum', ${provedor ?? "chip"})`;
  }
  const n = await tx.$executeRaw`
    UPDATE whatsapp_instances
    SET channel_account_id = ${contaId}, provider = ${provedor}, scope = 'CLIENT', organization_id = ${chip.org}
    WHERE id = ${chip.id} AND client_id = ${chip.client_id} AND channel_account_id IS NULL`;
  if (n === 0) {
    // Outro processo ligou antes: desfaz a conta criada aqui.
    if (!dryRun) throw new Corrida();
    return "corrida";
  }
  return nova ? "ligado-novo" : "ligado-reaproveitado";
}

export function ligarChips(db: PrismaClient, opts: OpcoesLote = {}): Promise<ResultadoChips> {
  return rodar(db, !!opts.dryRun, (sql, passo) => chipsEm(sql, passo, opts));
}

async function chipsEm(sql: Sql, passo: Passo, opts: OpcoesLote): Promise<ResultadoChips> {
  const lote = tamanho(opts.lote);
  const dryRun = !!opts.dryRun;
  const r: ResultadoChips = {
    ligados: 0,
    contasCriadas: 0,
    contasReaproveitadas: 0,
    colisoes: 0,
    colisoesNovas: 0,
    provedorDesconhecido: 0,
    clienteInexistente: 0,
    corrida: 0,
    semClienteMarcados: 0,
    semClienteSemOrganizacao: 0,
    lotes: 0,
  };
  const cfgs = await configsPorOrg(sql);
  let cursor = "";
  for (;;) {
    const chips = await sql.$queryRaw<Array<{ id: string; instance_key: string; client_id: string; org: string | null }>>`
      SELECT i.id, i.instance_key, i.client_id, c.organization_id AS org
      FROM whatsapp_instances i LEFT JOIN clients c ON c.id = i.client_id
      WHERE i.client_id IS NOT NULL AND i.channel_account_id IS NULL AND i.id > ${cursor}
      ORDER BY i.id LIMIT ${lote}`;
    if (!chips.length) break;
    r.lotes++;
    cursor = chips[chips.length - 1].id;
    for (const c of chips) {
      if (!c.org) {
        r.clienteInexistente++;
        continue;
      }
      const provedor = provedorDoChip(cfgs.get(c.org), c.instance_key, opts.envCfg);
      let d: Desfecho;
      try {
        d = await passo((tx) => ligarUm(tx, { ...c, org: c.org! }, provedor, dryRun));
      } catch (e) {
        if (!(e instanceof Corrida)) throw e;
        d = "corrida";
      }
      if (d === "corrida") r.corrida++;
      else if (d === "colisao" || d === "colisao-nova") {
        r.colisoes++;
        if (d === "colisao-nova") r.colisoesNovas++;
      } else {
        r.ligados++;
        if (d === "ligado-novo") r.contasCriadas++;
        else r.contasReaproveitadas++;
        if (!provedor) r.provedorDesconhecido++;
      }
    }
    if (chips.length < lote) break;
  }

  // D111 (b): chip sem cliente fica compartilhado, sem conta.
  const org = await orgUnica(sql);
  for (;;) {
    const n = await sql.$executeRaw`
      UPDATE whatsapp_instances SET scope = 'AGENCY_SHARED', organization_id = ${org}
      WHERE id IN (
        SELECT id FROM whatsapp_instances
        WHERE client_id IS NULL AND scope IS NULL AND channel_account_id IS NULL
        ORDER BY id LIMIT ${lote})
        AND client_id IS NULL AND scope IS NULL`;
    if (n === 0) break;
    r.lotes++;
    r.semClienteMarcados += n;
    if (!org) r.semClienteSemOrganizacao += n;
    if (n < lote) break;
  }
  return r;
}

export interface ResultadoFila {
  ligadas: number;
  outroCliente: number;
  porLote: number[];
}

/** Liga a fila à conta do chip pelo instance_key, em lotes por id. Linha sem instance_key fica nula. */
export function ligarFila(db: PrismaClient, opts: OpcoesLote = {}): Promise<ResultadoFila> {
  return rodar(db, !!opts.dryRun, (sql) => filaEm(sql, opts));
}

async function filaEm(sql: Sql, opts: OpcoesLote): Promise<ResultadoFila> {
  const lote = tamanho(opts.lote);
  const r: ResultadoFila = { ligadas: 0, outroCliente: 0, porLote: [] };
  let cursor = "";
  for (;;) {
    const ids = await sql.$queryRaw<Array<{ id: string; mesmo: boolean }>>`
      SELECT o.id, (o.client_id = i.client_id) AS mesmo
      FROM whatsapp_outbox o JOIN whatsapp_instances i ON i.instance_key = o.instance_key
      WHERE o.channel_account_id IS NULL AND i.channel_account_id IS NOT NULL AND o.id > ${cursor}
      ORDER BY o.id LIMIT ${lote}`;
    if (!ids.length) break;
    cursor = ids[ids.length - 1].id;
    const alvo = ids.filter((x) => x.mesmo).map((x) => x.id);
    r.outroCliente += ids.length - alvo.length;
    // Linha de outro cliente fica nula: conta de um cliente nunca vai para a fila de outro.
    const n = alvo.length
      ? await sql.$executeRaw`
          UPDATE whatsapp_outbox o SET channel_account_id = i.channel_account_id
          FROM whatsapp_instances i
          WHERE o.id = ANY(${alvo}::text[]) AND o.instance_key = i.instance_key
            AND o.client_id = i.client_id AND o.channel_account_id IS NULL AND i.channel_account_id IS NOT NULL`
      : 0;
    r.porLote.push(n);
    r.ligadas += n;
    if (ids.length < lote) break;
  }
  return r;
}

/** Chips e depois fila. No dryRun os dois na mesma transação desfeita: a fila conta o que os chips ligariam. */
export function ligarTudo(db: PrismaClient, opts: OpcoesLote = {}): Promise<{ chips: ResultadoChips; fila: ResultadoFila }> {
  return rodar(db, !!opts.dryRun, async (sql, passo) => ({ chips: await chipsEm(sql, passo, opts), fila: await filaEm(sql, opts) }));
}
