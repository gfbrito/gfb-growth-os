/**
 * HUB.14: índice global de identidade da agência e "de quem é este número?" (PLANO_HUB 2.3).
 *
 * O índice é a tabela hub_identities (HUB.10), cache derivado de hub_field_claims. Aqui só se LÊ.
 * Regras:
 *  - só afirma posse quem tem nível >= 20 (o histórico dos anúncios, nível 10, não conta);
 *  - revogado não é dono: sai em `anteriores`, com a data;
 *  - quem negou o valor (negated_by_client_ids) não é dono: sai em `negadoPor`;
 *  - quarentena aparece marcada e continua contando (senão o conflito sumiria da resposta);
 *  - clientes do mesmo grupo econômico não são conflito; linha compartilhada em todos também não.
 *
 * Isolamento: toda consulta leva organizationId; nada de outra organização entra na resposta.
 * `clientIds` (usuário restrito) limita de quem o nome aparece; a situação é calculada sobre todos da organização.
 */
import type { PrismaClient } from "@prisma/client";
import { contactKey, type PhoneType } from "../../../utils/phoneBr.js";

export const NIVEL_MINIMO_INDICE = 20;

export interface EscopoIndice {
  organizationId: string;
  /** undefined = vê o nome de todos os clientes da organização; lista (mesmo vazia) = só destes. */
  clientIds?: string[];
}

export type Situacao = "SEM_DONO" | "UM_DONO" | "MESMO_GRUPO" | "COMPARTILHADO" | "CONFLITO";

export interface LinhaIndice {
  clientId: string;
  unitId: string | null;
  kind: string;
  role: string | null;
  trust: number;
  bestSource: string;
  shared: boolean;
  quarantined: boolean;
  revokedAt: Date | null;
  negatedByClientIds: string[];
  lastSeenInAdAt: Date | null;
}

export interface Posse {
  clientId: string;
  unitId: string | null;
  /** WHATSAPP e/ou PHONE */
  canais: string[];
  papel: string | null;
  nivel: number;
  origem: string;
  compartilhado: boolean;
  emQuarentena: boolean;
  ultimaVezEmAnuncio: Date | null;
}

export interface Classificacao {
  situacao: Situacao;
  donos: Posse[];
  anteriores: Array<{ clientId: string; unitId: string | null; revogadoEm: Date }>;
  negadoPor: string[];
}

/** Puro. `grupoDe`: clientId -> id do grupo econômico (só quem está em grupo). */
export function classificar(linhas: LinhaIndice[], grupoDe: ReadonlyMap<string, string> = new Map()): Classificacao {
  const negadores = new Set(linhas.flatMap((l) => l.negatedByClientIds));
  const donos = new Map<string, Posse>();
  const anteriores = new Map<string, Classificacao["anteriores"][number]>();
  // nível mais alto primeiro: papel e origem da posse saem da melhor linha
  for (const l of [...linhas].sort((a, b) => b.trust - a.trust || a.clientId.localeCompare(b.clientId) || a.kind.localeCompare(b.kind))) {
    if (l.trust < NIVEL_MINIMO_INDICE || negadores.has(l.clientId)) continue;
    const chave = `${l.clientId}|${l.unitId ?? ""}`;
    if (l.revokedAt) {
      const antes = anteriores.get(chave);
      if (!antes || antes.revogadoEm < l.revokedAt) anteriores.set(chave, { clientId: l.clientId, unitId: l.unitId, revogadoEm: l.revokedAt });
      continue;
    }
    const d = donos.get(chave);
    if (!d) {
      donos.set(chave, {
        clientId: l.clientId, unitId: l.unitId, canais: [l.kind], papel: l.role, nivel: l.trust, origem: l.bestSource,
        compartilhado: l.shared, emQuarentena: l.quarantined, ultimaVezEmAnuncio: l.lastSeenInAdAt,
      });
      continue;
    }
    if (!d.canais.includes(l.kind)) d.canais.push(l.kind);
    d.papel ??= l.role;
    d.compartilhado ||= l.shared;
    d.emQuarentena ||= l.quarantined;
    if (l.lastSeenInAdAt && (!d.ultimaVezEmAnuncio || d.ultimaVezEmAnuncio < l.lastSeenInAdAt)) d.ultimaVezEmAnuncio = l.lastSeenInAdAt;
  }

  const lista = [...donos.values()];
  // quem é dono hoje não aparece também como anterior (ex.: revogou só o WhatsApp e manteve a voz)
  for (const chave of donos.keys()) anteriores.delete(chave);
  const clientes = new Set(lista.map((d) => d.clientId));
  const entidades = new Set([...clientes].map((id) => grupoDe.get(id) ?? id));
  let situacao: Situacao = "SEM_DONO";
  if (clientes.size === 1) situacao = "UM_DONO";
  else if (clientes.size > 1) {
    if (entidades.size === 1) situacao = "MESMO_GRUPO";
    else situacao = lista.every((d) => d.compartilhado) ? "COMPARTILHADO" : "CONFLITO";
  }
  return { situacao, donos: lista, anteriores: [...anteriores.values()], negadoPor: [...negadores].sort() };
}

interface Nomes {
  clientId: string;
  cliente: string;
  unidadeId: string | null;
  loja: string | null;
}

export interface RespostaNumero {
  numero: string | null;
  tipo: PhoneType;
  situacao: Situacao;
  donos: Array<Nomes & Omit<Posse, "clientId" | "unitId">>;
  /** Donos atuais que este usuário não pode ver: só a contagem. */
  outrosClientes: number;
  anteriores: Array<Nomes & { revogadoEm: Date }>;
  negadoPor: Array<{ clientId: string; cliente: string }>;
}

/** O escopo vazio nunca vira consulta sem filtro (o Prisma ignora `undefined`). */
function organizacao(escopo: EscopoIndice): string {
  if (!escopo.organizationId) throw new Error("hub: escopo sem organização");
  return escopo.organizationId;
}

/** null = o texto não é um telefone (a mensagem nunca repete o valor). WhatsApp e voz usam a mesma chave. */
export async function quemEhODono(db: PrismaClient, escopo: EscopoIndice, numero: string): Promise<RespostaNumero | null> {
  const organizationId = organizacao(escopo);
  const c = contactKey(numero);
  if (!c.ok || !c.key || !c.type) return null;
  const linhas: LinhaIndice[] = await db.hubIdentity.findMany({
    where: { organizationId, kind: { in: ["WHATSAPP", "PHONE"] }, valueNorm: c.key },
    select: {
      clientId: true, unitId: true, kind: true, role: true, trust: true, bestSource: true, shared: true,
      quarantined: true, revokedAt: true, negatedByClientIds: true, lastSeenInAdAt: true,
    },
  });
  const ids = [...new Set(linhas.flatMap((l) => [l.clientId, ...l.negatedByClientIds]))];
  const unitIds = [...new Set(linhas.flatMap((l) => (l.unitId ? [l.unitId] : [])))];
  const [clientes, unidades, grupos] = ids.length
    ? await Promise.all([
        db.client.findMany({ where: { organizationId, id: { in: ids } }, select: { id: true, name: true } }),
        db.hubStoreUnit.findMany({ where: { organizationId, id: { in: unitIds } }, select: { id: true, name: true } }),
        db.hubEconomicGroupMember.findMany({ where: { organizationId, clientId: { in: ids } }, select: { clientId: true, groupId: true } }),
      ])
    : [[], [], []];
  const r = classificar(linhas, new Map(grupos.map((g) => [g.clientId, g.groupId])));

  const nomeCliente = new Map(clientes.map((x) => [x.id, x.name]));
  const nomeLoja = new Map(unidades.map((x) => [x.id, x.name]));
  const visiveis = escopo.clientIds ? new Set(escopo.clientIds) : null;
  const ve = (id: string) => nomeCliente.has(id) && (!visiveis || visiveis.has(id));
  const nomes = (x: { clientId: string; unitId: string | null }): Nomes => ({
    clientId: x.clientId,
    cliente: nomeCliente.get(x.clientId)!,
    unidadeId: x.unitId,
    loja: (x.unitId && nomeLoja.get(x.unitId)) || null,
  });

  return {
    numero: c.e164,
    tipo: c.type,
    situacao: r.situacao,
    donos: r.donos.filter((d) => ve(d.clientId)).map(({ clientId, unitId, ...d }) => ({ ...nomes({ clientId, unitId }), ...d })),
    outrosClientes: new Set(r.donos.filter((d) => !ve(d.clientId)).map((d) => d.clientId)).size,
    anteriores: r.anteriores.filter((a) => ve(a.clientId)).map((a) => ({ ...nomes(a), revogadoEm: a.revogadoEm })),
    negadoPor: r.negadoPor.filter(ve).map((id) => ({ clientId: id, cliente: nomeCliente.get(id)! })),
  };
}

export interface Conflito {
  /** TELEFONE junta WHATSAPP e PHONE; nos outros é o tipo da identidade. */
  tipo: string;
  valor: string;
  donos: Array<{ clientId: string; cliente: string }>;
  outrosClientes: number;
}

export const CONFLITOS_POR_PAGINA = 100;

/**
 * Valores com dono em 2 ou mais clientes da organização, com as mesmas regras de `classificar`.
 * Usuário restrito só recebe os conflitos em que um cliente dele é dono.
 */
export async function listarConflitos(
  db: PrismaClient,
  escopo: EscopoIndice,
  pagina = 1,
): Promise<{ pagina: number; temMais: boolean; conflitos: Conflito[] }> {
  const organizationId = organizacao(escopo);
  const n = Number.isSafeInteger(pagina) && pagina > 0 && pagina <= 100_000 ? pagina : 1;
  const todos = escopo.clientIds === undefined;
  const meus = escopo.clientIds ?? [];
  const linhas = await db.$queryRaw<Array<{ tipo: string; valor: string; clientes: string[] }>>`
    WITH base AS (
      SELECT CASE WHEN kind IN ('WHATSAPP', 'PHONE') THEN 'TELEFONE' ELSE kind END AS tipo,
             value_norm, display_value, client_id, shared, trust, revoked_at, negated_by_client_ids
      FROM hub_identities WHERE organization_id = ${organizationId}
    ),
    negados AS (SELECT tipo, value_norm, unnest(negated_by_client_ids) AS client_id FROM base),
    donos AS (
      SELECT b.tipo, b.value_norm, b.display_value, b.client_id, b.shared, COALESCE(m.group_id, b.client_id) AS entidade
      FROM base b
      LEFT JOIN hub_economic_group_members m ON m.client_id = b.client_id AND m.organization_id = ${organizationId}
      WHERE b.trust >= ${NIVEL_MINIMO_INDICE} AND b.revoked_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM negados x WHERE x.tipo = b.tipo AND x.value_norm = b.value_norm AND x.client_id = b.client_id)
    )
    SELECT tipo, COALESCE(max(display_value), value_norm) AS valor, array_agg(DISTINCT client_id ORDER BY client_id) AS clientes
    FROM donos
    GROUP BY tipo, value_norm
    HAVING count(DISTINCT entidade) > 1 AND NOT bool_and(shared)
       AND (${todos}::boolean OR bool_or(client_id = ANY(${meus}::text[])))
    ORDER BY tipo, value_norm
    LIMIT ${CONFLITOS_POR_PAGINA + 1} OFFSET ${(n - 1) * CONFLITOS_POR_PAGINA}`;

  const daPagina = linhas.slice(0, CONFLITOS_POR_PAGINA);
  const ids = [...new Set(daPagina.flatMap((l) => l.clientes))].filter((id) => todos || meus.includes(id));
  const nomes = new Map(
    (await db.client.findMany({ where: { organizationId, id: { in: ids } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]),
  );
  return {
    pagina: n,
    temMais: linhas.length > CONFLITOS_POR_PAGINA,
    conflitos: daPagina.map((l) => {
      const donos = l.clientes.filter((id) => nomes.has(id)).map((id) => ({ clientId: id, cliente: nomes.get(id)! }));
      return { tipo: l.tipo, valor: l.valor, donos, outrosClientes: l.clientes.length - donos.length };
    }),
  };
}
