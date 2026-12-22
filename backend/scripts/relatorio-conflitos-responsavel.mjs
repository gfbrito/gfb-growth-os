/**
 * GT.10a: relatório de conflitos de responsável por cliente. SÓ LÊ.
 * Compara, por cliente: clients.manager_id, clients.assigned_gestor_id e o(s) vínculo(s) de client_members com
 * is_primary_gestor = true (o titular). Conta também os vínculos de gestores (papel GESTOR na organização), só como informação.
 *
 * Casos:
 *   CONCORDAM   dois ou mais dos três campos preenchidos e todos apontam para o mesmo usuário
 *   DIVERGEM    campos preenchidos apontam para usuários diferentes (inclui dois titulares no mesmo cliente)
 *   SO_UM       só um dos três campos preenchido
 *   NENHUM      nenhum dos três preenchido
 *   ID_INVALIDO algum id aponta para usuário inexistente, inativo ou que não é membro ativo da organização do cliente (users.is_active = false, o mesmo critério do middleware de auth) (vence os outros casos)
 *
 * Saída: CSV sem dado pessoal (só ids e código do caso; nada de nome, e-mail ou telefone) na saída padrão e a
 * contagem por caso na saída de erro (para o CSV poder ir direto para arquivo). Nada é gravado: tudo roda numa
 * transação READ ONLY. Recebe DATABASE_URL do ambiente. Rodar no banco real é a tarefa 7.3, não esta.
 *
 * Uso (dentro do container do backend):
 *   node scripts/relatorio-conflitos-responsavel.mjs > conflitos.csv
 *   opções: --org <organizationId> (uma organização só), --help
 * Fora do container (dev): node --import tsx scripts/relatorio-conflitos-responsavel.mjs ...
 * Código de saída: 0 = ok; 1 = erro de banco ou configuração; 2 = opção inválida (sai antes de conectar).
 */
import { pathToFileURL } from "node:url";

export const USO = `Uso: node scripts/relatorio-conflitos-responsavel.mjs [--org <organizationId>]
  CSV (ids e códigos, sem dado pessoal) na saída padrão; contagem por caso na saída de erro; não grava nada
  --org ID   só os clientes dessa organização; também --org=ID
  --help     esta ajuda`;

export const CASOS = ["CONCORDAM", "DIVERGEM", "SO_UM", "NENHUM", "ID_INVALIDO"];
export const CABECALHO = ["client_id", "organization_id", "caso", "manager_id", "assigned_gestor_id", "titular_ids", "n_gestores_vinculados"];

/**
 * Função pura. Entrada: { managerId, assignedGestorId, titularIds: string[], validos: (id) => boolean }.
 * `validos` diz se o id é usuário membro da organização do cliente. Devolve um dos CASOS.
 */
export function classificar({ managerId, assignedGestorId, titularIds = [], validos }) {
  const ids = [managerId, assignedGestorId, ...titularIds].filter((v) => typeof v === "string" && v !== "");
  if (ids.some((id) => !validos(id))) return "ID_INVALIDO";
  if (ids.length === 0) return "NENHUM";
  if (new Set(ids).size > 1) return "DIVERGEM";
  return ids.length === 1 ? "SO_UM" : "CONCORDAM";
}

/** Escapa um campo de CSV. Ids são cuids, mas por segurança trata vírgula, aspas e quebra de linha. */
function campo(v) {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Lê os argumentos. Devolve { ajuda } | { erro } | { org: string | undefined }. */
export function lerArgs(argv) {
  let org;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") return { ajuda: true };
    if (a === "--org") {
      org = argv[++i];
      if (!org || org.startsWith("--")) return { erro: "--org precisa de um id" };
    } else if (a.startsWith("--org=")) {
      org = a.slice(6);
      if (!org) return { erro: "--org precisa de um id" };
    } else return { erro: `opção desconhecida: ${a}` };
  }
  return { org };
}

/** Roda fn(tx) numa transação READ ONLY: qualquer escrita dentro dela falha (SQLSTATE 25006). */
export async function emTransacaoSoLeitura(prisma, fn) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      return fn(tx);
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}

/** Lê o banco (só SELECT, em transação READ ONLY) e devolve { linhas, csv, contagem }. */
export async function gerarRelatorio(prisma, { org } = {}) {
  return emTransacaoSoLeitura(prisma, async (tx) => {
    const filtro = org ?? null;
    const clientes = await tx.$queryRaw`
      SELECT id, organization_id, manager_id, assigned_gestor_id FROM clients
      WHERE (${filtro}::text IS NULL OR organization_id = ${filtro}::text)
      ORDER BY organization_id, id`;
    const membros = await tx.$queryRaw`
      SELECT cm.client_id, cm.user_id, cm.is_primary_gestor, om.role::text AS papel
      FROM client_members cm
      JOIN clients c ON c.id = cm.client_id
      LEFT JOIN organization_members om ON om.organization_id = c.organization_id AND om.user_id = cm.user_id
      WHERE (${filtro}::text IS NULL OR c.organization_id = ${filtro}::text)`;
    const orgMembros = await tx.$queryRaw`
      SELECT om.organization_id, om.user_id FROM organization_members om
      JOIN users u ON u.id = om.user_id AND u.is_active = true
      WHERE (${filtro}::text IS NULL OR om.organization_id = ${filtro}::text)`;

    const pertence = new Set(orgMembros.map((m) => `${m.organization_id}|${m.user_id}`));
    const porCliente = new Map();
    for (const m of membros) {
      if (!porCliente.has(m.client_id)) porCliente.set(m.client_id, []);
      porCliente.get(m.client_id).push(m);
    }

    const contagem = Object.fromEntries(CASOS.map((c) => [c, 0]));
    const linhas = [];
    for (const c of clientes) {
      const ms = porCliente.get(c.id) ?? [];
      const titularIds = ms.filter((m) => m.is_primary_gestor).map((m) => m.user_id).sort();
      const nGestores = ms.filter((m) => m.papel === "GESTOR").length;
      const caso = classificar({
        managerId: c.manager_id,
        assignedGestorId: c.assigned_gestor_id,
        titularIds,
        validos: (id) => pertence.has(`${c.organization_id}|${id}`),
      });
      contagem[caso]++;
      linhas.push([c.id, c.organization_id, caso, c.manager_id ?? "", c.assigned_gestor_id ?? "", titularIds.join("|"), nGestores]);
    }
    const csv = [CABECALHO, ...linhas].map((l) => l.map(campo).join(",")).join("\n") + "\n";
    return { linhas, csv, contagem };
  });
}

export function textoContagem(contagem) {
  const total = CASOS.reduce((n, c) => n + contagem[c], 0);
  return [...CASOS.map((c) => `${c}: ${contagem[c]}`), `TOTAL: ${total}`, "Só leitura: nada foi gravado."].join("\n");
}

export async function main(argv) {
  const a = lerArgs(argv);
  if (a.ajuda) {
    console.log(USO);
    return 0;
  }
  if (a.erro) {
    console.error(`${a.erro}\n${USO}`);
    return 2;
  }
  if (!process.env.DATABASE_URL) {
    console.error("Falhou: DATABASE_URL vazia.");
    return 1;
  }
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const { csv, contagem } = await gerarRelatorio(prisma, { org: a.org });
    process.stdout.write(csv);
    console.error(textoContagem(contagem));
    return 0;
  } catch (err) {
    // Só o código: a mensagem do banco pode trazer dados.
    console.error(`Falhou: ${err?.meta?.code ?? err?.code ?? err?.name ?? "erro"}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
