/**
 * GT.17 (ADR-06): acesso tipado a gov_policies, política versionada por organização e só de inserção.
 * Toda leitura e escrita filtra pela organização. Quem autoriza, valida o conteúdo de `value` e grava a trilha
 * (`politica` em governance_events) é a GT.18a; por isso as funções aceitam a transação de quem chama.
 */
import { Prisma, type GovPolicy } from "@prisma/client";
import { prisma } from "../../services/db.js";

/** Mesma lista do CHECK gov_policies_key_chk. Chave nova pede migração. */
export const CHAVES_POLITICA = [
  "calendario.expediente",
  "checkin.unidade",
  "checkin.vencimento",
  "checkin.nota_obrigatoria_fora_de_normal",
  "checkin.normal_com_dado_velho",
  "checkin.quem_cumpre",
  "checkin.graca_atribuicao",
  "frescor.limiares",
  "conta_ativa.definicao",
  "alertas.prazos",
  "substituto.regras",
  "escalada.cadeia",
  "aviso.finalidade",
] as const;
export type ChavePolitica = (typeof CHAVES_POLITICA)[number];

export class VersaoDesatualizada extends Error {
  readonly code = "VERSAO_DESATUALIZADA";
  constructor() {
    super("A política mudou desde que foi lida.");
  }
}

type Db = Prisma.TransactionClient;

/** Versão vigente em `em`: a maior `version` com `valid_from <= em`. null = sem política cadastrada. */
export function politicaVigente(
  organizationId: string,
  key: ChavePolitica,
  em: Date,
  db: Db = prisma,
): Promise<GovPolicy | null> {
  return db.govPolicy.findFirst({
    where: { organizationId, key, validFrom: { lte: em }, scope: { equals: Prisma.DbNull } },
    orderBy: { version: "desc" },
  });
}

/** Todas as versões da chave, da mais nova para a mais antiga (inclui as que ainda não valem). */
export function historicoPolitica(organizationId: string, key: ChavePolitica, db: Db = prisma): Promise<GovPolicy[]> {
  return db.govPolicy.findMany({ where: { organizationId, key }, orderBy: { version: "desc" } });
}

export interface NovaPolitica {
  organizationId: string;
  key: ChavePolitica;
  value: Prisma.InputJsonValue;
  validFrom: Date;
  motivo: string;
  createdBy: string;
  /** Maior versão que o autor leu; 0 = primeira (ADR-10). */
  expectedVersion: number;
}

/** Insere a versão seguinte. Versão lida diferente da atual, ou publicação concorrente: VersaoDesatualizada. */
export async function publicarPolitica(p: NovaPolitica, db: Db = prisma): Promise<GovPolicy> {
  const { expectedVersion, ...dados } = p;
  const atual = await db.govPolicy.aggregate({
    where: { organizationId: p.organizationId, key: p.key },
    _max: { version: true },
  });
  if ((atual._max.version ?? 0) !== expectedVersion) throw new VersaoDesatualizada();
  try {
    return await db.govPolicy.create({ data: { ...dados, version: expectedVersion + 1 } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new VersaoDesatualizada();
    throw e;
  }
}
