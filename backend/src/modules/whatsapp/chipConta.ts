/**
 * V3.2-b/V3.2-c: liga cada chip de cliente a uma conta `channel_accounts` do WhatsApp e a fila à conta do chip.
 * Só SQL cru (o cliente Prisma gerado ainda não tem as colunas da V3.2). Não chama EvoGo nem Evolution.
 * Sem env.ts nem services/db.ts: quem chama passa o PrismaClient (o script só precisa de DATABASE_URL).
 *
 * Dois caminhos separados:
 *   - contarTudo: só leitura (SELECT em transação READ ONLY curta por lote). Diz o que seria ligado; não grava nem trava linha.
 *   - aplicarTudo: grava. Cada chip numa transação curta própria e cada lote da fila/dos chips sem cliente na sua,
 *     todas com SET LOCAL lock_timeout = '3s'. Pausa entre lotes vem de quem chama (opts.pausar; o script dá 200 ms).
 *     Trava esgotada conta em "travados" e segue.
 * Idempotente: só lê e grava linha com channel_account_id nulo (chip) ou scope nulo (chip sem cliente).
 * D111 provisória (b): chip sem cliente fica AGENCY_SHARED, sem conta.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient, Prisma } from "@prisma/client";
import { GATEWAY_KEY, resolveGatewayConfigCom, type EnvGateway } from "./gatewayConfig.js";

export const MIGRACAO_V32 = "20261215140000_v3_2_canal_do_chip";
export const LOTE_PADRAO = 1000;
export const LOTE_MAXIMO = 10_000;
export const LOCK_TIMEOUT = "3s";

type Sql = PrismaClient | Prisma.TransactionClient;
export type Provedor = "evogo" | "evolution";

/** Evolution do ambiente lida direto de process.env (sem dotenv e sem exigir JWT/cookie). */
export const envGatewayDoProcesso = (): EnvGateway => ({ url: process.env.EVOLUTION_API_URL, key: process.env.EVOLUTION_API_KEY });

/** Provedor do chip pela configuração da organização (ou a Evolution do ambiente). Nunca cloud_api. */
export function provedorDoChip(cfg: unknown, instanceKey: string, envCfg: EnvGateway = envGatewayDoProcesso()): Provedor | null {
  const temCfg = !!cfg && typeof cfg === "object" && Object.keys(cfg).length > 0;
  // parseGatewayConfig trata provider desconhecido como evogo; aqui ele não vira provedor.
  if (temCfg) {
    const bruto = (cfg as Record<string, unknown>).provider;
    if (bruto !== undefined && bruto !== "evogo" && bruto !== "evolution") return null;
  }
  const c = resolveGatewayConfigCom(temCfg ? cfg : null, envCfg);
  if (!c) return null;
  if (c.provider === "evolution") return "evolution";
  return c.instanceKey && c.instanceKey === instanceKey ? "evogo" : null;
}

const final4 = (phone: string | null) => (phone ? phone.replace(/\D/g, "").slice(-4) : "");
const tamanho = (lote?: number) => (lote && Number.isInteger(lote) && lote > 0 ? Math.min(lote, LOTE_MAXIMO) : LOTE_PADRAO);

/** Código SQLSTATE do erro do Postgres, como o Prisma entrega no SQL cru (P2010 com meta.code) ou direto. */
export function codigoPg(e: unknown): string | null {
  const o = e as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null;
  if (!o || typeof o !== "object") return null;
  if (typeof o.meta?.code === "string") return o.meta.code;
  // P1xxx..P6xxx são códigos do Prisma, não SQLSTATE (do Postgres só P0xxx, do PL/pgSQL).
  if (typeof o.code === "string" && /^[0-9A-Z]{5}$/.test(o.code) && !/^P[1-9]/.test(o.code)) return o.code;
  const m = typeof o.message === "string" ? /Code: `([0-9A-Z]{5})`/.exec(o.message) : null;
  return m ? m[1] : null;
}

/** Transação curta de escrita, com lock_timeout para nunca ficar presa atrás do app. */
function escrever<R>(db: PrismaClient, f: (tx: Prisma.TransactionClient) => Promise<R>): Promise<R> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
      return f(tx);
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
}

/** Transação só de leitura e curta: o Postgres recusa qualquer escrita dentro dela. */
function ler<R>(db: PrismaClient, f: (tx: Prisma.TransactionClient) => Promise<R>): Promise<R> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '60s'");
      return f(tx);
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}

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
  lote?: number;
  envCfg?: EnvGateway;
  /**
   * Pausa entre lotes de escrita, dada por quem chama (o script CLI usa 200 ms). Fica fora daqui porque timer em
   * backend/src só entra com runTick/beatFail ou ok do coordenador (utils/timerInventory.test.ts). Sem ela, sem pausa.
   */
  pausar?: () => Promise<void>;
  /** Só para teste: roda logo antes do INSERT da conta nova (simula outro processo criando a mesma conta). */
  antesDeCriarConta?: (instanceKey: string) => Promise<void>;
}

export interface ResultadoChips {
  ligados: number;
  contasCriadas: number;
  contasReaproveitadas: number;
  colisoes: number;
  colisoesNovas: number;
  provedorDesconhecido: number;
  clienteInexistente: number;
  /** Outro processo mexeu no chip ou criou a conta no meio duas vezes: rode de novo. */
  corrida: number;
  /** A trava não saiu em LOCK_TIMEOUT: nada gravado nesse chip ou lote; rode de novo. */
  travados: number;
  /** 23505 na conta (outro processo criou a mesma) resolvido relendo a conta. */
  corridasResolvidas: number;
  semClienteMarcados: number;
  semClienteSemOrganizacao: number;
  lotes: number;
}

export interface ResultadoFila {
  ligadas: number;
  outroCliente: number;
  travadas: number;
  porLote: number[];
}

type ChipPendente = { id: string; instance_key: string; client_id: string; org: string | null };

/** Lote de chips de cliente ainda sem conta, por id (keyset). */
function chipsPendentes(db: Sql, cursor: string, lote: number): Promise<ChipPendente[]> {
  return db.$queryRaw<ChipPendente[]>`
    SELECT i.id, i.instance_key, i.client_id, c.organization_id AS org
    FROM whatsapp_instances i LEFT JOIN clients c ON c.id = i.client_id
    WHERE i.client_id IS NOT NULL AND i.channel_account_id IS NULL AND i.id > ${cursor}
    ORDER BY i.id LIMIT ${lote}`;
}

type ContaAtiva = { id: string; client_id: string | null; chip_id: string | null };

function contaAtiva(tx: Sql, instanceKey: string, travar: boolean): Promise<ContaAtiva[]> {
  return travar
    ? tx.$queryRaw<ContaAtiva[]>`
        SELECT a.id, a.client_id, (SELECT i.id FROM whatsapp_instances i WHERE i.channel_account_id = a.id LIMIT 1) AS chip_id
        FROM channel_accounts a
        WHERE a.channel = 'whatsapp' AND a.external_id = ${instanceKey} AND a.status = 'active'
        FOR UPDATE OF a`
    : tx.$queryRaw<ContaAtiva[]>`
        SELECT a.id, a.client_id, (SELECT i.id FROM whatsapp_instances i WHERE i.channel_account_id = a.id LIMIT 1) AS chip_id
        FROM channel_accounts a
        WHERE a.channel = 'whatsapp' AND a.external_id = ${instanceKey} AND a.status = 'active'`;
}

const ehColisao = (a: ContaAtiva, chip: { id: string; client_id: string }) =>
  a.client_id !== chip.client_id || (!!a.chip_id && a.chip_id !== chip.id);

const idsColisao = (a: ContaAtiva, chipId: string) => [chipId, a.id, ...(a.chip_id ? [a.chip_id] : [])];

// ---------------------------------------------------------------------------------------------
// Só contagem (padrão do script): SELECT em transação READ ONLY curta por lote. Nada gravado, nenhuma trava de linha.
// ---------------------------------------------------------------------------------------------

export interface ContagemChips {
  /** Seriam ligados (conta nova + conta reaproveitada). */
  ligariam: number;
  contasNovas: number;
  contasReaproveitadas: number;
  colisoes: number;
  /** Colisões sem linha aberta em migration_conflicts (seriam registradas). */
  colisoesNovas: number;
  provedorDesconhecido: number;
  clienteInexistente: number;
  /** Chips sem cliente que seriam marcados AGENCY_SHARED. */
  semClienteAMarcar: number;
  semClienteSemOrganizacao: number;
  lotes: number;
}

export interface ContagemFila {
  /** Linhas da fila que seriam ligadas à conta do chip (inclui chips que esta rodada ligaria). */
  ligariam: number;
  outroCliente: number;
  porLote: number[];
}

export async function contarTudo(db: PrismaClient, opts: OpcoesLote = {}): Promise<{ chips: ContagemChips; fila: ContagemFila }> {
  const lote = tamanho(opts.lote);
  const envCfg = opts.envCfg ?? envGatewayDoProcesso();
  const r: ContagemChips = {
    ligariam: 0,
    contasNovas: 0,
    contasReaproveitadas: 0,
    colisoes: 0,
    colisoesNovas: 0,
    provedorDesconhecido: 0,
    clienteInexistente: 0,
    semClienteAMarcar: 0,
    semClienteSemOrganizacao: 0,
    lotes: 0,
  };
  const cfgs = await ler(db, configsPorOrg);
  // Chips que esta rodada ligaria: a fila deles também conta. instance_key é único em whatsapp_instances.
  const ligaveis: string[] = [];
  let cursor = "";
  for (;;) {
    const chips = await ler(db, (tx) => chipsPendentes(tx, cursor, lote));
    if (!chips.length) break;
    r.lotes++;
    cursor = chips[chips.length - 1].id;
    await ler(db, async (tx) => {
      for (const c of chips) {
        if (!c.org) {
          r.clienteInexistente++;
          continue;
        }
        const [a] = await contaAtiva(tx, c.instance_key, false);
        if (a && ehColisao(a, c)) {
          r.colisoes++;
          const [{ aberta }] = await tx.$queryRaw<Array<{ aberta: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM migration_conflicts
              WHERE migracao = ${MIGRACAO_V32} AND tabela = 'whatsapp_instances' AND chave = ${c.instance_key} AND resolved_at IS NULL) AS aberta`;
          if (!aberta) r.colisoesNovas++;
          continue;
        }
        r.ligariam++;
        if (a) r.contasReaproveitadas++;
        else r.contasNovas++;
        if (!provedorDoChip(cfgs.get(c.org), c.instance_key, envCfg)) r.provedorDesconhecido++;
        ligaveis.push(c.id);
      }
    });
    if (chips.length < lote) break;
  }

  const [{ n: semCli }] = await ler(db, (tx) => tx.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM whatsapp_instances WHERE client_id IS NULL AND scope IS NULL AND channel_account_id IS NULL`);
  r.semClienteAMarcar = Number(semCli);
  if (r.semClienteAMarcar && !(await ler(db, orgUnica))) r.semClienteSemOrganizacao = r.semClienteAMarcar;

  const fila: ContagemFila = { ligariam: 0, outroCliente: 0, porLote: [] };
  cursor = "";
  for (;;) {
    const linhas = await ler(db, (tx) => tx.$queryRaw<Array<{ id: string; mesmo: boolean }>>`
      SELECT o.id, (o.client_id = i.client_id) AS mesmo
      FROM whatsapp_outbox o JOIN whatsapp_instances i ON i.instance_key = o.instance_key
      WHERE o.channel_account_id IS NULL AND (i.channel_account_id IS NOT NULL OR i.id = ANY(${ligaveis}::text[]))
        AND o.id > ${cursor}
      ORDER BY o.id LIMIT ${lote}`);
    if (!linhas.length) break;
    cursor = linhas[linhas.length - 1].id;
    const n = linhas.filter((x) => x.mesmo).length;
    fila.porLote.push(n);
    fila.ligariam += n;
    fila.outroCliente += linhas.length - n;
    if (linhas.length < lote) break;
  }
  return { chips: r, fila };
}

// ---------------------------------------------------------------------------------------------
// Gravação (--aplicar): transações curtas, lock_timeout, pausa entre lotes.
// ---------------------------------------------------------------------------------------------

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
  tx: Prisma.TransactionClient,
  chip: { id: string; instance_key: string; client_id: string; org: string },
  provedor: Provedor | null,
  antesDeCriarConta: OpcoesLote["antesDeCriarConta"],
): Promise<Desfecho> {
  const [a] = await contaAtiva(tx, chip.instance_key, true);
  let contaId: string;
  let nova = false;
  if (a) {
    if (ehColisao(a, chip)) return (await gravarColisao(tx, chip.instance_key, idsColisao(a, chip.id))) ? "colisao-nova" : "colisao";
    contaId = a.id;
  } else {
    contaId = randomUUID();
    nova = true;
    if (antesDeCriarConta) await antesDeCriarConta(chip.instance_key);
    // Sem linha para travar: outro processo pode criar a mesma conta ativa agora (23505, tratado por quem chama).
    await tx.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${contaId}, 'whatsapp', ${chip.instance_key}, ${chip.client_id}, ${chip.org}, 'CLIENT', 'nenhum', ${provedor ?? "chip"})`;
  }
  const n = await tx.$executeRaw`
    UPDATE whatsapp_instances
    SET channel_account_id = ${contaId}, provider = ${provedor}, scope = 'CLIENT', organization_id = ${chip.org}
    WHERE id = ${chip.id} AND client_id = ${chip.client_id} AND channel_account_id IS NULL`;
  // Outro processo ligou ou mudou o chip antes: desfaz a transação (inclusive a conta criada aqui).
  if (n === 0) throw new Corrida();
  return nova ? "ligado-novo" : "ligado-reaproveitado";
}

/**
 * Um chip, numa transação curta. 23505 na conta = outro processo criou a mesma conta ativa entre o SELECT e o INSERT:
 * a transação já foi desfeita; tenta uma vez de novo (agora o SELECT acha a conta e reaproveita ou registra colisão).
 */
async function ligarComRetentativa(
  db: PrismaClient,
  chip: { id: string; instance_key: string; client_id: string; org: string },
  provedor: Provedor | null,
  opts: OpcoesLote,
): Promise<{ d: Desfecho | "travado"; retentou: boolean }> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      const d = await escrever(db, (tx) => ligarUm(tx, chip, provedor, tentativa === 0 ? opts.antesDeCriarConta : undefined));
      return { d, retentou: tentativa > 0 };
    } catch (e) {
      if (e instanceof Corrida) return { d: "corrida", retentou: tentativa > 0 };
      const cod = codigoPg(e);
      if (cod === "55P03") return { d: "travado", retentou: tentativa > 0 };
      if (cod === "23505") {
        if (tentativa === 0) continue;
        return { d: "corrida", retentou: true };
      }
      throw e;
    }
  }
}

export async function aplicarChips(db: PrismaClient, opts: OpcoesLote = {}): Promise<ResultadoChips> {
  const lote = tamanho(opts.lote);
  const pausar = opts.pausar ?? (async () => {});
  const envCfg = opts.envCfg ?? envGatewayDoProcesso();
  const r: ResultadoChips = {
    ligados: 0,
    contasCriadas: 0,
    contasReaproveitadas: 0,
    colisoes: 0,
    colisoesNovas: 0,
    provedorDesconhecido: 0,
    clienteInexistente: 0,
    corrida: 0,
    travados: 0,
    corridasResolvidas: 0,
    semClienteMarcados: 0,
    semClienteSemOrganizacao: 0,
    lotes: 0,
  };
  const cfgs = await configsPorOrg(db);
  let cursor = "";
  for (;;) {
    const chips = await chipsPendentes(db, cursor, lote);
    if (!chips.length) break;
    if (r.lotes++) await pausar();
    cursor = chips[chips.length - 1].id;
    for (const c of chips) {
      if (!c.org) {
        r.clienteInexistente++;
        continue;
      }
      const provedor = provedorDoChip(cfgs.get(c.org), c.instance_key, envCfg);
      const { d, retentou } = await ligarComRetentativa(db, { ...c, org: c.org }, provedor, opts);
      if (d === "corrida") r.corrida++;
      else if (d === "travado") r.travados++;
      else {
        if (retentou) r.corridasResolvidas++;
        if (d === "colisao" || d === "colisao-nova") {
          r.colisoes++;
          if (d === "colisao-nova") r.colisoesNovas++;
        } else {
          r.ligados++;
          if (d === "ligado-novo") r.contasCriadas++;
          else r.contasReaproveitadas++;
          if (!provedor) r.provedorDesconhecido++;
        }
      }
    }
    if (chips.length < lote) break;
  }

  // D111 (b): chip sem cliente fica compartilhado, sem conta. Seleção por keyset; o fim vem da seleção, não do UPDATE.
  const org = await orgUnica(db);
  cursor = "";
  for (;;) {
    const ids = await db.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM whatsapp_instances
      WHERE client_id IS NULL AND scope IS NULL AND channel_account_id IS NULL AND id > ${cursor}
      ORDER BY id LIMIT ${lote}`;
    if (!ids.length) break;
    if (r.lotes++) await pausar();
    cursor = ids[ids.length - 1].id;
    const alvo = ids.map((x) => x.id);
    try {
      const n = await escrever(db, (tx) => tx.$executeRaw`
        UPDATE whatsapp_instances SET scope = 'AGENCY_SHARED', organization_id = ${org}
        WHERE id = ANY(${alvo}::text[]) AND client_id IS NULL AND scope IS NULL AND channel_account_id IS NULL`);
      r.semClienteMarcados += n;
      if (!org) r.semClienteSemOrganizacao += n;
    } catch (e) {
      if (codigoPg(e) !== "55P03") throw e;
      r.travados += alvo.length;
    }
    if (ids.length < lote) break;
  }
  return r;
}

/** Liga a fila à conta do chip pelo instance_key, em lotes por id. Linha sem instance_key fica nula. */
export async function aplicarFila(db: PrismaClient, opts: OpcoesLote = {}): Promise<ResultadoFila> {
  const lote = tamanho(opts.lote);
  const pausar = opts.pausar ?? (async () => {});
  const r: ResultadoFila = { ligadas: 0, outroCliente: 0, travadas: 0, porLote: [] };
  let cursor = "";
  for (;;) {
    const ids = await db.$queryRaw<Array<{ id: string; mesmo: boolean }>>`
      SELECT o.id, (o.client_id = i.client_id) AS mesmo
      FROM whatsapp_outbox o JOIN whatsapp_instances i ON i.instance_key = o.instance_key
      WHERE o.channel_account_id IS NULL AND i.channel_account_id IS NOT NULL AND o.id > ${cursor}
      ORDER BY o.id LIMIT ${lote}`;
    if (!ids.length) break;
    if (r.porLote.length) await pausar();
    cursor = ids[ids.length - 1].id;
    const alvo = ids.filter((x) => x.mesmo).map((x) => x.id);
    r.outroCliente += ids.length - alvo.length;
    // Linha de outro cliente fica nula: conta de um cliente nunca vai para a fila de outro.
    let n = 0;
    if (alvo.length) {
      try {
        n = await escrever(db, (tx) => tx.$executeRaw`
          UPDATE whatsapp_outbox o SET channel_account_id = i.channel_account_id
          FROM whatsapp_instances i
          WHERE o.id = ANY(${alvo}::text[]) AND o.instance_key = i.instance_key
            AND o.client_id = i.client_id AND o.channel_account_id IS NULL AND i.channel_account_id IS NOT NULL`);
      } catch (e) {
        if (codigoPg(e) !== "55P03") throw e;
        r.travadas += alvo.length;
      }
    }
    r.porLote.push(n);
    r.ligadas += n;
    if (ids.length < lote) break;
  }
  return r;
}

/** Chips e depois fila, gravando. */
export async function aplicarTudo(db: PrismaClient, opts: OpcoesLote = {}): Promise<{ chips: ResultadoChips; fila: ResultadoFila }> {
  const chips = await aplicarChips(db, opts);
  const fila = await aplicarFila(db, opts);
  return { chips, fila };
}
