/**
 * 4.8: teto por dia do fluxo e do chip para o motor no WhatsApp, atrás de AUTOMATION_DAILY_CAPS_ENABLED
 * (ausente = nada muda). Sem migração: o teto do fluxo e o contador ficam em app_settings da organização,
 * no mesmo desenho do teto do número mestre (channels/masterCap.ts).
 *
 * - Teto do fluxo: `automations.flow.cap:<flowId>` = { dailyCap }, escrito na publicação; nunca vale acima
 *   do teto do chip (`whatsapp_instances.daily_send_cap`). Sem valor gravado, vale o teto do chip.
 * - Contador: `automations.flow.count:<flowId>` = { dia, n }. Uma linha por fluxo; o dia vira à meia-noite
 *   de Brasília (a organização não tem fuso próprio no banco; ver o relatório da 4.8).
 * - Reserva: um INSERT ... ON CONFLICT DO UPDATE com a condição do teto (sem ler e depois gravar), na mesma
 *   transação do passo que grava a linha da fila: se o passo volta, a vaga volta junto.
 * - Teto atingido: nenhum passo e nenhuma linha; a execução fica `esperando` até 08:05 do dia seguinte e,
 *   ao voltar, decide o mesmo nó de novo (nada perdido, nada repetido).
 * - Teto do chip: o contador atômico continua no portão da fila (sendGate.reserveSlot). Aqui o motor só
 *   confere, antes de gravar a linha, se o chip já bateu o teto de hoje; se bateu, a execução espera igual.
 * - Devolução: o passo que reservou leva `effect.tetoFluxo.dia`. Linha cancelada antes de sair (parada da
 *   4.7, cancelamento por contato) ou passo que falhou (NOT_SENT, FAILED, SKIPPED, CANCELED) devolve 1 vaga
 *   daquele dia, uma vez só, sem passar de zero.
 * Sem relógio e sem import do banco aqui: quem chama passa `agora` e a transação.
 */

export function tetosDiariosOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTOMATION_DAILY_CAPS_ENABLED === "1";
}

export const CHAVE_TETO_FLUXO = "automations.flow.cap:";
export const CHAVE_CONTADOR_FLUXO = "automations.flow.count:";
/** Mesmo máximo do teto do chip (whatsapp/chipCap.ts TETO_MAX). */
export const TETO_FLUXO_MAX = 1000;

export const MSG_TETO_FLUXO_INVALIDO = "O limite por dia da automação vai de 1 a 1000 mensagens.";
export const MSG_TETO_FLUXO_PAPEL = "Só o dono ou um administrador da agência muda o limite por dia da automação.";

export const chaveTetoFluxo = (flowId: string) => `${CHAVE_TETO_FLUXO}${flowId}`;
export const chaveContadorFluxo = (flowId: string) => `${CHAVE_CONTADOR_FLUXO}${flowId}`;

/** 4.9: com AUTOMATION_CONDITIONS_V2_ENABLED o texto traz a hora real de volta (08:05); desligada, "às 08h" como antes. */
const horaVolta = () => (process.env.AUTOMATION_CONDITIONS_V2_ENABLED === "1" ? "às 08:05" : "às 08h");

/** Motivo gravado na execução (automation_runs.reason) quando o teto do fluxo segura o envio. */
export function motivoTetoFluxo(teto: number): string {
  return `segurada: limite do dia da automação atingido (${teto} mensagens); volta amanhã ${horaVolta()}`;
}
/** Motivo gravado na execução quando o chip já bateu o teto de hoje. */
export function motivoTetoChip(teto: number): string {
  return `segurada: limite do dia do chip atingido (${teto} mensagens); volta amanhã ${horaVolta()}`;
}

const BRT_OFFSET_MS = 3 * 3600_000; // America/Sao_Paulo sem horário de verão desde 2019 (igual a sendGate.ts)

const formatoDia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });

/** Dia de Brasília (YYYY-MM-DD) de `agora`; o mesmo formato de `todayDate` (services/db.ts), que o chip grava. */
export function diaBrt(agora: Date): string {
  return formatoDia.format(agora);
}

/** 08:05 de Brasília do dia seguinte ao de `agora` (abertura da janela de envio, como o portão da fila). */
export function retomadaDiaSeguinte(agora: Date): Date {
  const brt = new Date(agora.getTime() - BRT_OFFSET_MS);
  return new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + 1, 8, 5) + BRT_OFFSET_MS);
}

/** Teto vindo do corpo da publicação: inteiro de 1 a 1000 (número ou texto só com dígitos); senão null. */
export function lerTetoFluxo(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= TETO_FLUXO_MAX ? n : null;
}

/** Teto que vale: o do fluxo, nunca acima do chip; sem o do fluxo, o do chip; sem nenhum, null (sem teto). */
export function tetoEfetivo(fluxo: number | null, chip: number | null): number | null {
  if (fluxo === null) return chip;
  return chip === null ? fluxo : Math.min(fluxo, chip);
}

export interface SqlTeto {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

export type ReservaFluxo =
  | { ok: true; dia: string; n: number; teto: number }
  /** Sem teto do fluxo nem chip achado: segue sem contar. */
  | { ok: true; semTeto: true }
  | { ok: false; motivo: string; ate: Date };

/**
 * Reserva 1 vaga do dia para o fluxo (chave ligada; quem chama confere). `channelAccountId` é a conta da
 * execução; o chip é o `whatsapp_instances` com `instance_key = channel_accounts.external_id`, o mesmo que
 * a fila usa. Concorrente seguro: a condição do teto está no próprio UPSERT, que trava a linha do contador.
 */
export async function reservarVagaFluxo(
  tx: SqlTeto,
  p: { organizationId: string; flowId: string; channelAccountId: string; agora: Date },
): Promise<ReservaFluxo> {
  const dia = diaBrt(p.agora);
  const [cfg] = await tx.$queryRaw<Array<{ chip_cap: number | null; chip_n: number | null; chip_dia: string | null; fluxo_cap: number | null }>>`
    SELECT i.daily_send_cap AS chip_cap, i.sent_today_count AS chip_n, i.sent_count_day AS chip_dia,
      (SELECT CASE WHEN (s.value->>'dailyCap') ~ '^[0-9]+$' THEN (s.value->>'dailyCap')::int END
         FROM app_settings s WHERE s.organization_id = ${p.organizationId} AND s.key = ${chaveTetoFluxo(p.flowId)}) AS fluxo_cap
    FROM (SELECT 1) um
    LEFT JOIN channel_accounts a ON a.id = ${p.channelAccountId}
    LEFT JOIN whatsapp_instances i ON i.instance_key = a.external_id`;
  const chipCap = cfg?.chip_cap ?? null;
  // Chip já no teto de hoje: a linha não sairia hoje (o contador atômico do chip é o do portão).
  if (chipCap !== null && cfg?.chip_dia === dia && (cfg.chip_n ?? 0) >= chipCap) {
    return { ok: false, motivo: motivoTetoChip(chipCap), ate: retomadaDiaSeguinte(p.agora) };
  }
  const teto = tetoEfetivo(cfg?.fluxo_cap ?? null, chipCap);
  if (teto === null) return { ok: true, semTeto: true };

  // Contador do dia em uma instrução: linha nova nasce com 1; dia anterior zera para 1; mesmo dia soma só
  // abaixo do teto. Dia gravado à frente (relógio de outro processo) não volta para trás: recusa.
  const [r] = await tx.$queryRaw<Array<{ n: number }>>`
    INSERT INTO app_settings (organization_id, key, value, updated_at)
    SELECT ${p.organizationId}, ${chaveContadorFluxo(p.flowId)}, jsonb_build_object('dia', ${dia}::text, 'n', 1), ${p.agora}
    WHERE ${teto}::int >= 1
    ON CONFLICT (organization_id, key) DO UPDATE SET
      value = jsonb_build_object('dia', ${dia}::text, 'n',
        CASE WHEN app_settings.value->>'dia' = ${dia}::text
          THEN (CASE WHEN (app_settings.value->>'n') ~ '^[0-9]+$' THEN (app_settings.value->>'n')::int ELSE 0 END) + 1
          ELSE 1 END),
      updated_at = ${p.agora}
    WHERE (app_settings.value->>'dia') IS NULL OR (app_settings.value->>'dia') < ${dia}::text
      OR ((app_settings.value->>'dia') = ${dia}::text
        AND (CASE WHEN (app_settings.value->>'n') ~ '^[0-9]+$' THEN (app_settings.value->>'n')::int ELSE 0 END) < ${teto}::int)
    RETURNING (value->>'n')::int AS n`;
  if (!r) return { ok: false, motivo: motivoTetoFluxo(teto), ate: retomadaDiaSeguinte(p.agora) };
  return { ok: true, dia, n: r.n, teto };
}

/** Grava no passo recém-criado o dia em que ele reservou a vaga (a devolução lê daqui). */
export async function marcarPassoReservado(tx: SqlTeto, idempotencyKey: string, dia: string): Promise<void> {
  await tx.$queryRaw`
    UPDATE automation_run_steps SET effect = effect || jsonb_build_object('tetoFluxo', jsonb_build_object('dia', ${dia}::text))
    WHERE idempotency_key = ${idempotencyKey} RETURNING 1`;
}

/**
 * Devolve 1 vaga por passo (pela chave) que reservou: soma por fluxo e dia, tira do contador daquele dia e
 * nunca passa de zero. Contador já em outro dia não muda. Chave desligada: não faz nada.
 */
export async function devolverVagasFluxo(tx: SqlTeto, chaves: string[], agora: Date): Promise<number> {
  if (!tetosDiariosOn() || chaves.length === 0) return 0;
  const linhas = await tx.$queryRaw<Array<{ key: string }>>`
    WITH x AS (
      SELECT r.organization_id AS org, r.flow_id, s.effect->'tetoFluxo'->>'dia' AS dia, count(*)::int AS n
      FROM automation_run_steps s JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
      WHERE s.idempotency_key = ANY(${chaves}::text[]) AND s.effect ? 'tetoFluxo'
      GROUP BY 1, 2, 3
    )
    UPDATE app_settings a SET
      value = jsonb_build_object('dia', x.dia, 'n',
        GREATEST(0, (CASE WHEN (a.value->>'n') ~ '^[0-9]+$' THEN (a.value->>'n')::int ELSE 0 END) - x.n)),
      updated_at = ${agora}
    FROM x
    WHERE a.organization_id = x.org AND a.key = ${CHAVE_CONTADOR_FLUXO} || x.flow_id AND a.value->>'dia' = x.dia
    RETURNING a.key`;
  return linhas.length;
}

/** Grava o teto do fluxo (publicação). */
export async function gravarTetoFluxo(tx: SqlTeto, p: { organizationId: string; flowId: string; teto: number; agora: Date; por: string | null }): Promise<void> {
  await tx.$queryRaw`
    INSERT INTO app_settings (organization_id, key, value, updated_at, updated_by)
    VALUES (${p.organizationId}, ${chaveTetoFluxo(p.flowId)}, jsonb_build_object('dailyCap', ${p.teto}::int), ${p.agora}, ${p.por})
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
    RETURNING 1`;
}

/** Desfaz `n` reservas de hoje do fluxo (outra vaga da mesma chamada foi recusada). */
export async function desfazerReservas(tx: SqlTeto, organizationId: string, flowId: string, n: number, agora: Date): Promise<void> {
  await tx.$queryRaw`
    UPDATE app_settings SET
      value = jsonb_build_object('dia', value->>'dia', 'n',
        GREATEST(0, (CASE WHEN (value->>'n') ~ '^[0-9]+$' THEN (value->>'n')::int ELSE 0 END) - ${n}::int)),
      updated_at = ${agora}
    WHERE organization_id = ${organizationId} AND key = ${chaveContadorFluxo(flowId)} AND value->>'dia' = ${diaBrt(agora)}::text
    RETURNING 1`;
}

export interface TetoSimulado {
  /** Teto gravado para o fluxo (null = sem teto próprio). */
  tetoFluxo: number | null;
  /** Teto diário do chip da conta do fluxo (null = sem chip ou sem teto). */
  tetoChip: number | null;
  /** O que vale: o do fluxo, nunca acima do chip (null = sem teto). */
  tetoEfetivo: number | null;
  /** Quanto o fluxo já usou hoje (dia de Brasília). */
  usadoFluxoHoje: number;
  /** Quanto o chip já enviou hoje. */
  usadoChipHoje: number;
  /** Vagas que sobram hoje no menor dos dois limites (null = sem teto). */
  restanteHoje: number | null;
  dia: string;
  /** A próxima mensagem seria segurada pelo teto agora? */
  seguraProxima: boolean;
  /** Qual teto segura: o da automação ou o do chip. */
  seguradoPor: "fluxo" | "chip" | null;
  motivo: string | null;
  voltaEm: string | null;
  /** Frase pronta para a tela. */
  resumo: string;
}

export const RESUMO_SEM_TETO = "Sem limite por dia gravado para esta automação nem para o chip.";

/**
 * 4.6: o que o teto diário diria agora para o fluxo e o chip da conta, só leitura (um SELECT; não reserva
 * vaga, não grava nada). Mesma regra de `reservarVagaFluxo`: o chip que bateu o teto segura primeiro; depois
 * vale o menor entre o teto do fluxo e o do chip. Quem chama confere a chave AUTOMATION_DAILY_CAPS_ENABLED.
 */
export async function lerTetoSimulado(
  db: SqlTeto,
  p: { organizationId: string; flowId: string; channelAccountId: string | null; agora: Date },
): Promise<TetoSimulado> {
  const dia = diaBrt(p.agora);
  const [cfg] = await db.$queryRaw<Array<{ chip_cap: number | null; chip_n: number | null; chip_dia: string | null; fluxo_cap: number | null; fluxo_n: number | null; fluxo_dia: string | null }>>`
    SELECT i.daily_send_cap AS chip_cap, i.sent_today_count AS chip_n, i.sent_count_day AS chip_dia,
      (SELECT CASE WHEN (s.value->>'dailyCap') ~ '^[0-9]+$' THEN (s.value->>'dailyCap')::int END
         FROM app_settings s WHERE s.organization_id = ${p.organizationId} AND s.key = ${chaveTetoFluxo(p.flowId)}) AS fluxo_cap,
      (SELECT CASE WHEN (c.value->>'n') ~ '^[0-9]+$' THEN (c.value->>'n')::int ELSE 0 END
         FROM app_settings c WHERE c.organization_id = ${p.organizationId} AND c.key = ${chaveContadorFluxo(p.flowId)}) AS fluxo_n,
      (SELECT c.value->>'dia' FROM app_settings c WHERE c.organization_id = ${p.organizationId} AND c.key = ${chaveContadorFluxo(p.flowId)}) AS fluxo_dia
    FROM (SELECT 1) um
    LEFT JOIN channel_accounts a ON a.id = ${p.channelAccountId}
    LEFT JOIN whatsapp_instances i ON i.instance_key = a.external_id`;
  const tetoChip = cfg?.chip_cap ?? null;
  const tetoFluxo = cfg?.fluxo_cap ?? null;
  const usadoChipHoje = cfg?.chip_dia === dia ? (cfg.chip_n ?? 0) : 0;
  const usadoFluxoHoje = cfg?.fluxo_dia === dia ? (cfg.fluxo_n ?? 0) : 0;
  const efetivo = tetoEfetivo(tetoFluxo, tetoChip);
  const sobraChip = tetoChip === null ? null : Math.max(0, tetoChip - usadoChipHoje);
  const sobraFluxo = efetivo === null ? null : Math.max(0, efetivo - usadoFluxoHoje);
  const restanteHoje = sobraChip === null ? sobraFluxo : sobraFluxo === null ? sobraChip : Math.min(sobraChip, sobraFluxo);

  let seguradoPor: "fluxo" | "chip" | null = null;
  let motivo: string | null = null;
  if (tetoChip !== null && usadoChipHoje >= tetoChip) {
    seguradoPor = "chip";
    motivo = motivoTetoChip(tetoChip);
  } else if (efetivo !== null && usadoFluxoHoje >= efetivo) {
    seguradoPor = "fluxo";
    motivo = motivoTetoFluxo(efetivo);
  }
  const voltaEm = motivo ? retomadaDiaSeguinte(p.agora).toISOString() : null;
  let resumo: string;
  if (efetivo === null && tetoChip === null) resumo = RESUMO_SEM_TETO;
  else if (motivo) resumo = `A próxima mensagem seria ${motivo}.`;
  else resumo = `Hoje a automação usou ${usadoFluxoHoje} de ${efetivo ?? "sem limite"} e o chip ${usadoChipHoje} de ${tetoChip ?? "sem limite"}; cabem mais ${restanteHoje ?? 0} mensagens.`;
  return { tetoFluxo, tetoChip, tetoEfetivo: efetivo, usadoFluxoHoje, usadoChipHoje, restanteHoje, dia, seguraProxima: motivo !== null, seguradoPor, motivo, voltaEm, resumo };
}
