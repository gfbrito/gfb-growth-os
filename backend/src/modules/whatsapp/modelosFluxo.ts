/**
 * 4.12: leitura dos modelos aprovados do número oficial de um fluxo, para o editor em lista escolher o modelo e
 * preencher as variáveis. Só SELECT, sempre com o escopo (organização e clientes) e o cliente do fluxo na consulta.
 * Mesmas regras da publicação (4.10, whatsapp/automationTemplate.ts): modelo APPROVED e presente, UTILITY ou MARKETING,
 * só com variáveis de texto. Não devolve dado de pessoa.
 */
import { VALORES_MODELO_MAX } from "../automations/modeloMotor.js";
import { corpoDoModelo, slotsPreenchiveis } from "../inbox/janelaModelosRegras.js";
import type { EscopoFluxo, SqlSimulacao } from "../automations/fluxoSimulacao.js";

export const CATEGORIAS_MODELO_MOTOR = ["UTILITY", "MARKETING"] as const;

export interface ModeloDoFluxo {
  nome: string;
  idioma: string;
  categoria: string;
  corpo: string;
  /** Um rótulo por variável, na ordem em que os valores vão no passo. */
  variaveis: string[];
}

/** Teto de linhas lidas. Passou disso a lista vem marcada `truncado` e a tela não afirma que um modelo falta. */
export const LIMITE_MODELOS_LIDOS = 1000;

export type ModelosDoFluxo =
  | { oficial: false; modelos: []; truncado: false }
  | { oficial: true; modelos: ModeloDoFluxo[]; truncado: boolean };

interface LinhaModelo {
  name: string;
  language: string;
  category: string;
  components: unknown;
  parameter_spec: unknown;
}

const rotuloVariavel = (componente: string, nome: string | undefined, posicao: number): string => {
  const base = nome ? `{{${nome}}}` : `variável ${posicao}`;
  return componente === "body" ? base : componente === "header" ? `${base} (título)` : `${base} (botão)`;
};

/** Modelos que o passo pode usar; null quando o fluxo não existe neste escopo. */
export async function modelosDoFluxo(db: SqlSimulacao, scope: EscopoFluxo, flowId: string): Promise<ModelosDoFluxo | null> {
  const orgId = scope.organizationId ?? null;
  const clientIds = scope.clientIds ?? null;
  const [fluxo] = await db.$queryRaw<Array<{ client_id: string; organization_id: string; channel_account_id: string | null }>>`
    SELECT f.client_id, f.organization_id, f.channel_account_id
    FROM automation_flows f
    WHERE f.id = ${flowId}
      AND (${orgId}::text IS NULL OR f.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR f.client_id = ANY(${clientIds}::text[]))`;
  if (!fluxo) return null;
  if (!fluxo.channel_account_id) return { oficial: false, modelos: [], truncado: false };
  const [conta] = await db.$queryRaw<Array<{ id: string }>>`
    SELECT w.id FROM whatsapp_cloud_accounts w JOIN channel_accounts a ON a.id = w.channel_account_id
    WHERE w.channel_account_id = ${fluxo.channel_account_id} AND a.channel = 'whatsapp' AND a.status = 'active' AND a.scope = 'CLIENT'
      AND a.client_id = ${fluxo.client_id} AND a.organization_id = ${fluxo.organization_id}`;
  if (!conta) return { oficial: false, modelos: [], truncado: false };
  const linhas = await db.$queryRaw<LinhaModelo[]>`
    SELECT name, language, category, components, parameter_spec FROM whatsapp_templates
    WHERE whatsapp_cloud_account_id = ${conta.id} AND status = 'APPROVED' AND missing_since IS NULL
      AND category = ANY(${[...CATEGORIAS_MODELO_MOTOR]}::text[])
      AND organization_id = ${fluxo.organization_id} AND client_id = ${fluxo.client_id}
    ORDER BY name, language
    LIMIT ${LIMITE_MODELOS_LIDOS + 1}`;
  const truncado = linhas.length > LIMITE_MODELOS_LIDOS;
  const modelos: ModeloDoFluxo[] = [];
  for (const l of linhas.slice(0, LIMITE_MODELOS_LIDOS)) {
    const slots = slotsPreenchiveis(l.parameter_spec);
    if (!slots) continue;
    const variaveis: string[] = [];
    for (const s of slots) s.params.forEach((p, i) => variaveis.push(rotuloVariavel(s.component, p.name, i + 1)));
    // A publicação aceita até VALORES_MODELO_MAX valores (modeloMotor.ts); modelo com mais variáveis não serve ao passo.
    if (variaveis.length > VALORES_MODELO_MAX) continue;
    modelos.push({ nome: l.name, idioma: l.language, categoria: l.category, corpo: corpoDoModelo(l.components), variaveis });
  }
  return { oficial: true, modelos, truncado };
}
